// Auditoria de login e sessões (agente security-auth-login, 30/11/2026). Testes de ataque: os que
// falham provam um defeito (ver o relatório); os que passam documentam tentativas de contorno barradas.

import { and, eq, sql } from 'drizzle-orm';
import { newPasswordSchema, REAUTH_REQUIRED_ERROR } from '@effinance/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { auditLogs } from '../src/db/schema';
import type { MemoryMailer } from '../src/lib/mailer';
import { totpCode, totpStep } from '../src/lib/totp';
import { MFA_MAX_FAILURES } from '../src/modules/auth/mfa';
import { LOGIN_FAILED_MESSAGE, LOGIN_MAX_FAILURES } from '../src/modules/auth/service';
import { admin, clientFor, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';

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
    const toUser = () => outbox().filter((m) => m.to === user.email);

    outbox().length = 0;
    expect((await user.post('/auth/password', { currentPassword: TEST_PASSWORD, newPassword: 'outra-senha-forte-2' })).status).toBe(204);
    expect.soft(toUser().length, 'aviso de troca de senha').toBeGreaterThanOrEqual(1);

    outbox().length = 0;
    await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: user.email } });
    const token = /#token=([A-Za-z0-9_-]+)/.exec(outbox().at(-1)?.text ?? '')?.[1];
    expect(token).toBeDefined();
    outbox().length = 0;
    const reset = await app.inject({ method: 'POST', url: '/api/auth/password/reset', payload: { token, password: 'terceira-senha-3' } });
    expect(reset.statusCode).toBe(204);
    expect.soft(toUser().length, 'aviso de senha redefinida').toBeGreaterThanOrEqual(1);

    const relogin = await login(user.email, 'terceira-senha-3');
    const c = clientFor(app, relogin.json().token, user.userId, user.email);
    const { secret } = await enableMfa(c);
    await admin().execute(sql`update users set mfa_last_step = null where id = ${user.userId}`);
    outbox().length = 0;
    const off = await c.post('/auth/mfa/disable', { code: await totpCode(secret, totpStep()), password: 'terceira-senha-3' });
    expect(off.status).toBe(204);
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
