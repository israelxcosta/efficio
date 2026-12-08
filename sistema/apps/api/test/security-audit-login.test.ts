// Auditoria de login e sessões (agente security-auth-login, 30/11/2026). Testes de ataque: os que
// falham provam um defeito (ver o relatório); os que passam documentam tentativas de contorno barradas.

import { and, eq, sql } from 'drizzle-orm';
import { newPasswordSchema, REAUTH_REQUIRED_ERROR } from '@effinance/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { auditLogs } from '../src/db/schema';
import { MemoryMailer, safeReplyTo } from '../src/lib/mailer';
import { OutboxMailer, outboxOf } from '../src/lib/mail-outbox';
import { createSmtpMailer } from '../src/lib/mailer-smtp';
import { runDailyDigest } from '../src/jobs/daily-digest';
import { FakeDriveProvider } from '../src/modules/drive/provider';
import { signState, verifyState } from '../src/modules/drive/service';
import { totpCode, totpStep } from '../src/lib/totp';
import { MFA_MAX_FAILURES } from '../src/modules/auth/mfa';
import { LOGIN_FAILED_MESSAGE, LOGIN_MAX_FAILURES } from '../src/modules/auth/service';
import { driveCookieOf, TEST_BROWSER_COOKIE, testBinding } from './drive-helpers';
import { admin, clientFor, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';
import { cnpj, member, myTask, PDF_BASE64 } from './task-helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
});

const outbox = () => (app.platform.mailer as MemoryMailer).outbox;

const login = (email: string, password: string, ip = '198.51.100.1') =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, headers: { 'x-forwarded-for': ip } });

const verifyMfa = (mfaToken: string, code: string, ip = '198.51.100.1') =>
  app.inject({ method: 'POST', url: '/api/auth/mfa/verify', payload: { mfaToken, code }, headers: { 'x-forwarded-for': ip } });

/** Sessão aberta há mais tempo que a janela de step-up (5 min) e sem reautenticação. */
async function ageSession(c: Client) {
  await admin().execute(sql`update sessions set session_started_at = now() - interval '10 minutes' where user_id = ${c.userId}`);
  await admin().execute(sql`delete from audit_logs where user_id = ${c.userId} and action = 'auth.reauthenticated'`);
}

async function enableMfa(c: Client): Promise<{ secret: string; recoveryCodes: string[] }> {
  const setup = await c.post('/auth/mfa/setup');
  const secret = setup.body.secret as string;
  const enabled = await c.post('/auth/mfa/enable', { code: await totpCode(secret, totpStep()) });
  expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
  return { secret, recoveryCodes: enabled.body.recoveryCodes };
}

/** Códigos de 6 dígitos que certamente NÃO valem agora (fora dos passos −1, 0 e +1). */
async function wrongCodes(secret: string, n: number): Promise<string[]> {
  const step = totpStep();
  const valid = new Set(await Promise.all([step - 1, step, step + 1].map((s) => totpCode(secret, s))));
  const out: string[] = [];
  for (let i = 0; out.length < n; i++) {
    const code = String((100_003 + i * 7_919) % 1_000_000).padStart(6, '0');
    if (!valid.has(code)) out.push(code);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Achados (testes que falham)
// ---------------------------------------------------------------------------------------------------

describe('A1 [corrigido] — step-up com 2FA: senha sem código não pode carimbar a sessão (CWE-308)', () => {
  it('quem tem a sessão e a senha (sem o TOTP) não gera novos códigos de recuperação', async () => {
    const victim = await registerUser(app, 'Dona', 'dona-stepup@teste.com');
    const { secret } = await enableMfa(victim);
    await ageSession(victim);

    // Atacante: sessão roubada + senha vazada, sem o celular. Chama "desligar 2FA" com a senha e um
    // código errado: a resposta é 422 (código inválido)…
    const [bad] = await wrongCodes(secret, 1);
    const disable = await victim.post('/auth/mfa/disable', { code: bad, password: TEST_PASSWORD });
    expect(disable.status).toBe(422);

    // …mas o step-up já carimbou a sessão como reautenticada (só com a senha). Em seguida, sem senha
    // nem código, pede novos códigos de recuperação: deveria ser 422 reauth_required.
    const codes = await victim.post('/auth/mfa/recovery-codes', {});
    expect.soft(codes.status, 'novos códigos de recuperação sem o 2FA').toBe(422);
    expect.soft(codes.body).toMatchObject({ error: REAUTH_REQUIRED_ERROR });

    // Impacto: com um código recém-emitido, o atacante entra de qualquer lugar sem o TOTP.
    if (codes.status === 200) {
      const fresh = await login(victim.email, TEST_PASSWORD, '203.0.113.99');
      const entered = await verifyMfa(fresh.json().mfaToken, codes.body.recoveryCodes[0], '203.0.113.99');
      expect.soft(entered.statusCode, 'login novo só com senha + código de recuperação forjado').not.toBe(200);
    }
  });
});

describe('A2 [corrigido] — orçamentos por conta não são atômicos: rajada concorrente passa do limite (CWE-367 / CWE-307)', () => {
  it('login: 60 senhas erradas simultâneas (IPs diferentes) são todas testadas contra o hash real', async () => {
    const user = await registerUser(app, 'Alvo', 'rajada@teste.com');
    const burst = 60;
    await Promise.all(Array.from({ length: burst }, (_, i) => login(user.email, `senha-errada-${i}`, `198.51.100.${i + 1}`)));
    const rows = await admin()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.userId, user.userId), eq(auditLogs.action, 'auth.login_failed')));
    const tested = rows.filter((r) => (r.metadata as { locked?: boolean } | null)?.locked !== true).length;
    // Esperado: no máximo LOGIN_MAX_FAILURES (20) palpites avaliados; o resto deveria cair no bloqueio.
    expect(tested).toBeLessThanOrEqual(LOGIN_MAX_FAILURES);
  });

  it('MFA: 40 códigos errados simultâneos com o mesmo desafio são todos avaliados (orçamento = 10)', async () => {
    const user = await registerUser(app, 'Alvo', 'rajada-mfa@teste.com');
    const { secret } = await enableMfa(user);
    const challenge = await login(user.email, TEST_PASSWORD);
    const mfaToken = challenge.json().mfaToken as string;
    const codes = await wrongCodes(secret, 40);
    const res = await Promise.all(codes.map((code, i) => verifyMfa(mfaToken, code, `2001:db8:${i + 1}::1`)));
    const evaluated = res.filter((r) => r.statusCode === 401).length;
    const limited = res.filter((r) => r.statusCode === 429).length;
    expect(evaluated + limited).toBe(codes.length);
    // Esperado: só MFA_MAX_FAILURES (10) códigos avaliados; os demais, 429.
    expect(evaluated).toBeLessThanOrEqual(MFA_MAX_FAILURES);
  });
});

describe('A3 [corrigido] — senhas comuns são aceitas (ASVS 5.0 6.2.4 / NIST 800-63B 3.1.1.2)', () => {
  it('a política recusa senhas das listas de vazamento que cabem na regra "10+ com letras e números"', async () => {
    for (const pw of ['password123', 'qwerty123456', 'senha123456', 'abc1234567']) {
      expect.soft(newPasswordSchema.safeParse(pw).success, pw).toBe(false);
    }
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Fraca', email: 'fraca@teste.com', password: 'password123', acceptTerms: true },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('A4 [corrigido] — o titular não é avisado quando a senha ou o 2FA mudam (ASVS 5.0 6.3.7)', () => {
  it('troca de senha, redefinição e desligar o 2FA mandam aviso para o e-mail da conta', async () => {
    const user = await registerUser(app, 'Dona', 'aviso@teste.com');
    // O OutboxMailer entrega depois que a rota respondeu: espera a fila antes de olhar a caixa.
    const settle = () => outboxOf(app.platform.mailer)!.idle();
    const toUser = () => outbox().filter((m) => m.to === user.email);

    outbox().length = 0;
    expect((await user.post('/auth/password', { currentPassword: TEST_PASSWORD, newPassword: 'outra-senha-forte-2' })).status).toBe(204);
    await settle();
    expect.soft(toUser().length, 'aviso de troca de senha').toBeGreaterThanOrEqual(1);

    outbox().length = 0;
    await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: user.email } });
    await settle();
    const token = /#token=([A-Za-z0-9_-]+)/.exec(outbox().at(-1)?.text ?? '')?.[1];
    expect(token).toBeDefined();
    outbox().length = 0;
    const reset = await app.inject({ method: 'POST', url: '/api/auth/password/reset', payload: { token, password: 'terceira-senha-3' } });
    expect(reset.statusCode).toBe(204);
    await settle();
    expect.soft(toUser().length, 'aviso de senha redefinida').toBeGreaterThanOrEqual(1);

    const relogin = await login(user.email, 'terceira-senha-3');
    const c = clientFor(app, relogin.json().token, user.userId, user.email);
    const { secret } = await enableMfa(c);
    await admin().execute(sql`update users set mfa_last_step = null where id = ${user.userId}`);
    outbox().length = 0;
    const off = await c.post('/auth/mfa/disable', { code: await totpCode(secret, totpStep()), password: 'terceira-senha-3' });
    expect(off.status).toBe(204);
    await settle();
    expect.soft(toUser().length, 'aviso de 2FA desligado').toBeGreaterThanOrEqual(1);
  });
});

describe('A5 [corrigido] — sessão de 2FA vale semanas sem reautenticar (NIST 800-63B AAL2, ASVS 7.3)', () => {
  it('um refresh parado há 6 dias, numa sessão aberta há 80, ainda renova o acesso', async () => {
    const user = await registerUser(app, 'Dona', 'sessao-longa@teste.com');
    await admin().execute(
      sql`update sessions set session_started_at = now() - interval '80 days', last_used_at = now() - interval '6 days' where user_id = ${user.userId}`,
    );
    const res = await app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { effinance_refresh: user.refreshToken! } });
    // Esperado (AAL2): reautenticação ao menos a cada 24 h e após inatividade longa → 401.
    expect(res.statusCode).toBe(401);
  });
});

describe('pentest 30/11 (M-1, I-4): cadastro fechado não abre espaço para membro nem ex-membro', () => {
  it('colaborador não cria espaço próprio; removido perde a sessão; nome com quebra de linha é recusado', async () => {
    const owner = await registerUser(app, 'Dona', 'dona-espacos@teste.com');
    const invite = await owner.post('/workspaces/current/invites', { email: 'colab-espaco@teste.com', role: 'editor' });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    const inviteToken = String(invite.body.inviteUrl).split('/').at(-1);
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Colab', email: 'colab-espaco@teste.com', password: TEST_PASSWORD, acceptTerms: true, inviteToken },
    });
    expect(reg.statusCode, reg.body).toBe(201);
    const colab = clientFor(app, reg.json().token, reg.json().user.id, 'colab-espaco@teste.com');
    const refreshCookie = reg.cookies.find((c) => c.name === 'effinance_refresh')!.value;
    app.platform.signupEnabled = false;
    try {
      expect((await colab.post('/workspaces', { name: 'Boleto vencido: pague aqui' })).status).toBe(403);
      // The owner still creates another workspace.
      expect((await owner.post('/workspaces', { name: 'Filial' })).status).toBe(201);
    } finally {
      app.platform.signupEnabled = true;
    }
    expect((await owner.put('/workspaces/current', { name: 'Linha 1\r\nBcc: x@y.z' })).status).toBe(400);

    expect((await owner.del(`/workspaces/current/members/${reg.json().user.id}`)).status).toBe(204);
    const res = await app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { effinance_refresh: refreshCookie } });
    expect(res.statusCode).toBe(401);
  });
});

describe('A6 [corrigido] — login confirma a senha de quem não participa mais de nenhum espaço (CWE-204)', () => {
  it('senha certa e senha errada respondem igual para um membro removido', async () => {
    const owner = await registerUser(app, 'Dona', 'dona-oraculo@teste.com');
    const invite = await owner.post('/workspaces/current/invites', { email: 'ex@teste.com', role: 'viewer' });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    const inviteToken = String(invite.body.inviteUrl).split('/').at(-1);
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Ex', email: 'ex@teste.com', password: TEST_PASSWORD, acceptTerms: true, inviteToken },
    });
    expect(reg.statusCode, reg.body).toBe(201);
    expect((await owner.del(`/workspaces/current/members/${reg.json().user.id}`)).status).toBe(204);

    const right = await login('ex@teste.com', TEST_PASSWORD, '203.0.113.10');
    const wrong = await login('ex@teste.com', 'senha-errada-1', '203.0.113.11');
    expect(right.statusCode).toBe(401);
    expect(wrong.json().message).toBe(LOGIN_FAILED_MESSAGE);
    expect(right.json()).toEqual(wrong.json());
  });
});

// ---------------------------------------------------------------------------------------------------
// Tentativas de contorno barradas (testes que passam)
// ---------------------------------------------------------------------------------------------------

describe('contornos barrados', () => {
  it('caixa do e-mail, IPs (IPv4/IPv6) e X-Forwarded-For trocados não dão orçamento novo; espaço/Unicode são 400', async () => {
    const user = await registerUser(app, 'Alvo', 'alvo-variantes@teste.com');
    const variants = ['ALVO-VARIANTES@TESTE.COM', 'Alvo-Variantes@Teste.Com', 'alvo-variantes@teste.com'];
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      const ip = i % 2 ? `2001:db8:${i}::${i}` : `192.0.2.${i + 1}`;
      expect((await login(variants[i % variants.length]!, `errada-${i}`, ip)).statusCode).toBe(401);
    }
    expect((await login('ALVO-variantes@teste.COM', TEST_PASSWORD, '203.0.113.200')).statusCode).toBe(401);
    for (const email of [' alvo-variantes@teste.com', 'alvo-variantes@teste.com​', 'ａlvo-variantes@teste.com']) {
      expect((await login(email, TEST_PASSWORD, '203.0.113.201')).statusCode).toBe(400);
    }
  });

  it('confusão de tipo de token: desafio MFA não serve como acesso e acesso não serve como desafio', async () => {
    const user = await registerUser(app, 'Dona', 'tipos@teste.com');
    await enableMfa(user);
    const mfaToken = (await login(user.email, TEST_PASSWORD)).json().mfaToken as string;
    const asAccess = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${mfaToken}` } });
    expect(asAccess.statusCode).toBe(401);
    const asChallenge = await verifyMfa(user.token, '123456');
    expect(asChallenge.statusCode).toBe(401);
  });

  it('link de redefinição: o anterior morre quando outro é pedido e cada link vale uma vez', async () => {
    const user = await registerUser(app, 'Dona', 'reset-unico@teste.com');
    const link = async () => {
      await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: user.email } });
      await outboxOf(app.platform.mailer)!.idle();
      return /#token=([A-Za-z0-9_-]+)/.exec(outbox().at(-1)?.text ?? '')![1]!;
    };
    const first = await link();
    const second = await link();
    expect(second).toHaveLength(43);
    const reset = (token: string, password: string) =>
      app.inject({ method: 'POST', url: '/api/auth/password/reset', payload: { token, password } });
    expect((await reset(first, 'nova-senha-forte-1')).statusCode).toBe(422);
    expect((await reset(second, 'nova-senha-forte-1')).statusCode).toBe(204);
    expect((await reset(second, 'outra-senha-forte-2')).statusCode).toBe(422);
    const rows = await admin().execute(sql`select token_hash from password_resets where user_id = ${user.userId}`);
    expect(JSON.stringify(rows)).not.toContain(second);
  });

  it('CSRF: mutação com o cookie de acesso vinda de outra origem é recusada', async () => {
    const user = await registerUser(app, 'Dona', 'csrf@teste.com');
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { effinance_token: user.token, effinance_refresh: user.refreshToken! },
      headers: { origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(403);
    expect((await user.get('/auth/me')).status).toBe(200);
  });
});

// ===================================================================================================
// Auditoria 02/12/2026 (security-auth-login): mudanças desde 74b060a — convites com nome, ajustes e o
// papel Sócio; Reply-To/HTML no mailer; e-mail diário de pendências; OAuth do Google Drive.
// ===================================================================================================

/** Drive falso com duas contas Google: a do escritório (`good-code`) e a de um atacante. */
class TwoAccountsDrive extends FakeDriveProvider {
  override async exchangeCode(code: string) {
    if (code === 'attacker-code') return { refreshToken: 'attacker-refresh', email: 'atacante@evil.example' };
    return super.exchangeCode(code);
  }
}

const inviteTokenOf = (res: { body: { inviteUrl: string } }) => String(res.body.inviteUrl).split('/convite/')[1]!;

describe('auditoria 02/12/2026 — convites, e-mails e OAuth do Google Drive', () => {
  const STATE_SECRET = 'x'.repeat(40);
  let driveApp: App;
  beforeAll(async () => {
    driveApp = await createTestApp({ drive: { provider: new TwoAccountsDrive(), stateSecret: STATE_SECRET } });
  });
  afterAll(async () => {
    await driveApp.close();
  });

  const callback = (query: string, cookie?: string) =>
    driveApp.inject({ method: 'GET', url: `/api/public/drive/google/callback?${query}`, headers: cookie ? { cookie } : {} });
  /** The owner's browser cookie of the last `stateFor` (the state is bound to it). */
  let ownerCookie = '';
  async function stateFor(owner: Client): Promise<string> {
    const res = await owner.post('/drive/google/connect');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    ownerCookie = driveCookieOf(res);
    return new URL(res.body.url).searchParams.get('state')!;
  }

  // ------------------------------------------------------------------------------------- achados

  it('CORRIGIDO L1 [Média] — antes: o `state` do OAuth não é de uso único: repetido com o código de outra conta Google, troca a conta conectada (CWE-294, RFC 9700 §4.7)', async () => {
    const ana = await registerUser(driveApp, 'Ana Dona');
    const state = await stateFor(ana);
    const first = await callback(`code=good-code&state=${encodeURIComponent(state)}`, ownerCookie);
    expect(first.headers.location).toContain('drive=ok');
    // O mesmo state (histórico do navegador, URL do Google, print de tela) dentro de 10 min, com o código
    // da conta Google do atacante: o escritório passa a copiar todos os anexos para o Drive dele.
    const replay = await callback(`code=attacker-code&state=${encodeURIComponent(state)}`);
    expect(replay.headers.location, 'state reutilizado foi aceito').toContain('drive=erro');
    // Nem com o cookie do próprio navegador (uso único no servidor).
    expect((await callback(`code=attacker-code&state=${encodeURIComponent(state)}`, ownerCookie)).headers.location).toContain('drive=erro');
    expect((await ana.get('/drive')).body.accountEmail).toBe('escritorio@efficio.com.br');
  });

  it('CORRIGIDO L2 [Média] — antes: o `state` não está amarrado ao navegador de quem pediu: o link de consentimento de um atacante conecta o Google da vítima ao espaço dele (OAuth CSRF, RFC 9700 §4.7.1)', async () => {
    const eve = await registerUser(driveApp, 'Eve Atacante');
    const state = await stateFor(eve);
    // Eve manda à vítima o link do Google (legítimo, com o client_id do Efficio). A vítima consente no
    // próprio navegador, que não tem sessão da Eve (nenhum cookie): o callback aceita assim mesmo.
    const res = await callback(`code=good-code&state=${encodeURIComponent(state)}`);
    expect(res.headers.location, 'callback concluído sem a sessão de quem pediu a conexão').toContain('drive=erro');
    expect((await eve.get('/drive')).body.connected).toBe(false);
  });

  it('CORRIGIDO L3 [Baixa] — antes: permissões concedidas no convite (ex.: ver acessos dos clientes) não ficam na trilha de auditoria (ASVS 5.0 16.3.2)', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const email = `colab-${Date.now()}@teste.com`;
    const invite = await ana.post('/workspaces/current/invites', { name: 'Davi', email, role: 'viewer', overrides: { clientCredentials: true, finance: true } });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    const davi = await registerUser(app, 'Davi', email);
    expect((await davi.post(`/invites/${inviteTokenOf(invite)}/accept`)).status).toBe(200);
    const perms = (await ana.get(`/workspaces/current/members/${davi.userId}/permissions`)).body;
    expect(perms.effective).toMatchObject({ clientCredentials: true, finance: true });
    // PUT .../permissions grava `member.permissions_changed` com as chaves; pelo convite, nada.
    const rows = await admin()
      .select({ action: auditLogs.action, metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, (await ana.get('/auth/me')).body.workspace.id)));
    expect(JSON.stringify(rows), 'nenhum registro de auditoria cita as permissões concedidas').toContain('clientCredentials');
  });

  // ------------------------------------------------------------------------------ contornos barrados

  it('convite: ajustes não concedem "Membros e permissões"; Sócio e Administrador não convidam', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const email = `socio-${Date.now()}@teste.com`;
    const invite = await ana.post('/workspaces/current/invites', { email, role: 'partner', overrides: { members: true, inexistente: true, 'page.audit': false } });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    const socio = await registerUser(app, 'Sócio', email);
    expect((await socio.post(`/invites/${inviteTokenOf(invite)}/accept`)).status).toBe(200);
    const perms = (await ana.get(`/workspaces/current/members/${socio.userId}/permissions`)).body;
    expect(perms.effective.members).toBe(false);
    expect(perms.overrides).toEqual({ 'page.audit': false });
    expect((await socio.get('/auth/me')).body.workspace.permissions.members).toBe(false);
    expect((await socio.post('/workspaces/current/invites', { email: 'x@teste.com', role: 'viewer', overrides: { members: true } })).status).toBe(403);
    expect((await socio.get('/workspaces/current/invites')).status).toBe(403);
    expect((await socio.put(`/workspaces/current/members/${socio.userId}/permissions`, { overrides: { members: true } })).status).toBe(403);
    // Linha antiga com `members: true` gravado direto no banco também não vale.
    await admin().execute(sql`update workspace_members set permissions = '{"members": true}'::jsonb where user_id = ${socio.userId} and role = 'partner'`);
    expect((await socio.get('/workspaces/current/invites')).status).toBe(403);
  });

  it('convite: outro e-mail, reuso, convite revogado, expirado e reuso depois de removido são recusados', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const email = `alvo-${Date.now()}@teste.com`;
    const invite = await ana.post('/workspaces/current/invites', { name: 'Alvo', email, role: 'editor' });
    const token = inviteTokenOf(invite);
    const register = (e: string, inviteToken: string) =>
      app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'X', email: e, password: TEST_PASSWORD, acceptTerms: true, inviteToken } });

    expect((await register('outro@teste.com', token)).statusCode).toBe(403);
    expect((await register(email.toUpperCase().replace('@', '+x@'), token)).statusCode).toBe(403);
    const eve = await registerUser(app, 'Eve');
    expect((await eve.post(`/invites/${token}/accept`)).status).toBe(403);

    const alvo = await registerUser(app, 'Alvo', email);
    expect((await alvo.post(`/invites/${token}/accept`)).status).toBe(200);
    expect((await alvo.post(`/invites/${token}/accept`)).status).toBe(404);
    expect((await register(`novo-${Date.now()}@teste.com`, token)).statusCode).toBe(404);

    // Removido: o link antigo não o traz de volta.
    expect((await ana.del(`/workspaces/current/members/${alvo.userId}`)).status).toBe(204);
    const back = await app.inject({ method: 'POST', url: `/api/invites/${token}/accept`, headers: { authorization: `Bearer ${alvo.token}` } });
    expect(back.statusCode).not.toBe(200);
    expect((await ana.get('/workspaces/current/members')).body.some((m: { userId: string }) => m.userId === alvo.userId)).toBe(false);

    // Revogado e expirado.
    const revoked = await ana.post('/workspaces/current/invites', { email: `rev-${Date.now()}@teste.com`, role: 'viewer' });
    expect((await ana.del(`/workspaces/current/invites/${revoked.body.id}`)).status).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/api/invites/${inviteTokenOf(revoked)}` })).statusCode).toBe(404);
    const expEmail = `exp-${Date.now()}@teste.com`;
    const expired = await ana.post('/workspaces/current/invites', { email: expEmail, role: 'viewer' });
    await admin().execute(sql`update workspace_invites set expires_at = now() - interval '1 minute' where id = ${expired.body.id}`);
    expect((await register(expEmail, inviteTokenOf(expired))).statusCode).toBe(422);
  });

  it('e-mail do convite: nome com quebra de linha é 400; assunto numa linha; Reply-To só endereço simples', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    for (const name of ['Ana\r\nBcc: x@evil.example', 'Ana Bcc: x@evil.example', 'Ana\u0085x'.replace('\u0085', '\n')]) {
      expect((await ana.post('/workspaces/current/invites', { name, email: `n-${Date.now()}@teste.com`, role: 'viewer' })).status).toBe(400);
    }
    expect((await ana.post('/workspaces/current/invites', { email: 'a@b.com\r\nBcc: x@evil.example', role: 'viewer' })).status).toBe(400);
    const ok = await ana.post('/workspaces/current/invites', { name: 'Bia Lima', email: `bia-${Date.now()}@teste.com`, role: 'partner' });
    expect(ok.status).toBe(201);
    const mail = outbox().at(-1)!;
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toMatch(/^Olá, Bia Lima\.\n\n.*como Sócio\(a\)\./s);

    for (const bad of ['a@b.com\r\nBcc: x@evil.example', 'Nome <a@b.com>', 'a@b.com, x@evil.example', 'a@b.com;x@evil.example', '"x"@b.com', 'a@b.com Bcc: x@y.z']) {
      expect(safeReplyTo(bad), bad).toBeUndefined();
    }
    expect(safeReplyTo(' escritorio@efficio.com.br ')).toBe('escritorio@efficio.com.br');
    const sent: Record<string, unknown>[] = [];
    const smtp = await createSmtpMailer(
      { from: 'nao-responda@efficio.com.br', host: 'smtp.example', port: 587, secure: false, user: 'u', password: 'p' },
      () => ({ sendMail: async (m) => void sent.push(m) }),
    );
    await smtp.send({ to: 'cliente@teste.com', subject: 'Entrega\r\nBcc: x@evil.example', text: 't', replyTo: 'a@b.com\r\nBcc: x@evil.example' });
    expect(sent[0]).not.toHaveProperty('replyTo');
    expect(sent[0]!.subject).toBe('Entrega Bcc: x@evil.example');
  });

  it('e-mail diário: membro removido não recebe; quem está em dois espaços recebe só as tarefas de cada um', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const bruno = await member(app, ana, 'viewer', 'Bruno Colab');
    const dep = await ana.post('/tasks/departments', { name: 'Fiscal', memberIds: [ana.userId, bruno.userId] });
    expect((await ana.post('/tasks', { title: 'Tarefa do espaço A', assigneeId: bruno.userId, departmentId: dep.body.id, dueDate: '2026-10-20' })).status).toBe(201);
    // Bruno também é dono do próprio espaço (criado no cadastro), com uma tarefa lá.
    const own = await bruno.post('/auth/switch-workspace', { workspaceId: (await admin().execute(sql`select workspace_id from workspace_members where user_id = ${bruno.userId} and role = 'owner'`) as unknown as { workspace_id: string }[])[0]!.workspace_id });
    expect(own.status).toBe(200);
    expect((await myTask(bruno, { title: 'Tarefa do espaço B', dueDate: '2026-10-20' })).status).toBe(201);

    const run = async () => {
      const mailer = new MemoryMailer();
      await runDailyDigest({ db: app.db, mailer, appUrl: 'https://efficio.com.br', log: { info: () => {}, warn: () => {}, error: () => {} }, now: () => new Date('2026-10-20T11:00:00Z') });
      return mailer.outbox.filter((m) => m.to === bruno.email);
    };
    const before = await run();
    expect(before).toHaveLength(2);
    for (const m of before) expect(m.text.includes('espaço A') !== m.text.includes('espaço B')).toBe(true);

    const removed = await ana.del(`/workspaces/current/members/${bruno.userId}?replacementId=${ana.userId}`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
    const after = await run();
    expect(after).toHaveLength(1);
    expect(after[0]!.text).toContain('Tarefa do espaço B');
    expect(after[0]!.text).not.toContain('Tarefa do espaço A');
  });

  it('OAuth do Drive: state adulterado, expirado, de outro espaço ou de quem não é dono é recusado; o retorno nunca sai do appUrl', async () => {
    const ana = await registerUser(driveApp, 'Ana Dona');
    const wsAna = (await ana.get('/auth/me')).body.workspace.id as string;
    const socio = await member(driveApp, ana, 'partner', 'Sócio');
    const eve = await registerUser(driveApp, 'Eve');
    const wsEve = (await eve.get('/auth/me')).body.workspace.id as string;
    const appUrl = driveApp.platform.appUrl.replace(/\/+$/, '');
    // With the cookie of the browser each state is bound to: the refusal is for the reason under test.
    const refused = async (state: string, extra = '', cookie = ownerCookie) => {
      const res = await callback(`code=good-code&state=${encodeURIComponent(state)}${extra}`, cookie);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(`${appUrl}/configuracoes?aba=integracoes&drive=erro`);
    };

    const valid = await stateFor(ana);
    const [w, u, exp, nonce, mac] = valid.split('.') as [string, string, string, string, string];
    await refused([w, eve.userId, exp, nonce, mac].join('.'));
    await refused([wsEve, u, exp, nonce, mac].join('.'));
    await refused([w, u, String(Number(exp) + 3_600_000), nonce, mac].join('.'));
    await refused([w, u, exp, nonce, `${mac}A`].join('.'));
    await refused([w, u, exp, nonce, mac.slice(0, -1)].join('.'));
    // Assinado com o segredo certo, mas para quem não é dono do espaço.
    const b = await testBinding();
    await refused(await signState(STATE_SECRET, wsAna, socio.userId, b), '', TEST_BROWSER_COOKIE);
    await refused(await signState(STATE_SECRET, wsEve, ana.userId, b), '', TEST_BROWSER_COOKIE);
    expect(await verifyState(STATE_SECRET, await signState(STATE_SECRET, wsAna, ana.userId, b, Date.now() - 11 * 60_000))).toBeNull();
    // Parâmetros extras de redirecionamento não mudam o destino; `error` do Google também cai no erro.
    await refused(valid, '&redirect_uri=https%3A%2F%2Fevil.example&next=%2F%2Fevil.example&error=access_denied');
    expect((await ana.get('/drive')).body.connected).toBe(false);
  });
});

// ===================================================================================================
// Auditoria 03/12/2026 (security-auth-login): mudanças desde bfe41d6 — registro de e-mails (OutboxMailer,
// `email_log`), reset de senha e avisos de segurança passando pela fila única (1 e-mail/s).
// ===================================================================================================

describe('auditoria 03/12/2026 — reset de senha e avisos no registro de e-mails (OutboxMailer)', () => {
  type Row = Record<string, unknown>;
  const logRows = async () => (await admin().execute(sql`select * from email_log order by created_at`)) as unknown as Row[];

  it('email_log do reset e do aviso: sem token, link, nome nem e-mail completo; sem conteúdo guardado; não reenviável', async () => {
    const user = await registerUser(app, 'Joana Segredo', 'joana.segredo@teste.com');
    const wsId = String((await user.get('/auth/me')).body.workspace.id);
    await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: user.email } });
    await outboxOf(app.platform.mailer)!.idle();
    const token = /#token=([A-Za-z0-9_-]+)/.exec(outbox().at(-1)?.text ?? '')![1]!;
    const reset = await app.inject({ method: 'POST', url: '/api/auth/password/reset', payload: { token, password: 'nova-senha-forte-9' } });
    expect(reset.statusCode).toBe(204);
    await outboxOf(app.platform.mailer)!.idle();

    const rows = await logRows();
    expect(rows.map((r) => r.kind)).toEqual(['security', 'security']);
    const dump = JSON.stringify(rows);
    for (const secret of [token, '#token=', '/redefinir', 'Joana', user.email, 'joana.segredo@']) expect(dump).not.toContain(secret);
    for (const r of rows) {
      expect(r.workspace_id).toBeNull();
      expect(r.recipient).toBe('j***@teste.com');
      expect(r.payload).toBeNull();
      expect(r.ref).toBeNull();
      expect(r.status).toBe('sent');
    }
    // Uma linha sem escritório nunca é listada nem reenviada por um dono (o painel filtra por workspace_id).
    const again = await login(user.email, 'nova-senha-forte-9');
    expect(again.statusCode).toBe(200);
    const listed = await clientFor(app, again.json().token).get('/workspaces/current/email-log?page=1&pageSize=50');
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(String(rows[0]!.id));
    for (const r of rows) expect(await outboxOf(app.platform.mailer)!.resend(wsId, String(r.id))).toBe(false);
  });

  it('falha no envio do reset: linha `failed` sem conteúdo nem token no erro; nada fica para nova tentativa', async () => {
    const failing = createTestApp({
      mailer: {
        name: 'smtp',
        delivers: true,
        // Como o SMTP real (mailer-smtp.ts): só o código, nunca a mensagem.
        send: async () => {
          throw new Error('Falha ao enviar e-mail por SMTP (EENVELOPE 550)');
        },
      },
    });
    const a = await failing;
    try {
      await resetDb(a);
      const user = await registerUser(a, 'Rita', 'rita.falha@teste.com');
      const res = await a.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: user.email } });
      expect(res.statusCode).toBe(204);
      await outboxOf(a.platform.mailer)!.idle();
      const [row] = (await admin().execute(sql`select * from email_log`)) as unknown as Row[];
      expect(row).toMatchObject({ kind: 'security', status: 'failed', payload: null, recipient: 'r***@teste.com' });
      expect(String(row!.last_error)).toBe('Falha ao enviar e-mail por SMTP (EENVELOPE 550)');
      expect(JSON.stringify(row)).not.toMatch(/token=|redefinir|rita\.falha@|Rita/);
    } finally {
      await a.close();
    }
  });

  it('ACHADO L4 [Média] — o e-mail de redefinição não passa à frente das entregas: um membro em massa atrasa ou derruba o link (DoS do reset)', async () => {
    // Um membro manda 30 entregas/min, cada uma para até 6 e-mails do cliente (180/min); a fila sai a 60/min.
    // Aqui: 40 mensagens de entrega já na fila e, depois, o pedido de redefinição.
    const order: string[] = [];
    const inner = { name: 'memory' as const, delivers: false, send: async (m: { subject: string }) => void order.push(m.subject) };
    const queue = new OutboxMailer(inner, app.db, { gapMs: 5 });
    const bulk = Array.from({ length: 40 }, (_, i) =>
      queue.send({ to: `cliente${i}@cliente.com`, subject: `entrega ${i}`, text: 'x', meta: { kind: 'delivery' } }),
    );
    const reset = queue.send({ to: 'dona@teste.com', subject: 'Redefinição de senha — Efficio', text: 'link', meta: { kind: 'security' } });
    await Promise.all([...bulk, reset]);
    await queue.idle();
    // Esperado: o e-mail de segurança passa à frente (fila própria ou prioridade). Obtido: sai por último
    // (posição 40). No commit (fila única) ele espera tudo: 1800 na fila = 30 min, o link chega vencido. Na
    // cópia de trabalho de 03/12 (fila `urgent` × `bulk`), entrega e reset caem na MESMA fila `urgent`: com
    // 1 s entre e-mails e ≥ 20 entregas na frente, o reset é descartado após URGENT_MAX_WAIT_MS (204 e nada chega).
    // Corrigido (03/12): fila própria para segurança; só passam à frente as entregas que já tinham entrado na fila.
    expect(order.indexOf('Redefinição de senha — Efficio')).toBeLessThan(6);
  }, 30_000);

  it('ACHADO L5 [Média] — entregas esperam a fila dentro da transação e o registro precisa de outra conexão: o pool esgota e o login trava', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana.pool@teste.com');
    const cli = await ana.post('/clients', {
      name: 'Padaria Pool Ltda',
      document: cnpj(41_000_017),
      taxRegime: 'simples_nacional',
      simplesAnnex: 'I',
      contractStartDate: '2025-01-10',
      email: 'financeiro@pool.com.br',
    });
    expect(cli.status, JSON.stringify(cli.body)).toBe(201);
    const task = await myTask(ana, { title: 'Folha', clientId: cli.body.id, dueDate: '2026-10-30' });
    const file = await ana.post(`/tasks/${task.body.id}/attachments`, { fileName: 'f.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    expect(file.status, JSON.stringify(file.body)).toBe(201);

    // Entregas simultâneas (até o limite de 30/min por IP): cada uma segura uma conexão (transação do
    // escritório) enquanto `OutboxMailer.send` espera o INSERT em email_log, que pede outra conexão do pool.
    const sends = Array.from({ length: 12 }, () =>
      ana.post(`/tasks/${task.body.id}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [file.body.id] }),
    );
    await new Promise((r) => setTimeout(r, 300));
    const started = Date.now();
    const res = await login(ana.email, TEST_PASSWORD, '198.51.100.77');
    const elapsed = Date.now() - started;
    const results = await Promise.all(sends);
    await outboxOf(app.platform.mailer)!.idle();
    // Esperado: login responde normalmente (< 3 s) e as entregas dão 201.
    // Obtido (12 entregas, pool de 4 nos testes): login levou 90 s e as 12 entregas deram 500 — o pool fica
    // preso até o PostgreSQL derrubar as transações paradas (idle_in_transaction 30 s), em ondas. Controle: com o
    // OutboxMailer num pool próprio, o mesmo teste passa.
    expect({ login: res.statusCode, slow: elapsed > 3000, statuses: [...new Set(results.map((r) => r.status))] }).toEqual({
      login: 200,
      slow: false,
      statuses: [201],
    });
  }, 120_000);
});

describe('fora do escopo de login (repassar a authz): validação das rotas do registro de e-mails', () => {
  it('L6 [Baixa] (já corrigido na cópia de trabalho) — no commit os schemas de /email-log vinham de "zod" (undefined): query e :id sem validação', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana.schema@teste.com');
    const page = await ana.get('/workspaces/current/email-log?page=abc&pageSize=999999');
    const resend = await ana.post('/workspaces/current/email-log/nao-e-uuid/resend');
    // Esperado: 400. No commit 90b1ce9: { page: 200, resend: 500 } (sem validação; pageSize sem teto).
    expect({ page: page.status, resend: resend.status }).toEqual({ page: 400, resend: 400 });
  });
});

// ---------------------------------------------------------------------------------------------------
// auditoria 08/12/2026 — login com convite (`inviteToken`), prévia do convite e e-mail em HTML
// ---------------------------------------------------------------------------------------------------

describe('auditoria 08/12/2026 — login com convite, prévia do convite e e-mail HTML', () => {
  const loginInvite = (email: string, password: string, inviteToken?: string, ip = '198.51.100.80') =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: inviteToken ? { email, password, inviteToken } : { email, password },
      headers: { 'x-forwarded-for': ip },
    });
  const preview = (token: string) => app.inject({ method: 'GET', url: `/api/invites/${token}` });
  const memberIds = async (c: Client) => ((await c.get('/workspaces/current/members')).body as { userId: string }[]).map((m) => m.userId);

  /** Conta criada pelo convite de `owner` (sem espaço próprio) e depois removida: fica sem nenhum espaço. */
  async function removedMember(owner: Client, email: string): Promise<{ id: string; token: string }> {
    const inv = await owner.post('/workspaces/current/invites', { email, role: 'editor', name: 'Removido' });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Removido', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: inviteTokenOf(inv) },
    });
    expect(reg.statusCode, reg.body).toBe(201);
    const id = reg.json().user.id as string;
    const token = reg.json().token as string;
    expect((await owner.del(`/workspaces/current/members/${id}`)).status).toBe(204);
    return { id, token };
  }

  it('convite inválido no login: senha errada, outro e-mail, expirado, revogado, já usado e inventado dão 401 idêntico e nada é consumido', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana.0812@teste.com');
    const email = 'removido.0812@teste.com';
    await removedMember(ana, email);
    const fresh = await ana.post('/workspaces/current/invites', { email, role: 'viewer' });
    const token = inviteTokenOf(fresh);

    // Referência: e-mail sem conta.
    const unknown = await loginInvite('ninguem.0812@teste.com', TEST_PASSWORD, token);
    expect(unknown.statusCode).toBe(401);
    const ref = unknown.json();
    expect(ref.message ?? ref.error).toMatch(LOGIN_FAILED_MESSAGE);

    // 1) Convite válido do próprio e-mail, mas senha errada: não aceita nem consome o convite.
    const wrongPass = await loginInvite(email, 'SenhaErrada123', token);
    expect([wrongPass.statusCode, wrongPass.json()]).toEqual([401, ref]);
    expect((await preview(token)).json().accepted).toBe(false);

    // 2) Convite de outro e-mail (mesmo escritório).
    const other = await ana.post('/workspaces/current/invites', { email: 'outra.0812@teste.com', role: 'viewer' });
    const r2 = await loginInvite(email, TEST_PASSWORD, inviteTokenOf(other));
    expect([r2.statusCode, r2.json()]).toEqual([401, ref]);
    expect((await preview(inviteTokenOf(other))).json().accepted).toBe(false);

    // 3) Expirado.
    const exp = await (async () => {
      // um 2º escritório para ter outro convite pendente ao mesmo e-mail
      const bia = await registerUser(app, 'Bia Dona', 'bia.0812@teste.com');
      const inv = await bia.post('/workspaces/current/invites', { email, role: 'viewer' });
      await admin().execute(sql`update workspace_invites set expires_at = now() - interval '1 minute' where id = ${inv.body.id}`);
      return { bia, token: inviteTokenOf(inv) };
    })();
    const r3 = await loginInvite(email, TEST_PASSWORD, exp.token);
    expect([r3.statusCode, r3.json()]).toEqual([401, ref]);

    // 4) Revogado.
    const carla = await registerUser(app, 'Carla Dona', 'carla.0812@teste.com');
    const rev = await carla.post('/workspaces/current/invites', { email, role: 'viewer' });
    expect((await carla.del(`/workspaces/current/invites/${rev.body.id}`)).status).toBe(204);
    const r4 = await loginInvite(email, TEST_PASSWORD, inviteTokenOf(rev));
    expect([r4.statusCode, r4.json()]).toEqual([401, ref]);

    // 5) Inventado (formato válido) e 6) o convite antigo, já usado no cadastro.
    const r5 = await loginInvite(email, TEST_PASSWORD, 'x'.repeat(43));
    expect([r5.statusCode, r5.json()]).toEqual([401, ref]);
    const used = (await admin().execute(sql`select count(*)::int as n from workspace_invites where email = ${email} and accepted_at is not null`)) as unknown as { rows?: { n: number }[] } | { n: number }[];
    expect((Array.isArray(used) ? used : used.rows!)[0]!.n).toBe(1);

    // Nenhuma tentativa acima criou vínculo.
    expect((await admin().execute(sql`select 1 from workspace_members m join users u on u.id = m.user_id where u.email = ${email}`)) as unknown).toSatisfy(
      (r: unknown) => (Array.isArray(r) ? r.length : (r as { rows: unknown[] }).rows.length) === 0,
    );
    expect(await memberIds(exp.bia)).toHaveLength(1);
  });

  it('convite de outro escritório para o próprio e-mail entra só nesse escritório, com o papel do convite; membro ativo não consome convite pelo login', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana2.0812@teste.com');
    const email = 'volta.0812@teste.com';
    const { id } = await removedMember(ana, email);
    const bia = await registerUser(app, 'Bia Dona', 'bia2.0812@teste.com');
    const inv = await bia.post('/workspaces/current/invites', { email, role: 'viewer' });
    const res = await loginInvite(email, TEST_PASSWORD, inviteTokenOf(inv));
    expect(res.statusCode, res.body).toBe(200);
    const back = clientFor(app, res.json().token, id, email);
    expect((await back.get('/auth/me')).body.workspace).toMatchObject({ role: 'viewer' });
    expect(await memberIds(ana)).not.toContain(id);
    expect(await memberIds(bia)).toContain(id);

    // Já é membro: o convite de outra pessoa (ou um próprio) no login é ignorado e continua pendente.
    const pend = await ana.post('/workspaces/current/invites', { email: 'terceira.0812@teste.com', role: 'viewer' });
    expect((await loginInvite(email, TEST_PASSWORD, inviteTokenOf(pend))).statusCode).toBe(200);
    expect((await preview(inviteTokenOf(pend))).json().accepted).toBe(false);
  });

  it('ACHADO N1 [Baixa] — com 2FA ligado, só a senha já aceita o convite e cria o vínculo antes da 2ª etapa (ASVS 5.0 6.4/6.8: efeito antes de concluir a autenticação)', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana3.0812@teste.com');
    const email = 'mfa.0812@teste.com';
    const inv0 = await ana.post('/workspaces/current/invites', { email, role: 'editor' });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Com 2FA', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: inviteTokenOf(inv0) },
    });
    const victim = clientFor(app, reg.json().token, reg.json().user.id, email);
    await enableMfa(victim);
    expect((await ana.del(`/workspaces/current/members/${victim.userId}`)).status).toBe(204);

    const inv = await ana.post('/workspaces/current/invites', { email, role: 'editor' });
    const token = inviteTokenOf(inv);
    // Quem tem só a senha (sem o celular) e o link:
    const res = await loginInvite(email, TEST_PASSWORD, token);
    expect(res.json()).toMatchObject({ mfaRequired: true });
    // A sessão não abre sem o código (correto)…
    const bad = await verifyMfa(res.json().mfaToken, '000000', '198.51.100.80');
    expect(bad.statusCode).not.toBe(200);
    // …mas o convite já foi gasto e o vínculo existe. Esperado: nada muda antes do código.
    // Obtido: { member: true, accepted: true }.
    expect({ member: (await memberIds(ana)).includes(victim.userId), accepted: (await preview(token)).json().accepted }).toEqual({
      member: false,
      accepted: false,
    });
  });

  it('corrida: dois logins simultâneos com o mesmo convite criam um só vínculo e nenhum dá 5xx', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana4.0812@teste.com');
    const email = 'corrida.0812@teste.com';
    const { id } = await removedMember(ana, email);
    const inv = await ana.post('/workspaces/current/invites', { email, role: 'viewer' });
    const token = inviteTokenOf(inv);
    // Obtido: [200, 429, 429] — a trava por conta do checkPassword (withAttemptLock) serializa; quem chega
    // depois da 1ª já é membro e o convite é ignorado.
    const results = await Promise.all([1, 2, 3].map((i) => loginInvite(email, TEST_PASSWORD, token, `198.51.100.${90 + i}`)));
    const statuses = results.map((r) => r.statusCode);
    console.log('[auditoria 08/12] corrida login+convite:', statuses, results.map((r) => r.json().message ?? '').join(' | '));
    expect(statuses.some((s) => s >= 500)).toBe(false);
    expect(statuses).toContain(200);
    expect((await memberIds(ana)).filter((u) => u === id)).toHaveLength(1);
    const audits = await app.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'member.joined'), eq(auditLogs.userId, id)));
    // 1 do cadastro + 1 da volta
    expect(audits).toHaveLength(2);
  });

  it('tempo: e-mail sem conta × removido com senha errada × removido com senha certa e convite inválido (mediana, sem diferença útil)', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana5.0812@teste.com');
    const email = 'tempo.0812@teste.com';
    await removedMember(ana, email);
    const fake = 'y'.repeat(43);
    const median = async (fn: () => Promise<unknown>) => {
      const t: number[] = [];
      for (let i = 0; i < 9; i++) {
        const s = performance.now();
        await fn();
        t.push(performance.now() - s);
      }
      return t.sort((a, b) => a - b)[4]!;
    };
    // Senha certa primeiro (as falhas acumuladas travariam a conta e mudariam o caminho).
    const rightPass = await median(() => loginInvite(email, TEST_PASSWORD, fake, '198.51.100.120'));
    const unknown = await median(() => loginInvite('naoexiste.0812@teste.com', TEST_PASSWORD, fake, '198.51.100.121'));
    const wrongPass = await median(() => loginInvite(email, 'SenhaErrada123', fake, '198.51.100.122'));
    console.log('[auditoria 08/12] mediana ms', { unknown, wrongPass, rightPass });
    // Margem larga: com outras suítes rodando juntas o ruído chega a ±30 ms e a ordem dos três muda a cada
    // execução (medido: 86/96/80, 94/125/124, 92/73/95 ms). Pelo código, a senha certa só soma 1–2 SELECTs
    // indexados (resolveWorkspaceFor + usableInvite) contra o INSERT de falha do caminho errado.
    const margin = Math.max(40, 0.4 * Math.min(unknown, wrongPass, rightPass));
    expect(Math.abs(unknown - wrongPass)).toBeLessThan(margin);
    expect(Math.abs(rightPass - wrongPass)).toBeLessThan(margin);
  });

  it('prévia de convite pendente: `hasAccount` não revela nada que o cadastro pelo mesmo link já não revele (409)', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana6.0812@teste.com');
    await registerUser(app, 'Existe', 'existe.0812@teste.com'); // conta de outro escritório
    const inv = await ana.post('/workspaces/current/invites', { email: 'existe.0812@teste.com', role: 'viewer' });
    const token = inviteTokenOf(inv);
    expect((await preview(token)).json().hasAccount).toBe(true);
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'X', email: 'existe.0812@teste.com', password: TEST_PASSWORD, acceptTerms: true, inviteToken: token },
    });
    expect(reg.statusCode).toBe(409);
  });

  it('ACHADO N2 [Baixa] — convite já usado (ou vencido) continua abrindo para sempre e devolve e-mail, nome, quem convidou e `hasAccount` (CWE-200; token deveria morrer no uso)', async () => {
    const ana = await registerUser(app, 'Ana Dona', 'ana7.0812@teste.com');
    const email = 'usado.0812@teste.com';
    const inv = await ana.post('/workspaces/current/invites', { email, role: 'viewer', name: 'Fulana de Tal' });
    const token = inviteTokenOf(inv);
    const alvo = await registerUser(app, 'Fulana', email);
    expect((await alvo.post(`/invites/${token}/accept`)).status).toBe(200);
    // Meses depois (link no histórico, encaminhado, print), o convite usado e vencido:
    await admin().execute(sql`update workspace_invites set expires_at = now() - interval '90 days' where id = ${inv.body.id}`);
    const res = await preview(token);
    const body = res.statusCode === 200 ? res.json() : {};
    // A tela "Você já faz parte" usa só `accepted` e `workspaceName`.
    // Esperado: nenhum dado pessoal. Obtido: email, name, invitedBy e hasAccount.
    expect(Object.keys(body).filter((k) => ['email', 'name', 'invitedBy', 'hasAccount'].includes(k))).toEqual([]);
  });

  it('e-mail do convite em HTML: nome do escritório, de quem convidou e do convidado escapados (texto, título, marca)', async () => {
    const payload = `"><img src=x onerror=alert(1)><script>alert('x')</script>&`;
    const ana = await registerUser(app, `Ana ${payload}`, 'ana8.0812@teste.com');
    const office = `E"><img src=x onerror=alert(1)><script>&'`;
    expect((await ana.put('/workspaces/current', { name: office })).status).toBe(200);
    const res = await ana.post('/workspaces/current/invites', { email: 'html.0812@teste.com', role: 'viewer', name: `Bia ${payload}` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const mail = outbox().find((m) => m.to === 'html.0812@teste.com')!;
    const html = mail.html!;
    expect(html).not.toMatch(/<img|<script|onerror=alert\(1\)>|javascript:/i);
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;');
    expect(html).toContain('<title>Convite para a equipe E&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;&amp;&#39;</title>');
    expect(html).toContain('e&quot;&gt;&lt;img<sup'); // marca (1ª palavra, minúscula) também escapada
    // O link do botão é só o appUrl + token (nada digitado entra no href).
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.every((h) => h === res.body.inviteUrl)).toBe(true);
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });
});
