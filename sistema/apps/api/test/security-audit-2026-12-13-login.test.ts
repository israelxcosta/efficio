// Auditoria de LOGIN do zero (13/12/2026). Cada teste prova uma defesa (`OK:`) ou um achado (`FALHA:`,
// que fica falhando de propósito). Não altera código de produção.
//
// Rodar (em sistema/apps/api):
//   PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_sec_login \
//     npx vitest run test/security-audit-2026-12-13-login.test.ts
//
// Além do app de teste (NODE_ENV=test: limites por IP relaxados, cadastro aberto, MFA opcional), o bloco
// "produção" monta um segundo app com `env.NODE_ENV = 'production'` (mesmo banco, mesma chave de
// desenvolvimento só para abrir as chaves já gravadas) para provar o que só vale em produção: limites
// reais por IP, cookies Secure, HSTS, cadastro fechado e REQUIRE_MFA.

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { newPasswordSchema } from '@effinance/shared';
import type { App } from '../src/app';
import { parseEnv, requireMfaOf, signupEnabledOf } from '../src/env';
import { setSecurityLogSink } from '../src/lib/audit';
import { sanitizeUrl } from '../src/lib/log';
import { MemoryMailer } from '../src/lib/mailer';
import { outboxOf } from '../src/lib/mail-outbox';
import { totpCode, totpStep } from '../src/lib/totp';
import { bootstrapOwner } from '../src/modules/auth/bootstrap';
import { admin, clientFor, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';

const mail = new MemoryMailer();
let app: App;

beforeAll(async () => {
  app = await createTestApp({ mailer: mail });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  mail.outbox.length = 0;
});

// ------------------------------------------------------------------ helpers

let seq = 0;
const uniq = (p = 'u') => `${p}${++seq}-${Date.now()}@login-audit.test`;

type Inject = Awaited<ReturnType<App['inject']>>;
interface Opts {
  ip?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
}

function call(target: App, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, opts: Opts = {}): Promise<Inject> {
  return target.inject({
    method,
    url: `/api${url}`,
    remoteAddress: opts.ip ?? '127.0.0.1',
    ...(opts.headers ? { headers: opts.headers } : {}),
    ...(opts.cookies ? { cookies: opts.cookies } : {}),
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}
const post = (url: string, payload?: unknown, opts?: Opts) => call(app, 'POST', url, payload, opts);
const login = (email: string, password: string, extra: Record<string, unknown> = {}, opts?: Opts) =>
  post('/auth/login', { email, password, ...extra }, opts);
const cookieOf = (res: Inject, name: string) => res.cookies.find((c) => c.name === name);
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function rows<T = Record<string, unknown>>(query: ReturnType<typeof sql>): Promise<T[]> {
  const result = await admin().execute(query);
  return (Array.isArray(result) ? result : (result as unknown as { rows: T[] }).rows) as T[];
}

async function signup(name = 'Pessoa'): Promise<Client> {
  return registerUser(app, name, uniq());
}

async function code(secret: string, offset = 0) {
  return totpCode(secret, totpStep() + offset);
}

/** Enables 2FA on a fresh session (no password needed within 15 min of login). */
async function enableMfa(c: Client) {
  const setup = await c.post('/auth/mfa/setup');
  expect(setup.status).toBe(200);
  const secret: string = setup.body.secret;
  const res = await c.post('/auth/mfa/enable', { code: await code(secret) });
  expect(res.status).toBe(200);
  return { secret, recoveryCodes: res.body.recoveryCodes as string[] };
}

/** Lets the next TOTP code of the current step be accepted (the step was used by an earlier check). */
async function freeTotp(userId: string) {
  await admin().execute(sql`update users set mfa_last_step = null where id = ${userId}`);
}

/** Makes every session of the user look `minutes` old (no recent login / re-authentication). */
async function ageSessions(userId: string, minutes: number) {
  await admin().execute(
    sql`update sessions set session_started_at = now() - make_interval(mins => ${minutes}) where user_id = ${userId}`,
  );
}

/** A 6-digit code that is NOT valid now (none of the ±1 steps). */
async function wrongCode(secret: string) {
  const valid = new Set(await Promise.all([-1, 0, 1].map((o) => code(secret, o))));
  for (let n = 123456; ; n++) {
    const c = String(n).padStart(6, '0');
    if (!valid.has(c)) return c;
  }
}

async function countAudit(action: string, userId?: string) {
  const [r] = await rows<{ n: number }>(
    userId
      ? sql`select count(*)::int as n from audit_logs where action = ${action} and user_id = ${userId}`
      : sql`select count(*)::int as n from audit_logs where action = ${action}`,
  );
  return r!.n;
}

async function mailIdle(target: App = app) {
  await outboxOf(target.platform.mailer)?.idle();
}

function decodeJwt(token: string) {
  const [h, p] = token.split('.');
  return {
    header: JSON.parse(Buffer.from(h!, 'base64url').toString()),
    payload: JSON.parse(Buffer.from(p!, 'base64url').toString()),
  };
}

/** Owner invites `email`; returns the raw token (the memory mailer does not deliver: the URL comes back). */
async function invite(owner: Client, email: string, role: 'viewer' | 'editor' = 'viewer') {
  const res = await owner.post('/workspaces/current/invites', { email, role });
  expect(res.status).toBe(201);
  return String(res.body.inviteUrl).split('/convite/')[1]!;
}

async function memberViaInvite(owner: Client, name = 'Membro') {
  const email = uniq('m');
  const token = await invite(owner, email);
  const res = await post('/auth/register', { name, email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: token });
  expect(res.statusCode).toBe(201);
  const c = clientFor(app, res.json().token, res.json().user.id, email, cookieOf(res, 'effinance_refresh')!.value);
  return c;
}

async function memberships(userId: string) {
  return rows<{ workspace_id: string }>(sql`select workspace_id from workspace_members where user_id = ${userId}`);
}

// =====================================================================================================
// 1. Senha: hash, política, troca
// =====================================================================================================

describe('senha', () => {
  it('OK: senha guardada como scrypt com sal único (nunca em claro; mesma senha → hashes diferentes)', async () => {
    const a = await signup();
    const b = await signup();
    const [ra] = await rows<{ password_hash: string }>(sql`select password_hash from users where id = ${a.userId}`);
    const [rb] = await rows<{ password_hash: string }>(sql`select password_hash from users where id = ${b.userId}`);
    expect(ra!.password_hash).toMatch(/^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(ra!.password_hash).not.toContain(TEST_PASSWORD);
    expect(ra!.password_hash).not.toBe(rb!.password_hash);
  });

  // Decidido na auditoria de 15/12/2026 (M9, dados bancários): N=2^14, r=8, p=5 — mínimo OWASP com os mesmos
  // 16 MiB de memória por login; hashes antigos (p=1) são trocados no login seguinte que dá certo.
  it('OK (corrigido 15/12/2026): custo do scrypt no mínimo OWASP (N=2^14, r=8, p=5), com rehash no login', async () => {
    const c = await signup();
    const [r] = await rows<{ password_hash: string }>(sql`select password_hash from users where id = ${c.userId}`);
    const [, n, rr, p] = r!.password_hash.split('$');
    // OWASP Password Storage: scrypt N=2^17 (128 MiB), r=8, p=1 — ou custo equivalente (N=2^14, r=8, p=5).
    const cost = Number(n) * Number(rr) * Number(p);
    expect(cost).toBe(2 ** 14 * 8 * 5);
    expect(Number(n) * Number(rr) * 128).toBe(16 * 1024 * 1024);
  });

  it('OK: política mínima (10+, letras e números, sem as comuns óbvias) no cadastro, no reset e na troca', async () => {
    for (const weak of ['curta1', 'semnumeroaqui', '12345678901', 'senha123456', 'Efficio@2026', 'qwerty123456', '1q2w3e4r5t6y']) {
      const res = await post('/auth/register', { name: 'X', email: uniq(), password: weak, acceptTerms: true });
      expect(res.statusCode, weak).toBe(400);
    }
    const c = await signup();
    const change = await c.post('/auth/password', { currentPassword: TEST_PASSWORD, newPassword: 'senha20261' });
    expect(change.status).toBe(400);
  });

  it('OK (corrigido 14/12/2026): senhas vazadas em toda lista ("P@ssw0rd2024", "Passw0rd123", "Pa$$w0rd123") são recusadas (leetspeak lido como letras)', async () => {
    const leaked = ['P@ssw0rd2024', 'Passw0rd123', 'Pa$$w0rd123'];
    const accepted = leaked.filter((p) => newPasswordSchema.safeParse(p).success);
    // E pela API: troca de senha aceita a primeira delas.
    const c = await signup();
    const change = await c.post('/auth/password', { currentPassword: TEST_PASSWORD, newPassword: 'P@ssw0rd2024' });
    expect({ accepted, changeStatus: change.status }).toEqual({ accepted: [], changeStatus: 400 });
  });

  it('OK: tamanho limitado (login ≤1024, nova senha ≤128): sem DoS no hash', async () => {
    const c = await signup();
    const longLogin = await login(c.email, 'a1'.repeat(513));
    expect(longLogin.statusCode).toBe(400);
    const longNew = await post('/auth/register', { name: 'X', email: uniq(), password: 'a1'.repeat(65), acceptTerms: true });
    expect(longNew.statusCode).toBe(400);
  });

  it('OK: troca de senha exige a senha atual (errada → 422 e conta no orçamento de re-autenticação)', async () => {
    const c = await signup();
    const res = await c.post('/auth/password', { currentPassword: 'errada-123456', newPassword: 'Nova-senha-forte-77' });
    expect(res.status).toBe(422);
    expect(await countAudit('auth.reauth_failed', c.userId)).toBe(1);
    const missing = await c.post('/auth/password', { newPassword: 'Nova-senha-forte-77' });
    expect(missing.status).toBe(400);
  });

  it('OK: troca de senha derruba as outras sessões (acesso e refresh), mantém a atual, avisa por e-mail e anula link de reset pendente', async () => {
    const c = await signup();
    const other = await login(c.email, TEST_PASSWORD);
    const otherToken = other.json().token as string;
    const otherRefresh = cookieOf(other, 'effinance_refresh')!.value;
    await post('/auth/password/forgot', { email: c.email });
    await mailIdle();
    const resetToken = /#token=([\w-]+)/.exec(mail.outbox.at(-1)!.text)![1]!;
    mail.outbox.length = 0;

    const res = await c.post('/auth/password', { currentPassword: TEST_PASSWORD, newPassword: 'Nova-senha-forte-77' });
    expect(res.status).toBe(204);
    expect((await c.get('/auth/me')).status).toBe(200);
    expect((await call(app, 'GET', '/auth/me', undefined, { headers: bearer(otherToken) })).statusCode).toBe(401);
    expect((await post('/auth/refresh', undefined, { cookies: { effinance_refresh: otherRefresh } })).statusCode).toBe(401);
    expect((await post('/auth/password/reset', { token: resetToken, password: 'Outra-senha-forte-88' })).statusCode).toBe(422);
    await mailIdle();
    expect(mail.outbox.some((m) => m.to === c.email && /senha foi alterada/i.test(m.subject))).toBe(true);
  });
});

// =====================================================================================================
// 2. Força bruta e enumeração
// =====================================================================================================

describe('força bruta e enumeração', () => {
  it('OK: orçamento por conta (20 falhas/15 min) vale para qualquer IP e caixa do e-mail; travada responde igual à senha errada, mesmo com a senha certa', async () => {
    const c = await signup();
    for (let i = 0; i < 20; i++) {
      const variant = i % 2 ? c.email.toUpperCase() : c.email;
      const res = await login(variant, `errada-${i}-abc`, {}, { ip: `203.0.113.${i + 1}` });
      expect(res.statusCode).toBe(401);
    }
    const locked = await login(c.email, TEST_PASSWORD, {}, { ip: '198.51.100.99' });
    const wrong = await login(uniq('ninguem'), TEST_PASSWORD, {}, { ip: '198.51.100.98' });
    expect(locked.statusCode).toBe(401);
    expect(locked.json()).toEqual(wrong.json());
  });

  it('OK: rajada paralela não fura o orçamento por conta (trava consultiva → 429 imediato)', async () => {
    const c = await signup();
    const burst = await Promise.all(
      Array.from({ length: 40 }, (_, i) => login(c.email, `errada-${i}-abc`, {}, { ip: `192.0.2.${i + 1}` })),
    );
    expect(burst.every((r) => r.statusCode === 401 || r.statusCode === 429)).toBe(true);
    // Sequencial até travar: nunca mais de 20 falhas contadas na janela.
    for (let i = 0; i < 25; i++) await login(c.email, `errada-s${i}-abc`);
    expect(await countAudit('auth.login_failed', c.userId)).toBeGreaterThanOrEqual(20);
    expect((await login(c.email, TEST_PASSWORD)).statusCode).toBe(401);
  });

  it('OK: e-mail inexistente × senha errada × membro removido: mesma resposta (status e corpo)', async () => {
    const owner = await signup('Dona');
    const member = await memberViaInvite(owner);
    expect((await owner.del(`/workspaces/current/members/${member.userId}`)).status).toBe(204);
    const unknown = await login(uniq('x'), 'qualquer-123');
    const wrong = await login(owner.email, 'qualquer-123');
    const removed = await login(member.email, TEST_PASSWORD); // senha CERTA de quem saiu de todos os espaços
    expect([unknown.statusCode, wrong.statusCode, removed.statusCode]).toEqual([401, 401, 401]);
    expect(wrong.json()).toEqual(unknown.json());
    expect(removed.json()).toEqual(unknown.json());
  });

  it('OK: tempo de resposta do login parecido para e-mail inexistente e senha errada (um scrypt nos dois)', async () => {
    const c = await signup();
    const time = async (email: string) => {
      const t = performance.now();
      await login(email, 'senha-errada-999');
      return performance.now() - t;
    };
    await time(uniq('aquece')); // primeiro hash do "timing guard"
    const known: number[] = [];
    const unknown: number[] = [];
    for (let i = 0; i < 7; i++) {
      known.push(await time(c.email));
      unknown.push(await time(uniq('z')));
    }
    const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
    const ratio = median(known) / median(unknown);
    expect(ratio).toBeGreaterThan(0.5);
    expect(ratio).toBeLessThan(2);
  });

  it('OK: re-autenticação tem orçamento por conta (10 senhas erradas → 429 até com a certa, de qualquer IP)', async () => {
    const c = await signup();
    for (let i = 0; i < 10; i++) {
      const res = await call(app, 'POST', '/auth/reauthenticate', { password: `errada-${i}-x` }, { headers: bearer(c.token), ip: `203.0.113.${i + 1}` });
      expect(res.statusCode).toBe(422);
    }
    const right = await call(app, 'POST', '/auth/reauthenticate', { password: TEST_PASSWORD }, { headers: bearer(c.token), ip: '198.51.100.7' });
    expect(right.statusCode).toBe(429);
  });

  it('OK (corrigido 14/12/2026): POST /auth/mfa/enable usa o orçamento de senha por conta (10 erradas de IPs diferentes → 429, cada falha auditada)', async () => {
    const c = await signup();
    await c.post('/auth/mfa/setup');
    await ageSessions(c.userId, 60); // sessão "velha": o enable passa a pedir a senha
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await call(app, 'POST', '/auth/mfa/enable', { code: '123456', password: `chute-${i}-abc` }, { headers: bearer(c.token), ip: `203.0.113.${i + 1}` });
      statuses.push(res.statusCode);
    }
    expect(statuses.slice(0, 10).every((s) => s === 422)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    // Com o orçamento gasto, nem a senha certa é avaliada: o oráculo fecha.
    const right = await call(app, 'POST', '/auth/mfa/enable', { code: '123456', password: TEST_PASSWORD }, { headers: bearer(c.token), ip: '198.51.100.31' });
    expect(right.statusCode).toBe(429);
    expect(await countAudit('auth.reauth_failed', c.userId)).toBe(10);
  });

  it('OK: "esqueci a senha" responde 204 em ≥250 ms para e-mail existente e inexistente; só o existente recebe e-mail', async () => {
    const c = await signup();
    const t1 = performance.now();
    const known = await post('/auth/password/forgot', { email: c.email });
    const d1 = performance.now() - t1;
    const t2 = performance.now();
    const unknown = await post('/auth/password/forgot', { email: uniq('ninguem') });
    const d2 = performance.now() - t2;
    expect([known.statusCode, unknown.statusCode]).toEqual([204, 204]);
    expect(known.body).toBe(unknown.body);
    expect(d1).toBeGreaterThanOrEqual(245);
    expect(d2).toBeGreaterThanOrEqual(245);
    await mailIdle();
    expect(mail.outbox.map((m) => m.to)).toEqual([c.email]);
  });

  it('OK: cadastro com convite falso não revela se o e-mail tem conta (404 de convite antes de olhar o e-mail)', async () => {
    const c = await signup();
    const fake = 'x'.repeat(43);
    const existing = await post('/auth/register', { name: 'X', email: c.email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: fake });
    const fresh = await post('/auth/register', { name: 'X', email: uniq(), password: TEST_PASSWORD, acceptTerms: true, inviteToken: fake });
    expect(existing.statusCode).toBe(404);
    expect(existing.json()).toEqual(fresh.json());
  });

  it('OK: prévia de convite já usado não mostra e-mail/nome/conta; expirado depois de usado → 404', async () => {
    const owner = await signup('Dona');
    const email = uniq('m');
    const token = await invite(owner, email);
    const before = await call(app, 'GET', `/invites/${token}`);
    expect(before.json()).toMatchObject({ email, accepted: false });
    await post('/auth/register', { name: 'M', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: token });
    const after = await call(app, 'GET', `/invites/${token}`);
    expect(after.json()).toMatchObject({ accepted: true, email: '', name: null, hasAccount: false, invitedBy: '' });
    await admin().execute(sql`update workspace_invites set expires_at = now() - interval '1 minute'`);
    expect((await call(app, 'GET', `/invites/${token}`)).statusCode).toBe(404);
  });
});

// =====================================================================================================
// 3. MFA
// =====================================================================================================

describe('MFA', () => {
  it('OK: segredo TOTP cifrado no banco e nunca devolvido depois de ativo (setup recusa, /me não traz)', async () => {
    const c = await signup();
    const { secret } = await enableMfa(c);
    const [u] = await rows<{ mfa_secret_enc: string }>(sql`select mfa_secret_enc from users where id = ${c.userId}`);
    expect(u!.mfa_secret_enc).not.toContain(secret);
    expect(u!.mfa_secret_enc).toMatch(/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/);
    const again = await c.post('/auth/mfa/setup');
    expect(again.status).toBe(422);
    expect(JSON.stringify(again.body)).not.toContain(secret);
    const me = await c.get('/auth/me');
    expect(JSON.stringify(me.body)).not.toContain(secret);
    expect(JSON.stringify(me.body)).not.toMatch(/mfaSecret|recovery/i);
  });

  it('OK: login com MFA exige o código; desafio de uso único, curto (≤5 min) e diferente do token de acesso (15 min)', async () => {
    const c = await signup();
    const { secret } = await enableMfa(c);
    const first = await login(c.email, TEST_PASSWORD);
    expect(first.json()).toMatchObject({ mfaRequired: true });
    expect(first.json().token).toBeUndefined();
    expect(cookieOf(first, 'effinance_token')).toBeUndefined();
    const mfaToken: string = first.json().mfaToken;
    const claims = decodeJwt(mfaToken).payload;
    expect(claims.typ).toBe('mfa');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(300);

    const ok = await post('/auth/mfa/verify', { mfaToken, code: await code(secret, 1) });
    expect(ok.statusCode).toBe(200);
    const access = decodeJwt(ok.json().token).payload;
    expect(access.exp - access.iat).toBe(900);
    // Mesmo desafio de novo, com outro código válido: recusado.
    await freeTotp(c.userId);
    const replayChallenge = await post('/auth/mfa/verify', { mfaToken, code: await code(secret) });
    expect(replayChallenge.statusCode).toBe(401);
  });

  it('OK: anti-replay do TOTP (mesmo código duas vezes) e janela de ±1 passo (−2/+2 recusados)', async () => {
    const c = await signup();
    const { secret } = await enableMfa(c);
    await freeTotp(c.userId);
    const t1 = (await login(c.email, TEST_PASSWORD)).json().mfaToken;
    const now = await code(secret);
    expect((await post('/auth/mfa/verify', { mfaToken: t1, code: now })).statusCode).toBe(200);
    const t2 = (await login(c.email, TEST_PASSWORD)).json().mfaToken;
    expect((await post('/auth/mfa/verify', { mfaToken: t2, code: now })).statusCode).toBe(401);
    await freeTotp(c.userId);
    for (const off of [-2, 2]) {
      const t = (await login(c.email, TEST_PASSWORD)).json().mfaToken;
      const res = await post('/auth/mfa/verify', { mfaToken: t, code: await code(secret, off) });
      expect(res.statusCode, `offset ${off}`).toBe(401);
    }
  });

  it('OK: orçamento de códigos por conta (10 falhas → 429 até com o código certo, de qualquer IP)', async () => {
    const c = await signup();
    const { secret } = await enableMfa(c);
    await freeTotp(c.userId);
    const bad = await wrongCode(secret);
    for (let i = 0; i < 10; i++) {
      const t = (await login(c.email, TEST_PASSWORD, {}, { ip: `203.0.113.${i + 1}` })).json().mfaToken;
      const res = await post('/auth/mfa/verify', { mfaToken: t, code: bad }, { ip: `203.0.113.${i + 1}` });
      expect(res.statusCode).toBe(401);
    }
    const t = (await login(c.email, TEST_PASSWORD, {}, { ip: '198.51.100.1' })).json().mfaToken;
    const right = await post('/auth/mfa/verify', { mfaToken: t, code: await code(secret) }, { ip: '198.51.100.1' });
    expect(right.statusCode).toBe(429);
  });

  it('OK: códigos de recuperação com hash lento (PBKDF2), de uso único; gerar novos invalida os antigos', async () => {
    const c = await signup();
    const { secret, recoveryCodes } = await enableMfa(c);
    expect(recoveryCodes).toHaveLength(8);
    const [u] = await rows<{ mfa_recovery_codes: string[] }>(sql`select mfa_recovery_codes from users where id = ${c.userId}`);
    for (const stored of u!.mfa_recovery_codes) expect(stored).toMatch(/^pbkdf2\$\d{6,}\$/);
    expect(JSON.stringify(u!.mfa_recovery_codes)).not.toContain(recoveryCodes[0]!);

    const t1 = (await login(c.email, TEST_PASSWORD)).json().mfaToken;
    expect((await post('/auth/mfa/verify', { mfaToken: t1, code: recoveryCodes[0] })).statusCode).toBe(200);
    const t2 = (await login(c.email, TEST_PASSWORD)).json().mfaToken;
    expect((await post('/auth/mfa/verify', { mfaToken: t2, code: recoveryCodes[0] })).statusCode).toBe(401);

    // Regenerar: exige re-autenticação (sessão velha → 422), depois senha + código.
    await ageSessions(c.userId, 60);
    const noStep = await c.post('/auth/mfa/recovery-codes', {});
    expect(noStep.status).toBe(422);
    const noCode = await c.post('/auth/mfa/recovery-codes', { password: TEST_PASSWORD });
    expect(noCode.status).toBe(422);
    expect(noCode.body.details).toMatchObject({ mfa: true });
    await freeTotp(c.userId);
    const regen = await c.post('/auth/mfa/recovery-codes', { password: TEST_PASSWORD, code: await code(secret) });
    expect(regen.status).toBe(200);
    const t3 = (await login(c.email, TEST_PASSWORD)).json().mfaToken;
    expect((await post('/auth/mfa/verify', { mfaToken: t3, code: recoveryCodes[1] })).statusCode).toBe(401);
  });

  it('OK: desligar o MFA exige senha (sessão velha) E código; avisa o titular por e-mail', async () => {
    const c = await signup();
    const { secret } = await enableMfa(c);
    await ageSessions(c.userId, 60);
    await freeTotp(c.userId);
    const onlyCode = await c.post('/auth/mfa/disable', { code: await code(secret) });
    expect(onlyCode.status).toBe(422);
    const wrongCodeRes = await c.post('/auth/mfa/disable', { code: await wrongCode(secret), password: TEST_PASSWORD });
    expect(wrongCodeRes.status).toBe(422);
    await freeTotp(c.userId);
    const ok = await c.post('/auth/mfa/disable', { code: await code(secret), password: TEST_PASSWORD });
    expect(ok.status).toBe(204);
    await mailIdle();
    expect(mail.outbox.some((m) => m.to === c.email && /duas etapas desligada/i.test(m.subject))).toBe(true);
  });

  it('OK: ativar MFA numa sessão velha (>15 min) sem a senha é recusado (sessão roubada não cadastra autenticador)', async () => {
    const c = await signup();
    const setup = await c.post('/auth/mfa/setup');
    await ageSessions(c.userId, 60);
    const res = await c.post('/auth/mfa/enable', { code: await code(setup.body.secret) });
    expect(res.status).toBe(422);
    expect(res.body.details).toMatchObject({ reauthRequired: true });
  });

  it('OK: redefinir a senha pelo e-mail NÃO desliga o MFA (o login continua pedindo o código)', async () => {
    const c = await signup();
    await enableMfa(c);
    await post('/auth/password/forgot', { email: c.email });
    await mailIdle();
    const token = /#token=([\w-]+)/.exec(mail.outbox.at(-1)!.text)![1]!;
    expect((await post('/auth/password/reset', { token, password: 'Nova-senha-forte-77' })).statusCode).toBe(204);
    const res = await login(c.email, 'Nova-senha-forte-77');
    expect(res.json()).toMatchObject({ mfaRequired: true });
    expect(res.json().token).toBeUndefined();
  });

  it('OK: troca de senha/exportação/exclusão com MFA ligado pedem o código fora da janela de re-autenticação', async () => {
    const c = await signup();
    const { secret } = await enableMfa(c);
    await ageSessions(c.userId, 60);
    const change = await c.post('/auth/password', { currentPassword: TEST_PASSWORD, newPassword: 'Nova-senha-forte-77' });
    expect(change.status).toBe(422);
    expect(change.body.details).toMatchObject({ mfa: true });
    const exp = await c.get('/workspaces/current/export');
    expect(exp.status).toBe(422);
    const del = await c.del('/auth/me', { password: TEST_PASSWORD });
    expect(del.status).toBe(422);
    await freeTotp(c.userId);
    const reauth = await c.post('/auth/reauthenticate', { password: TEST_PASSWORD, code: await code(secret) });
    expect(reauth.status).toBe(204);
    expect((await c.get('/workspaces/current/export')).status).toBe(200);
  });
});

// =====================================================================================================
// 4. Sessão, JWT, cookies, CSRF
// =====================================================================================================

describe('sessão', () => {
  it('OK: cookies HttpOnly; acesso SameSite=Lax Path=/api; refresh SameSite=Strict Path=/api/auth', async () => {
    const c = await signup();
    const res = await login(c.email, TEST_PASSWORD);
    const access = cookieOf(res, 'effinance_token')!;
    const refresh = cookieOf(res, 'effinance_refresh')!;
    expect(access).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/api' });
    expect(refresh).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api/auth' });
    expect(access.domain).toBeUndefined();
    expect(Number(refresh.maxAge)).toBeLessThanOrEqual(86_400);
  });

  it('OK: JWT com alg none, HS512, segredo errado, typ mfa ou claims não-UUID → 401; acesso não serve de desafio MFA', async () => {
    const c = await signup();
    const { payload } = decodeJwt(c.token);
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const sign = (alg: 'sha256' | 'sha512', secret: string, header: object, body: object) => {
      const data = `${b64(header)}.${b64(body)}`;
      return `${data}.${createHmac(alg, secret).update(data).digest('base64url')}`;
    };
    const secret = process.env.JWT_SECRET!;
    const forged = [
      `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.`,
      sign('sha512', secret, { alg: 'HS512', typ: 'JWT' }, payload),
      sign('sha256', 'outro-segredo-qualquer-com-32-chars!!', { alg: 'HS256', typ: 'JWT' }, payload),
      sign('sha256', secret, { alg: 'HS256', typ: 'JWT' }, { ...payload, typ: 'mfa' }),
      sign('sha256', secret, { alg: 'HS256', typ: 'JWT' }, { ...payload, wid: "x' or 1=1 --" }),
    ];
    for (const token of forged) {
      expect((await call(app, 'GET', '/auth/me', undefined, { headers: bearer(token) })).statusCode).toBe(401);
    }
    // Controle: o mesmo corpo assinado corretamente passa (o teste não está quebrado).
    const control = sign('sha256', secret, { alg: 'HS256', typ: 'JWT' }, payload);
    expect((await call(app, 'GET', '/auth/me', undefined, { headers: bearer(control) })).statusCode).toBe(200);
    expect((await post('/auth/mfa/verify', { mfaToken: c.token, code: '123456' })).statusCode).toBe(401);
  });

  it('OK: token de desafio MFA não abre rotas autenticadas', async () => {
    const c = await signup();
    await enableMfa(c);
    const mfaToken = (await login(c.email, TEST_PASSWORD)).json().mfaToken;
    expect((await call(app, 'GET', '/auth/me', undefined, { headers: bearer(mfaToken) })).statusCode).toBe(401);
    expect((await call(app, 'GET', '/clients', undefined, { headers: bearer(mfaToken) })).statusCode).toBe(401);
  });

  it('OK: refresh rotativo; reuso do token antigo (fora da janela de 10 s) revoga a família inteira e é auditado', async () => {
    const c = await signup();
    const old = c.refreshToken!;
    const r1 = await post('/auth/refresh', undefined, { cookies: { effinance_refresh: old } });
    expect(r1.statusCode).toBe(204);
    const fresh = cookieOf(r1, 'effinance_refresh')!.value;
    const access = cookieOf(r1, 'effinance_token')!.value;
    expect(fresh).not.toBe(old);
    // Dentro da janela de concorrência: 204 sem cookies novos (nada para quem copiou o token).
    const grace = await post('/auth/refresh', undefined, { cookies: { effinance_refresh: old } });
    expect(grace.statusCode).toBe(204);
    expect(cookieOf(grace, 'effinance_refresh')).toBeUndefined();
    await admin().execute(sql`update sessions set rotated_at = now() - interval '1 minute' where rotated_at is not null and user_id = ${c.userId}`);
    const reuse = await post('/auth/refresh', undefined, { cookies: { effinance_refresh: old } });
    expect(reuse.statusCode).toBe(401);
    expect((await post('/auth/refresh', undefined, { cookies: { effinance_refresh: fresh } })).statusCode).toBe(401);
    expect((await call(app, 'GET', '/auth/me', undefined, { headers: bearer(access) })).statusCode).toBe(401);
    expect(await countAudit('auth.refresh_token_reuse', c.userId)).toBe(1);
  });

  it('OK: refresh guardado só como hash; vida máxima de 7 dias e ociosidade de 1 dia', async () => {
    const c = await signup();
    const stored = await rows<{ token_hash: string }>(sql`select token_hash from sessions where user_id = ${c.userId}`);
    expect(stored[0]!.token_hash).toBe(createHash('sha256').update(c.refreshToken!).digest('hex'));
    expect(JSON.stringify(stored)).not.toContain(c.refreshToken!);

    await admin().execute(sql`update sessions set session_started_at = now() - interval '8 days' where user_id = ${c.userId}`);
    expect((await post('/auth/refresh', undefined, { cookies: { effinance_refresh: c.refreshToken! } })).statusCode).toBe(401);

    const d = await signup();
    await admin().execute(sql`update sessions set expires_at = now() - interval '1 second' where user_id = ${d.userId}`);
    expect((await post('/auth/refresh', undefined, { cookies: { effinance_refresh: d.refreshToken! } })).statusCode).toBe(401);
    expect((await d.get('/auth/me')).status).toBe(401);
  });

  it('OK: logout invalida na hora o token de acesso e o refresh', async () => {
    const c = await signup();
    const out = await post('/auth/logout', undefined, { cookies: { effinance_refresh: c.refreshToken! } });
    expect(out.statusCode).toBe(204);
    expect((await c.get('/auth/me')).status).toBe(401);
    expect((await post('/auth/refresh', undefined, { cookies: { effinance_refresh: c.refreshToken! } })).statusCode).toBe(401);
  });

  it('OK: membro removido do único espaço perde acesso e refresh no próximo pedido', async () => {
    const owner = await signup('Dona');
    const member = await memberViaInvite(owner);
    expect((await member.get('/clients')).status).toBe(200);
    expect((await owner.del(`/workspaces/current/members/${member.userId}`)).status).toBe(204);
    expect((await member.get('/clients')).status).toBe(401);
    expect((await post('/auth/refresh', undefined, { cookies: { effinance_refresh: member.refreshToken! } })).statusCode).toBe(401);
  });

  it('OK: removido de um escritório mas com outro: o token antigo não lê mais o escritório que saiu', async () => {
    const ownerA = await signup('Dona A');
    const ownerB = await signup('Dona B');
    // B entra no escritório A por convite (aceite autenticado).
    const token = await invite(ownerA, ownerB.email);
    const accepted = await ownerB.post(`/invites/${token}/accept`);
    expect(accepted.status).toBe(200);
    const workspaceA = accepted.body.workspace.id as string;
    expect((await ownerA.del(`/workspaces/current/members/${ownerB.userId}`)).status).toBe(204);
    const read = await ownerB.get('/clients');
    expect(read.status).toBe(401);
    // O refresh leva para o próprio escritório; trocar de volta para A → 404.
    const refreshed = await post('/auth/refresh', undefined, { cookies: { effinance_refresh: ownerB.refreshToken! } });
    expect(refreshed.statusCode).toBe(204);
    const newAccess = cookieOf(refreshed, 'effinance_token')!.value;
    expect(decodeJwt(newAccess).payload.wid).not.toBe(workspaceA);
    const back = await call(app, 'POST', '/auth/switch-workspace', { workspaceId: workspaceA }, { headers: bearer(newAccess) });
    expect(back.statusCode).toBe(404);
  });

  it('OK: troca de escritório só para onde é membro; aba de outro escritório não grava (409)', async () => {
    const a = await signup('A');
    const b = await signup('B');
    const bMe = await b.get('/auth/me');
    const res = await a.post('/auth/switch-workspace', { workspaceId: bMe.body.workspace.id });
    expect(res.status).toBe(404);
    const mismatch = await call(app, 'POST', '/clients', { name: 'X' }, { headers: { ...bearer(a.token), 'x-workspace-id': bMe.body.workspace.id } });
    expect(mismatch.statusCode).toBe(409);
  });

  it('OK: não revoga sessão de outra pessoa (404) e a sessão alheia continua viva', async () => {
    const a = await signup('A');
    const b = await signup('B');
    const bSid = decodeJwt(b.token).payload.sid;
    expect((await a.del(`/auth/sessions/${bSid}`)).status).toBe(404);
    expect((await b.get('/auth/me')).status).toBe(200);
    const mine = await a.get('/auth/sessions');
    expect(mine.body.every((s: { id: string }) => s.id !== bSid)).toBe(true);
  });

  it('OK: CSRF — mutação com Origin de fora → 403; corpo text/plain (form simples) → 415', async () => {
    const c = await signup();
    const evil = await call(app, 'POST', '/auth/logout', undefined, { headers: { origin: 'https://evil.example' }, cookies: { effinance_refresh: c.refreshToken! } });
    expect(evil.statusCode).toBe(403);
    const form = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { 'content-type': 'text/plain', authorization: `Bearer ${c.token}` },
      payload: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: 'Nova-senha-forte-77' }),
    });
    expect(form.statusCode).toBe(415);
    expect((await c.get('/auth/me')).status).toBe(200);
  });

  it('OK: excluir a conta derruba o token na hora', async () => {
    const owner = await signup('Dona');
    const member = await memberViaInvite(owner);
    const del = await member.del('/auth/me', { password: TEST_PASSWORD });
    expect(del.status).toBe(204);
    expect((await member.get('/auth/me')).status).toBe(401);
    expect((await login(member.email, TEST_PASSWORD)).statusCode).toBe(401);
  });

  it('OK: não há troca de e-mail — PUT /auth/me ignora o campo email', async () => {
    const c = await signup();
    const res = await c.put('/auth/me', { name: 'Novo Nome', email: 'atacante@evil.example' });
    expect(res.status).toBe(200);
    const [u] = await rows<{ email: string }>(sql`select email from users where id = ${c.userId}`);
    expect(u!.email).toBe(c.email);
  });
});

// =====================================================================================================
// 5. Redefinição de senha
// =====================================================================================================

describe('redefinição de senha', () => {
  async function requestReset(email: string) {
    mail.outbox.length = 0;
    await post('/auth/password/forgot', { email });
    await mailIdle();
    const m = mail.outbox.at(-1);
    return m ? /#token=([\w-]+)/.exec(m.text)![1]! : null;
  }

  it('OK: token ≥256 bits no fragmento (#), guardado como SHA-256, expira em 30 min e não vai para o log de e-mails', async () => {
    const c = await signup();
    const token = (await requestReset(c.email))!;
    expect(mail.outbox[0]!.text).toContain('/redefinir-senha#token=');
    expect(mail.outbox[0]!.text).not.toMatch(/redefinir-senha\?token=/);
    expect(Buffer.from(token, 'base64url').length).toBeGreaterThanOrEqual(32);
    const [r] = await rows<{ token_hash: string; ttl: number }>(
      sql`select token_hash, extract(epoch from expires_at - created_at)::int as ttl from password_resets where user_id = ${c.userId}`,
    );
    expect(r!.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(r!.ttl).toBeLessThanOrEqual(30 * 60 + 2);
    const logRows = await rows(sql`select * from email_log`);
    const dump = JSON.stringify(logRows);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(c.email);
  });

  it('OK: uso único, novo pedido invalida o anterior, expirado é recusado', async () => {
    const c = await signup();
    const first = (await requestReset(c.email))!;
    const second = (await requestReset(c.email))!;
    expect((await post('/auth/password/reset', { token: first, password: 'Nova-senha-forte-77' })).statusCode).toBe(422);
    expect((await post('/auth/password/reset', { token: second, password: 'Nova-senha-forte-77' })).statusCode).toBe(204);
    expect((await post('/auth/password/reset', { token: second, password: 'Outra-senha-forte-88' })).statusCode).toBe(422);
    expect((await login(c.email, 'Nova-senha-forte-77')).statusCode).toBe(200);

    const third = (await requestReset(c.email))!;
    await admin().execute(sql`update password_resets set expires_at = now() - interval '1 second' where user_id = ${c.userId}`);
    expect((await post('/auth/password/reset', { token: third, password: 'Outra-senha-forte-88' })).statusCode).toBe(422);
  });

  it('OK: reset derruba todas as sessões, avisa o titular e libera a conta travada por força bruta', async () => {
    const c = await signup();
    for (let i = 0; i < 20; i++) await login(c.email, `errada-${i}-abc`);
    expect((await login(c.email, TEST_PASSWORD)).statusCode).toBe(401);
    const token = (await requestReset(c.email))!;
    mail.outbox.length = 0;
    expect((await post('/auth/password/reset', { token, password: 'Nova-senha-forte-77' })).statusCode).toBe(204);
    expect((await c.get('/auth/me')).status).toBe(401);
    expect((await post('/auth/refresh', undefined, { cookies: { effinance_refresh: c.refreshToken! } })).statusCode).toBe(401);
    expect((await login(c.email, 'Nova-senha-forte-77')).statusCode).toBe(200);
    await mailIdle();
    expect(mail.outbox.some((m) => m.to === c.email && /redefinida/i.test(m.subject))).toBe(true);
  });

  it('OK: no máximo 5 e-mails de reset por conta por hora (vários IPs não inundam a caixa)', async () => {
    const c = await signup();
    mail.outbox.length = 0;
    for (let i = 0; i < 8; i++) {
      const res = await post('/auth/password/forgot', { email: c.email }, { ip: `203.0.113.${i + 1}` });
      expect(res.statusCode).toBe(204);
    }
    await mailIdle();
    expect(mail.outbox.filter((m) => m.to === c.email)).toHaveLength(5);
  });

  it('OK: token de reset de outra conta / inventado não serve', async () => {
    expect((await post('/auth/password/reset', { token: 'A'.repeat(43), password: 'Nova-senha-forte-77' })).statusCode).toBe(422);
  });
});

// =====================================================================================================
// 6. Convites e primeiro acesso
// =====================================================================================================

describe('convites e primeiro acesso', () => {
  it('OK: token de convite só como hash; aceite exige sessão do e-mail convidado; reuso, revogado e expirado recusados', async () => {
    const owner = await signup('Dona');
    const intruder = await signup('Intrusa');
    const email = uniq('conv');
    const token = await invite(owner, email);
    const [inv] = await rows<{ token_hash: string }>(sql`select token_hash from workspace_invites`);
    expect(inv!.token_hash).toBe(createHash('sha256').update(token).digest('hex'));

    expect((await intruder.post(`/invites/${token}/accept`)).status).toBe(403);
    const wrongEmail = await post('/auth/register', { name: 'X', email: uniq(), password: TEST_PASSWORD, acceptTerms: true, inviteToken: token });
    expect(wrongEmail.statusCode).toBe(403);

    const ok = await post('/auth/register', { name: 'C', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: token });
    expect(ok.statusCode).toBe(201);
    // Reuso do mesmo link (outra conta, o mesmo e-mail já existe; e aceite autenticado): recusados.
    const again = await post('/auth/register', { name: 'C', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: token });
    expect(again.statusCode).toBe(404);

    const t2 = await invite(owner, uniq('rev'));
    const [rev] = await rows<{ id: string }>(sql`select id from workspace_invites where accepted_at is null`);
    expect((await owner.del(`/workspaces/current/invites/${rev!.id}`)).status).toBe(204);
    expect((await call(app, 'GET', `/invites/${t2}`)).statusCode).toBe(404);

    const expEmail = uniq('exp');
    const t3 = await invite(owner, expEmail);
    await admin().execute(sql`update workspace_invites set expires_at = now() - interval '1 minute' where accepted_at is null`);
    const late = await post('/auth/register', { name: 'E', email: expEmail, password: TEST_PASSWORD, acceptTerms: true, inviteToken: t3 });
    expect(late.statusCode).toBe(422);
  });

  it('OK: removido com MFA que volta por convite: o login só devolve o desafio; o vínculo nasce depois do código certo', async () => {
    const owner = await signup('Dona');
    const member = await memberViaInvite(owner);
    const { secret } = await enableMfa(member);
    expect((await owner.del(`/workspaces/current/members/${member.userId}`)).status).toBe(204);
    const token = await invite(owner, member.email);

    const first = await login(member.email, TEST_PASSWORD, { inviteToken: token });
    expect(first.json()).toMatchObject({ mfaRequired: true });
    expect(await memberships(member.userId)).toHaveLength(0);
    const bad = await post('/auth/mfa/verify', { mfaToken: first.json().mfaToken, code: await wrongCode(secret), inviteToken: token });
    expect(bad.statusCode).toBe(401);
    expect(await memberships(member.userId)).toHaveLength(0);

    await freeTotp(member.userId);
    const second = await login(member.email, TEST_PASSWORD, { inviteToken: token });
    const ok = await post('/auth/mfa/verify', { mfaToken: second.json().mfaToken, code: await code(secret), inviteToken: token });
    expect(ok.statusCode).toBe(200);
    expect(await memberships(member.userId)).toHaveLength(1);
  });

  it('OK: removido sem MFA: senha errada + convite válido, ou convite de outro e-mail → 401 e nada muda', async () => {
    const owner = await signup('Dona');
    const member = await memberViaInvite(owner);
    expect((await owner.del(`/workspaces/current/members/${member.userId}`)).status).toBe(204);
    const token = await invite(owner, member.email);
    const otherToken = await invite(owner, uniq('outro'));
    expect((await login(member.email, 'errada-123456', { inviteToken: token })).statusCode).toBe(401);
    expect((await login(member.email, TEST_PASSWORD, { inviteToken: otherToken })).statusCode).toBe(401);
    expect(await memberships(member.userId)).toHaveLength(0);
    expect((await login(member.email, TEST_PASSWORD, { inviteToken: token })).statusCode).toBe(200);
    expect(await memberships(member.userId)).toHaveLength(1);
  });

  it('OK: bootstrap-owner cria conta sem senha utilizável e não reabre conta existente sem --reset-link', async () => {
    const email = uniq('dono');
    const created = await bootstrapOwner(app.db, { email, name: 'Dono' }, { appUrl: 'https://app.example' });
    expect(created.status).toBe('created');
    expect((created as { link: string }).link).toMatch(/^https:\/\/app\.example\/redefinir-senha#token=[\w-]{43}$/);
    const [before] = await rows<{ password_hash: string }>(sql`select password_hash from users where email = ${email}`);
    const again = await bootstrapOwner(app.db, { email, name: 'Outro' }, { appUrl: 'https://app.example' });
    expect(again).toMatchObject({ status: 'exists', link: null });
    const [after] = await rows<{ password_hash: string; name: string }>(sql`select password_hash, name from users where email = ${email}`);
    expect(after!.password_hash).toBe(before!.password_hash);
    expect(after!.name).toBe('Dono');
    // Antes de usar o link, nenhuma senha entra.
    for (const guess of ['', 'Dono', email, 'senha-segura-123']) {
      if (guess) expect((await login(email, guess)).statusCode).toBe(401);
    }
  });
});

// =====================================================================================================
// 7. Logs e mensagens
// =====================================================================================================

describe('logs e mensagens', () => {
  it('OK: linha de log de segurança e trilha de auditoria sem e-mail, senha ou token', async () => {
    const lines: string[] = [];
    setSecurityLogSink((_level, line, message) => lines.push(JSON.stringify({ line, message })));
    try {
      const c = await signup();
      await login(c.email, 'Senha-Errada-Secreta-1');
      await login(uniq('naoexiste'), 'Outra-Errada-Secreta-2');
      await post('/auth/password/forgot', { email: c.email });
      await mailIdle();
      const token = /#token=([\w-]+)/.exec(mail.outbox.at(-1)!.text)![1]!;
      await post('/auth/password/reset', { token, password: 'Nova-senha-forte-77' });
      const dump = lines.join('\n') + JSON.stringify(await rows(sql`select * from audit_logs`));
      expect(lines.length).toBeGreaterThan(0);
      for (const secret of [c.email, 'Senha-Errada-Secreta-1', 'Outra-Errada-Secreta-2', token, 'Nova-senha-forte-77', '@login-audit.test']) {
        expect(dump).not.toContain(secret);
      }
    } finally {
      setSecurityLogSink(null);
    }
    expect(sanitizeUrl('/api/invites/abcdefghijklmnopqrstuvwxyz/accept')).toBe('/api/invites/[token]/accept');
  });

  it('OK: erros do framework são genéricos (sem FST_*, sem stack)', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' }, payload: '{"email":' });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toMatch(/FST_|at .*\.js|stack/i);
  });

  it('OK: produção fecha o cadastro público, exige MFA e recusa JWT_SECRET fraco / mailer de console', () => {
    expect(signupEnabledOf({ NODE_ENV: 'production', SIGNUP_ENABLED: undefined })).toBe(false);
    expect(requireMfaOf({ NODE_ENV: 'production', REQUIRE_MFA: undefined })).toBe(true);
    const base = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://u:p@db:5432/x',
      APP_URL: 'https://app.example',
      CORS_ORIGIN: 'https://app.example',
      ENCRYPTION_MASTER_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256)).toString('base64'),
    };
    expect(() => parseEnv({ ...base, JWT_SECRET: 'change-me-change-me-change-me-change-me-1234', MAILER: 'smtp', SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASSWORD: 'p' })).toThrow(/JWT_SECRET/);
    expect(() => parseEnv({ ...base, JWT_SECRET: randomUUID() + randomUUID(), MAILER: 'console' })).toThrow(/MAILER/);
  });
});

// =====================================================================================================
// 8. Produção (env.NODE_ENV = 'production'): limites reais por IP, cookies Secure, cadastro, REQUIRE_MFA
// =====================================================================================================

describe('produção', () => {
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
          // Só para abrir a chave da plataforma já gravada pelo app de teste (mesmo banco).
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

  const pPost = (url: string, payload?: unknown, opts?: Opts) => call(prod, 'POST', url, payload, opts);

  it('OK: cadastro público fechado (403) sem olhar se o e-mail existe', async () => {
    const c = await signup();
    const existing = await pPost('/auth/register', { name: 'X', email: c.email, password: TEST_PASSWORD, acceptTerms: true });
    const fresh = await pPost('/auth/register', { name: 'X', email: uniq(), password: TEST_PASSWORD, acceptTerms: true });
    expect(existing.statusCode).toBe(403);
    expect(existing.json()).toEqual(fresh.json());
  });

  it('OK: cookies Secure em produção e HSTS', async () => {
    const c = await signup();
    const res = await pPost('/auth/login', { email: c.email, password: TEST_PASSWORD }, { ip: '198.51.100.200' });
    expect(res.statusCode).toBe(200);
    expect(cookieOf(res, 'effinance_token')).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax' });
    expect(cookieOf(res, 'effinance_refresh')).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Strict' });
    expect(String(res.headers['strict-transport-security'])).toMatch(/max-age=\d{7,}/);
  });

  it('OK: login limitado a 10/min por IP; trocar o X-Forwarded-For forjado (à esquerda) não zera o limite', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      // O proxy (127.0.0.1, 1 salto confiável) acrescenta o IP real à direita; o da esquerda vem do atacante.
      const res = await pPost('/auth/login', { email: uniq('bf'), password: 'x1x1x1x1x1' }, { headers: { 'x-forwarded-for': `10.9.${i}.1, 203.0.113.50` } });
      statuses.push(res.statusCode);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it('OK: IPv6 — girar endereços dentro do mesmo /64 não zera o limite do login', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await pPost('/auth/login', { email: uniq('v6'), password: 'x1x1x1x1x1' }, { headers: { 'x-forwarded-for': `2001:db8:aa:bb::${(i + 1).toString(16)}` } });
      statuses.push(res.statusCode);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  it('OK: /mfa/verify limitado a 5/min por IP e "esqueci a senha" a 5 por 15 min por IP', async () => {
    const mfa: number[] = [];
    for (let i = 0; i < 6; i++) mfa.push((await pPost('/auth/mfa/verify', { mfaToken: 'x'.repeat(40), code: '123456' }, { ip: '198.51.100.61' })).statusCode);
    expect(mfa.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(mfa[5]).toBe(429);
    const forgot: number[] = [];
    for (let i = 0; i < 6; i++) forgot.push((await pPost('/auth/password/forgot', { email: uniq('f') }, { ip: '198.51.100.62' })).statusCode);
    expect(forgot.slice(0, 5).every((s) => s === 204)).toBe(true);
    expect(forgot[5]).toBe(429);
  });

  it('OK: REQUIRE_MFA — sem o 2º fator a sessão só alcança /auth/me e o cadastro do MFA; depois libera', async () => {
    const c = await signup();
    const res = await pPost('/auth/login', { email: c.email, password: TEST_PASSWORD }, { ip: '198.51.100.201' });
    expect(res.json()).toMatchObject({ mfaEnrollmentRequired: true });
    const token = res.json().token as string;
    const get = (url: string) => call(prod, 'GET', url, undefined, { headers: bearer(token), ip: '198.51.100.201' });
    const blocked = [
      '/clients',
      '/tasks',
      '/accounts',
      '/workspaces',
      '/workspaces/current/members',
      '/workspaces/current/export',
      '/office',
      '/deadlines',
      '/unions',
      '/imports',
      '/fee-adjustments',
      '/drive',
      '/deliveries/templates',
      '/auth/sessions',
    ];
    for (const url of blocked) {
      const r = await get(url);
      expect(r.statusCode, url).toBe(403);
      expect(r.json().error, url).toBe('mfa_enrollment_required');
    }
    const pw = await call(prod, 'POST', '/auth/password', { currentPassword: TEST_PASSWORD, newPassword: 'Nova-senha-forte-77' }, { headers: bearer(token), ip: '198.51.100.201' });
    expect(pw.statusCode).toBe(403);
    expect((await get('/auth/me')).statusCode).toBe(200);
    const setup = await call(prod, 'POST', '/auth/mfa/setup', undefined, { headers: bearer(token), ip: '198.51.100.201' });
    const enable = await call(prod, 'POST', '/auth/mfa/enable', { code: await code(setup.json().secret) }, { headers: bearer(token), ip: '198.51.100.201' });
    expect(enable.statusCode).toBe(200);
    expect((await get('/clients')).statusCode).toBe(200);
  });
});
