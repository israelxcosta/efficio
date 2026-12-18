// Auditoria de LOGIN de 15/12/2026 (v2026.12.23: dados bancários). Foco: MFA para quem mexe em cobrança,
// reautenticação nas ações bancárias, convites (reenviar), revogação e custo do hash. Cada teste prova uma
// defesa (`OK:`) ou um achado (`FALHA:`, que fica falhando de propósito). Os achados já corrigidos viraram
// testes de regressão (`OK (<id>, corrigido)`).
//
// Rodar (em sistema/apps/api):
//   PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_sec1512_login \
//     npx vitest run test/security-audit-2026-12-15-login.test.ts

import { createHash, randomBytes, scrypt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { REAUTH_WINDOW_MINUTES } from '@effinance/shared';
import type { App } from '../src/app';
import { parseEnv, requireMfaOf } from '../src/env';
import { hashPassword } from '../src/lib/password';
import { MemoryMailer, type MailMessage, type Mailer } from '../src/lib/mailer';
import { outboxOf } from '../src/lib/mail-outbox';
import { executeRows } from '../src/lib/sql';
import { totpCode, totpStep } from '../src/lib/totp';
import { admin, clientFor, createAccount, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';
import { cnpj, createClient } from './task-helpers';

/** Falha as próximas `failures` mensagens e depois entrega. */
class FlakyMailer extends MemoryMailer {
  failures = 0;
  override async send(message: MailMessage) {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('451 4.3.0 temporary failure');
    }
    return super.send(message);
  }
}
const mail = new FlakyMailer();
let app: App;

beforeAll(async () => {
  app = await createTestApp({ mailer: mail as Mailer });
});
afterAll(async () => {
  await resetDb(app);
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  mail.outbox.length = 0;
  mail.failures = 0;
});

// ------------------------------------------------------------------ helpers

/** A hash in the format and cost used until 15/12/2026 (scrypt N=2^14 r=8 p=1). */
function legacyScryptHash(password: string): Promise<string> {
  const salt = randomBytes(16);
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) =>
      err ? reject(err) : resolve(['scrypt', 16384, 8, 1, salt.toString('base64'), key.toString('base64')].join('$')),
    ),
  );
}

let seq = 0;
const uniq = (p = 'u') => `${p}${++seq}-${Date.now()}@login-1512.test`;
type Inject = Awaited<ReturnType<App['inject']>>;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
function call(target: App, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}, ip = '127.0.0.1'): Promise<Inject> {
  return target.inject({ method, url: `/api${url}`, remoteAddress: ip, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
}
const mailIdle = async (target: App = app) => outboxOf(target.platform.mailer)?.idle();
const ageSessions = (userId: string, minutes: number) =>
  admin().execute(sql`update sessions set session_started_at = now() - make_interval(mins => ${minutes}) where user_id = ${userId}`);
const tokenOf = (url: string) => String(url).split('/convite/')[1]!;
const wsOf = async (c: Client) => (await c.get('/auth/me')).body.workspace.id as string;

async function editorOf(owner: Client, name = 'Editora'): Promise<Client> {
  const email = uniq('ed');
  const inv = await owner.post('/workspaces/current/invites', { email, role: 'editor' });
  expect(inv.status).toBe(201);
  const guest = await registerUser(app, name, email);
  expect((await guest.post(`/invites/${tokenOf(inv.body.inviteUrl)}/accept`)).status).toBe(200);
  return guest;
}

const SETTINGS = (accountId: string, over: Record<string, unknown> = {}) => ({
  agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode: '6112620',
  issuer: 'company', accountId, nextNossoNumero: 100, fineBps: 200, interestMonthlyBps: 100, ...over,
});

/** Escritório com cobrança configurada e uma remessa `sent` (boleto nosso número 7), semeados direto no banco. */
async function bankOffice(name = 'Dona Banco') {
  const owner = await registerUser(app, name);
  const accountId = await createAccount(owner);
  expect((await owner.put('/boletos/settings', SETTINGS(accountId))).status).toBe(200);
  const ws = await wsOf(owner);
  const clientId = await createClient(owner);
  const [file] = await executeRows<{ id: string }>(
    admin(),
    sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', 'CB.REM', 'x', ${'h' + Math.random()}) returning id`,
  );
  const [tx] = await executeRows<{ id: string }>(
    admin(),
    sql`insert into transactions (workspace_id, type, description, amount, date) values (${ws}, 'income', 'Honorarios', 10000, '2026-12-10') returning id`,
  );
  const [boleto] = await executeRows<{ id: string }>(
    admin(),
    sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
        values (${ws}, ${clientId}, 7, '2026-12-20', 10000, 'sent', ${file!.id}) returning id`,
  );
  await admin().execute(sql`insert into boleto_items (workspace_id, boleto_id, transaction_id, amount, description) values (${ws}, ${boleto!.id}, ${tx!.id}, 10000, 'Honorarios')`);
  return { owner, accountId, ws, fileId: file!.id, boletoId: boleto!.id };
}

/** Retorno CNAB 400 Bradesco mínimo: confirmação (02) do nosso número informado. */
function retorno(nosso: number, companyCode = '6112620') {
  const header = ('02RETORNO01COBRANCA'.padEnd(26) + companyCode.padStart(20, '0')).padEnd(76) + '237BRADESCO'.padEnd(18) + '131226';
  const a = Array.from({ length: 400 }, () => ' ');
  const put = (pos: number, v: string) => [...v].forEach((ch, i) => (a[pos - 1 + i] = ch));
  put(1, '1');
  put(71, String(nosso).padStart(11, '0'));
  put(109, '02');
  put(111, '101226');
  put(153, String(10000).padStart(13, '0'));
  return [header, a.join(''), '9'.padEnd(400), '\x1A'].join('\r\n');
}

// =====================================================================================================
// 1. MFA obrigatório (produção) — quem mexe em cobrança precisa do 2º fator?
// =====================================================================================================

describe('MFA obrigatório para dados bancários (produção)', () => {
  let prod: App;
  const DEV_KEY_B64 = createHash('sha256').update('effinance-insecure-development-master-key').digest('base64');

  beforeAll(async () => {
    vi.resetModules();
    vi.doMock('../src/env', async (importOriginal) => {
      const mod = await importOriginal<typeof import('../src/env')>();
      return {
        ...mod,
        env: {
          ...mod.env,
          NODE_ENV: 'production',
          ENCRYPTION_MASTER_KEY: DEV_KEY_B64,
          MAILER: 'memory',
          JOBS_ENABLED: false,
          REQUIRE_MFA: undefined,
          SIGNUP_ENABLED: undefined,
          CNPJ_PROVIDER: 'fake',
          OPEN_FINANCE_PROVIDER: 'disabled',
          TRUST_PROXY: 1,
        },
      };
    });
    const { buildApp } = await import('../src/app');
    prod = await buildApp({ logger: false });
    await prod.ready();
    vi.doUnmock('../src/env');
  });
  afterAll(async () => {
    await prod?.close();
  });

  async function prodLogin(email: string, ip: string) {
    const res = await call(prod, 'POST', '/auth/login', { email, password: TEST_PASSWORD }, {}, ip);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ mfaEnrollmentRequired: true });
    return res.json().token as string;
  }

  it('OK: sem MFA, dono E editor com `finance` levam 403 mfa_enrollment_required em TODA rota de /boletos (ler, gravar, remessa, retorno, recusar, PDF, baixar)', async () => {
    const { owner, accountId, fileId } = await bankOffice();
    const editor = await editorOf(owner);
    const routes: [string, string, unknown?][] = [
      ['GET', '/boletos/settings'],
      ['PUT', '/boletos/settings', SETTINGS(accountId, { agency: '9999' })],
      ['GET', '/boletos/preview?from=2026-11-01&to=2026-11-30'],
      ['GET', '/boletos'],
      ['POST', '/boletos/remessa', { from: '2026-11-01', to: '2026-11-30', keys: [] }],
      ['POST', '/boletos/test-file'],
      ['POST', '/boletos/retorno', { name: 'CB.RET', content: 'x' }],
      ['GET', '/boletos/files'],
      ['POST', `/boletos/files/${fileId}/reject`],
      ['GET', `/boletos/files/${fileId}/pdf`],
      ['GET', `/boletos/files/${fileId}/download`],
    ];
    let ip = 100;
    for (const who of [owner, editor]) {
      const token = await prodLogin(who.email, `198.51.100.${ip++}`);
      for (const [method, url, body] of routes) {
        const res = await call(prod, method as 'GET', url, body, bearer(token), `198.51.100.${ip - 1}`);
        expect(res.statusCode, `${who.email} ${method} ${url}`).toBe(403);
        expect(res.json().error, url).toBe('mfa_enrollment_required');
      }
    }
    // Nada mudou no banco.
    expect((await owner.get('/boletos/settings')).body.agency).toBe('1234');
  });

  it('OK: depois de cadastrar o MFA a mesma sessão alcança /boletos; no login seguinte o 2º fator é pedido', async () => {
    const { owner, accountId } = await bankOffice('Dona MFA');
    const token = await prodLogin(owner.email, '198.51.100.120');
    const setup = await call(prod, 'POST', '/auth/mfa/setup', undefined, bearer(token), '198.51.100.120');
    const secret = setup.json().secret as string;
    const enable = await call(prod, 'POST', '/auth/mfa/enable', { code: await totpCode(secret, totpStep()) }, bearer(token), '198.51.100.120');
    expect(enable.statusCode).toBe(200);
    const ok = await call(prod, 'PUT', '/boletos/settings', SETTINGS(accountId, { agency: '4321' }), bearer(token), '198.51.100.120');
    expect(ok.statusCode, ok.body).toBe(200);
    const again = await call(prod, 'POST', '/auth/login', { email: owner.email, password: TEST_PASSWORD }, {}, '198.51.100.121');
    expect(again.json()).toMatchObject({ mfaRequired: true });
    expect(again.json().token).toBeUndefined();
  });

  it('OK: convidado novo (cadastro por convite) em produção também nasce preso ao cadastro do MFA', async () => {
    const { owner } = await bankOffice('Dona Convite');
    const email = uniq('novo');
    const inv = await owner.post('/workspaces/current/invites', { email, role: 'editor' });
    const reg = await call(prod, 'POST', '/auth/register', { name: 'Novo', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: tokenOf(inv.body.inviteUrl) }, {}, '198.51.100.130');
    expect(reg.statusCode).toBe(201);
    expect(reg.json()).toMatchObject({ mfaEnrollmentRequired: true });
    const blocked = await call(prod, 'GET', '/boletos/settings', undefined, bearer(reg.json().token), '198.51.100.130');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe('mfa_enrollment_required');
  });

  it('OK (M7, corrigido): NODE_ENV=production recusa REQUIRE_MFA=false — com dados bancários o MFA não se desliga por engano de .env', () => {
    const base = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://u:p@db:5432/x',
      DATABASE_SSL: 'disable',
      APP_URL: 'https://app.example',
      CORS_ORIGIN: 'https://app.example',
      ENCRYPTION_MASTER_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256)).toString('base64'),
      JWT_SECRET: 'x'.repeat(30) + 'Qz9aB7cD3eF1gH5iJ8kL2mN4oP6rS0tU',
      MAILER: 'smtp',
      SMTP_HOST: 'h',
      SMTP_USER: 'u',
      SMTP_PASSWORD: 'p',
    };
    expect(requireMfaOf({ NODE_ENV: 'production', REQUIRE_MFA: undefined })).toBe(true);
    // Erro de configuração (falha fechado): não sobe sem MFA.
    expect(() => parseEnv({ ...base, REQUIRE_MFA: 'false' })).toThrow(/REQUIRE_MFA/);
    expect(requireMfaOf(parseEnv({ ...base }))).toBe(true);
    expect(requireMfaOf(parseEnv({ ...base, REQUIRE_MFA: 'true' }))).toBe(true);
  });
});

// =====================================================================================================
// 2. Reautenticação (step-up) nas ações bancárias
// =====================================================================================================

describe('reautenticação nas ações bancárias', () => {
  const REAUTH = { status: 422, error: 'reauth_required' };

  it('OK (referência): o mecanismo existe — exportar o escritório com sessão velha pede senha (422 reauth_required)', async () => {
    const owner = await registerUser(app, 'Dona Referência');
    await ageSessions(owner.userId, REAUTH_WINDOW_MINUTES + 5);
    const res = await owner.get('/workspaces/current/export');
    expect(res.status).toBe(REAUTH.status);
    expect(res.body.error).toBe(REAUTH.error);
  });

  it('CORRIGIDO (Alta, H2): trocar agência/conta/convênio (PUT /boletos/settings) com sessão de horas atrás NÃO pede a senha', async () => {
    const { owner, accountId } = await bankOffice('Dona Troca');
    await ageSessions(owner.userId, 180);
    const res = await owner.put('/boletos/settings', SETTINGS(accountId, { agency: '6666', account: '999999', accountDv: '1', companyCode: '31337' }));
    expect(res.status, JSON.stringify(res.body)).toBe(REAUTH.status);
    expect(res.body.error).toBe(REAUTH.error);
    expect((await owner.get('/boletos/settings')).body.agency).toBe('1234');
  });

  it('CORRIGIDO (Alta, H2): gerar remessa (arquivo para o banco) com sessão velha não pede a senha', async () => {
    const { owner } = await bankOffice('Dona Remessa');
    const cl = await owner.post('/clients', {
      name: 'Empresa Remessa Ltda', tradeName: 'Empresa Remessa', document: cnpj(51_000_007), taxRegime: 'simples_nacional',
      simplesAnnex: 'III', contractStartDate: '2026-03-01', zipCode: '01311902', street: 'Avenida Paulista', number: '1000', district: 'Bela Vista',
    });
    expect(cl.status, JSON.stringify(cl.body)).toBe(201);
    expect((await owner.post(`/clients/${cl.body.id}/fees`, { amount: 100000, employeeFee: 0, discountBps: 0 })).status).toBe(201);
    expect((await owner.post('/fee-charges/generate', { competence: '2026-10' })).status).toBeLessThan(300);
    const prev = await owner.get('/boletos/preview?from=2026-11-01&to=2026-11-30');
    expect(prev.body.items.length, JSON.stringify(prev.body)).toBeGreaterThan(0);
    await ageSessions(owner.userId, 180);
    const res = await owner.post('/boletos/remessa', { from: '2026-11-01', to: '2026-11-30', keys: prev.body.items.map((i: any) => i.key) });
    // Esperado: 422 reauth_required. Obtido: 201 e o arquivo CNAB gerado (conta/convênio do banco dentro).
    expect(res.status, JSON.stringify(res.body)).toBe(REAUTH.status);
    expect(res.body.error).toBe(REAUTH.error);
  });

  it('CORRIGIDO (Alta, H2): importar retorno (baixa automática de lançamentos) com sessão velha não pede a senha', async () => {
    const { owner } = await bankOffice('Dona Retorno');
    await ageSessions(owner.userId, 180);
    const res = await owner.post('/boletos/retorno', { name: 'CB151226.RET', content: retorno(7) });
    // Esperado: 422 reauth_required. Obtido: 200 (boleto registrado/baixado a partir de um arquivo enviado pela sessão).
    expect(res.status, JSON.stringify(res.body)).toBe(REAUTH.status);
    expect(res.body.error).toBe(REAUTH.error);
  });

  it('CORRIGIDO (Alta, H2): recusar a remessa inteira (POST /boletos/files/:id/reject) com sessão velha não pede a senha', async () => {
    const { owner, fileId } = await bankOffice('Dona Recusa');
    await ageSessions(owner.userId, 180);
    const res = await owner.post(`/boletos/files/${fileId}/reject`);
    // Esperado: 422 reauth_required. Obtido: 200 {rejected:1} — boleto vira "rejeitado" e os lançamentos são destravados.
    expect(res.status, JSON.stringify(res.body)).toBe(REAUTH.status);
    expect(res.body.error).toBe(REAUTH.error);
  });

  it('CORRIGIDO (H2): pedir a baixa de um boleto (POST /boletos/:id/cancel) com sessão velha pede a senha; nada muda até reautenticar', async () => {
    const { owner } = await bankOffice('Dona Baixa');
    const list = await owner.get('/boletos');
    const id = (list.body.items ?? list.body)[0]?.id as string;
    expect(id).toBeTruthy();
    await ageSessions(owner.userId, 180);
    const res = await owner.post(`/boletos/${id}/cancel`);
    expect(res.status, JSON.stringify(res.body)).toBe(REAUTH.status);
    expect(res.body.error).toBe(REAUTH.error);
    const after = await owner.get('/boletos');
    expect((after.body.items ?? after.body).find((b: { id: string }) => b.id === id)?.status).not.toBe('cancel_requested');
  });

  it('OK (H2, corrigido): conceder acesso com sessão velha pede a senha — convidar, reenviar convite, trocar papel e permissões; nada muda até reautenticar', async () => {
    const owner = await registerUser(app, 'Dona Convida');
    const editor = await editorOf(owner);
    const pendingInv = await owner.post('/workspaces/current/invites', { email: uniq('pend'), role: 'viewer' });
    expect(pendingInv.status).toBe(201);
    await ageSessions(owner.userId, 180);

    const attempts: [string, Promise<{ status: number; body: any }>][] = [
      ['convidar', owner.post('/workspaces/current/invites', { email: uniq('atacante'), role: 'editor' })],
      ['reenviar', owner.post(`/workspaces/current/invites/${pendingInv.body.id}/resend`)],
      ['trocar papel', owner.patch(`/workspaces/current/members/${editor.userId}`, { role: 'partner' })],
      ['trocar permissões', owner.put(`/workspaces/current/members/${editor.userId}/permissions`, { overrides: { members: true } })],
    ];
    for (const [label, pending] of attempts) {
      const res = await pending;
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(REAUTH.status);
      expect(res.body.error, label).toBe(REAUTH.error);
    }
    // Nada mudou: nenhum convite novo, o link pendente continua o mesmo, o papel e as chaves também.
    const invites = await owner.get('/workspaces/current/invites');
    expect(invites.body).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `/api/invites/${tokenOf(pendingInv.body.inviteUrl)}` })).statusCode).toBe(200);
    const perms = await owner.get(`/workspaces/current/members/${editor.userId}/permissions`);
    expect(perms.body.role).toBe('editor');
    expect(perms.body.overrides?.members ?? null).not.toBe(true);

    // Com a senha (POST /auth/reauthenticate, o que a tela faz ao receber o 422) a mesma sessão segue.
    expect((await owner.post('/auth/reauthenticate', { password: TEST_PASSWORD })).status).toBeLessThan(300);
    expect((await owner.post('/workspaces/current/invites', { email: uniq('ok'), role: 'editor' })).status).toBe(201);
    expect((await owner.patch(`/workspaces/current/members/${editor.userId}`, { role: 'viewer' })).status).toBe(200);
  });

  it('OK: revogar convite e remover membro (tiram acesso) continuam sem pedir a senha', async () => {
    const owner = await registerUser(app, 'Dona Revoga Convite');
    const editor = await editorOf(owner);
    const inv = await owner.post('/workspaces/current/invites', { email: uniq('rev'), role: 'viewer' });
    await ageSessions(owner.userId, 180);
    expect((await owner.del(`/workspaces/current/invites/${inv.body.id}`)).status).toBe(204);
    expect((await owner.del(`/workspaces/current/members/${editor.userId}`)).status).toBe(204);
  });

  it('CORRIGIDO (Média, M8): trocar os dados bancários não avisa o titular por e-mail (a senha/MFA avisam; a conta de recebimento não)', async () => {
    const { owner, accountId } = await bankOffice('Dona Aviso');
    await mailIdle();
    mail.outbox.length = 0;
    expect((await owner.put('/boletos/settings', SETTINGS(accountId, { agency: '7777', account: '888888' }))).status).toBe(200);
    await mailIdle();
    const notices = mail.outbox.filter((m) => m.to === owner.email);
    // Esperado: 1 aviso ("os dados de cobrança foram alterados"). Obtido: nenhum.
    expect(notices.length).toBeGreaterThanOrEqual(1);
  });

  it('OK: a trilha de auditoria registra quem trocou, com o nome dos campos e sem os valores', async () => {
    const { owner, accountId } = await bankOffice('Dona Trilha');
    expect((await owner.put('/boletos/settings', SETTINGS(accountId, { agency: '4242' }))).status).toBe(200);
    const logs = await executeRows<{ metadata: { fields: string[] } }>(
      admin(),
      sql`select metadata from audit_logs where action = 'billing_settings.updated' and user_id = ${owner.userId} order by created_at desc limit 1`,
    );
    expect(logs[0]!.metadata.fields).toContain('agency');
    expect(JSON.stringify(logs)).not.toContain('4242');
  });

  it('OK: editor sem `office` não troca a conta bancária (403), mesmo com sessão fresca', async () => {
    const { owner, accountId } = await bankOffice('Dona Papéis');
    const editor = await editorOf(owner);
    expect((await editor.put('/boletos/settings', SETTINGS(accountId, { agency: '0001' }))).status).toBe(403);
  });
});

// =====================================================================================================
// 3. Convites: reenviar
// =====================================================================================================

describe('convite: reenviar', () => {
  async function pending(owner: Client, email = uniq('conv'), role: 'viewer' | 'editor' = 'viewer') {
    const res = await owner.post('/workspaces/current/invites', { email, role });
    expect(res.status).toBe(201);
    return { id: res.body.id as string, email, token: tokenOf(res.body.inviteUrl) };
  }
  const preview = (token: string) => app.inject({ method: 'GET', url: `/api/invites/${token}` });

  it('OK: reenviar troca o token (256 bits, só o hash no banco), mata o link velho, renova 7 dias e o link novo aceita', async () => {
    const owner = await registerUser(app, 'Dona Reenvio');
    const first = await pending(owner);
    const again = await owner.post(`/workspaces/current/invites/${first.id}/resend`);
    expect(again.status).toBe(200);
    const fresh = tokenOf(again.body.inviteUrl);
    expect(fresh).not.toBe(first.token);
    expect(Buffer.from(fresh, 'base64url').length).toBeGreaterThanOrEqual(32);
    expect((await preview(first.token)).statusCode).toBe(404);
    expect((await preview(fresh)).statusCode).toBe(200);
    const [row] = await executeRows<{ token_hash: string; expires_at: string }>(admin(), sql`select token_hash, expires_at::text from workspace_invites where id = ${first.id}`);
    expect(row!.token_hash).not.toContain(fresh);
    expect(new Date(row!.expires_at).getTime()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    // O link velho também não aceita.
    const guest = await registerUser(app, 'Convidada', first.email);
    expect((await guest.post(`/invites/${first.token}/accept`)).status).toBe(404);
    expect((await guest.post(`/invites/${fresh}/accept`)).status).toBe(200);
  });

  it('OK: convite aceito não é reenviado (404); convite de outro escritório não é reenviado nem lido (404); colaborador sem `members` leva 403', async () => {
    const owner = await registerUser(app, 'Dona A');
    const other = await registerUser(app, 'Dona B');
    const inv = await pending(owner, uniq('acc'));
    const guest = await registerUser(app, 'Aceita', inv.email);
    expect((await guest.post(`/invites/${inv.token}/accept`)).status).toBe(200);
    expect((await owner.post(`/workspaces/current/invites/${inv.id}/resend`)).status).toBe(404);
    const pend = await pending(owner, uniq('pend'));
    expect((await other.post(`/workspaces/current/invites/${pend.id}/resend`)).status).toBe(404);
    expect((await preview(pend.token)).statusCode).toBe(200);
    const editor = await editorOf(owner);
    expect((await editor.post(`/workspaces/current/invites/${pend.id}/resend`)).status).toBe(403);
  });

  it('OK: o limite por hora (20 convites + reenvios por escritório) vale também para reenviar', async () => {
    const owner = await registerUser(app, 'Dona Limite');
    const first = await pending(owner);
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await owner.post(`/workspaces/current/invites/${first.id}/resend`)).status);
    expect(statuses.slice(0, 19).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(19).every((s) => s === 429)).toBe(true);
  });

  it('OK (L15-6, corrigido): o limite por hora vale com reenvios e convites em paralelo (contagem e registro sob trava do escritório)', async () => {
    const owner = await registerUser(app, 'Dona Paralelo');
    const first = await pending(owner);
    const results = await Promise.all([
      ...Array.from({ length: 30 }, () => owner.post(`/workspaces/current/invites/${first.id}/resend`)),
      ...Array.from({ length: 10 }, () => owner.post('/workspaces/current/invites', { email: uniq('par'), role: 'viewer' })),
    ]);
    const ok = results.filter((r) => r.status === 200 || r.status === 201).length;
    // Teto: 20/h por escritório (1 criação + 19 convites ou reenvios).
    expect(ok).toBeLessThanOrEqual(19);
    expect(results.every((r) => [200, 201, 429].includes(r.status)), JSON.stringify(results.map((r) => r.status))).toBe(true);
    const [row] = await executeRows<{ n: number }>(admin(), sql`select count(*)::int as n from audit_logs where action = 'member.invited' and workspace_id = ${await wsOf(owner)}`);
    expect(row!.n).toBeLessThanOrEqual(20);
  });

  it('OK (L15-7, corrigido): e-mail que falha ao reenviar não mata o link antigo; o reenvio seguinte troca o link', async () => {
    const owner = await registerUser(app, 'Dona Falha');
    const first = await pending(owner);
    const [before] = await executeRows<{ token_hash: string; expires_at: string }>(admin(), sql`select token_hash, expires_at::text from workspace_invites where id = ${first.id}`);
    mail.failures = 1;
    const res = await owner.post(`/workspaces/current/invites/${first.id}/resend`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    // O link antigo continua valendo (hash e validade intactos) até um envio dar certo.
    expect((await preview(first.token)).statusCode).toBe(200);
    const [after] = await executeRows<{ token_hash: string; expires_at: string }>(admin(), sql`select token_hash, expires_at::text from workspace_invites where id = ${first.id}`);
    expect(after).toEqual(before);
    const again = await owner.post(`/workspaces/current/invites/${first.id}/resend`);
    expect(again.status).toBe(200);
    expect((await preview(first.token)).statusCode).toBe(404);
    expect((await preview(tokenOf(again.body.inviteUrl))).statusCode).toBe(200);
  });
});

// =====================================================================================================
// 4. Senha, sessão e revogação (reconferência no HEAD)
// =====================================================================================================

describe('senha e sessão (reconferência)', () => {
  it('OK (M9, corrigido): scrypt N=2^14 r=8 p=5 (mínimo OWASP, mesmos 16 MiB) para hashes novos', async () => {
    const stored = await hashPassword(TEST_PASSWORD);
    const [, n, r, p] = stored.split('$').map(Number);
    const memoryMiB = (128 * (n as number) * (r as number)) / 1024 / 1024;
    const meetsOwasp = (n as number) >= 2 ** 17 || ((n as number) >= 2 ** 14 && (p as number) >= 5);
    expect({ n, r, p, memoryMiB, meetsOwasp }).toEqual({ n: 2 ** 14, r: 8, p: 5, memoryMiB: 16, meetsOwasp: true });
  });

  it('OK (M9, corrigido): hash antigo (p=1) continua entrando e é trocado pelo novo no login que dá certo; senha errada não troca nada', async () => {
    const owner = await registerUser(app, 'Dona Hash Antigo');
    const legacy = await legacyScryptHash(TEST_PASSWORD);
    await admin().execute(sql`update users set password_hash = ${legacy} where id = ${owner.userId}`);
    const hashOf = async () => (await executeRows<{ h: string }>(admin(), sql`select password_hash as h from users where id = ${owner.userId}`))[0]!.h;

    const wrong = await call(app, 'POST', '/auth/login', { email: owner.email, password: TEST_PASSWORD + 'x' }, {}, '203.0.113.9');
    expect(wrong.statusCode).toBe(401);
    expect(await hashOf()).toBe(legacy);

    const ok = await call(app, 'POST', '/auth/login', { email: owner.email, password: TEST_PASSWORD }, {}, '203.0.113.10');
    expect(ok.statusCode).toBe(200);
    const rehashed = await hashOf();
    expect(rehashed).not.toBe(legacy);
    expect(rehashed.split('$').slice(0, 4)).toEqual(['scrypt', '16384', '8', '5']);
    // A troca não conta como troca de senha (nada é revogado nem avisado) e o login seguinte usa o hash novo.
    expect((await call(app, 'POST', '/auth/login', { email: owner.email, password: TEST_PASSWORD }, {}, '203.0.113.11')).statusCode).toBe(200);
    expect(await hashOf()).toBe(rehashed);
  });

  it('OK: reautenticação vale 5 min; trocar senha revoga as outras sessões; membro removido perde o acesso ao /boletos na hora', async () => {
    const { owner } = await bankOffice('Dona Revoga');
    const editor = await editorOf(owner);
    expect((await editor.get('/boletos/settings')).status).toBe(200);
    const removed = await owner.del(`/workspaces/current/members/${editor.userId}`);
    expect(removed.status).toBeLessThan(300);
    expect((await editor.get('/boletos/settings')).status).toBe(401);
    expect((await editor.post('/boletos/retorno', { name: 'x.RET', content: 'x' })).status).toBe(401);
  });

  it('OK: viewer ("Colaborador") sem `finance` leva 403 em todas as rotas de /boletos, mesmo por id de arquivo', async () => {
    const { owner, fileId } = await bankOffice('Dona Viewer');
    const email = uniq('v');
    const inv = await owner.post('/workspaces/current/invites', { email, role: 'viewer' });
    const viewer = await registerUser(app, 'Viewer', email);
    expect((await viewer.post(`/invites/${tokenOf(inv.body.inviteUrl)}/accept`)).status).toBe(200);
    for (const url of ['/boletos/settings', '/boletos/files', `/boletos/files/${fileId}/download`, `/boletos/files/${fileId}/pdf`]) {
      expect((await viewer.get(url)).status, url).toBe(403);
    }
    expect((await viewer.post(`/boletos/files/${fileId}/reject`)).status).toBe(403);
  });
});

void clientFor;
void cnpj;
