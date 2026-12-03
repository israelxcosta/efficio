// Removed from the team and invited again (owner, 03/12/2026): the account is still there, so the invite
// page offers "Entrar" (hasAccount) and signing in accepts; signing up again explains it instead of
// "e-mail em uso". The invite e-mail goes in HTML, in the style of the other e-mails.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { MemoryMailer } from '../src/lib/mailer';
import { clientFor, createTestApp, registerUser, resetDb, TEST_PASSWORD } from './helpers';

let app: App;
let mailer: MemoryMailer;
beforeAll(async () => {
  mailer = new MemoryMailer();
  app = await createTestApp({ mailer });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  mailer.outbox.length = 0;
});

const tokenOf = (url: string) => url.split('/convite/')[1]!;

describe('invited again after removal', () => {
  it('the invite page offers "Entrar", sign-up explains, and signing in accepts the new invite', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const email = 'bruno.teste@exemplo.com.br';
    const first = await ana.post('/workspaces/current/invites', { email, role: 'editor', name: 'Bruno' });
    expect(first.status).toBe(201);
    const preview1 = await app.inject({ method: 'GET', url: `/api/invites/${tokenOf(first.body.inviteUrl)}` });
    expect(preview1.json()).toMatchObject({ email, hasAccount: false });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Bruno', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: tokenOf(first.body.inviteUrl) },
    });
    expect(reg.statusCode, reg.body).toBe(201);
    const brunoId = reg.json().user.id as string;

    // The owner removes the test person, then invites the same e-mail again.
    expect((await ana.del(`/workspaces/current/members/${brunoId}`)).status).toBe(204);
    const again = await ana.post('/workspaces/current/invites', { email, role: 'editor', name: 'Bruno' });
    expect(again.status).toBe(201);
    const token = tokenOf(again.body.inviteUrl);
    const preview2 = await app.inject({ method: 'GET', url: `/api/invites/${token}` });
    expect(preview2.json()).toMatchObject({ email, hasAccount: true, expired: false });

    // "Criar conta" again: a clear message, not just "e-mail em uso".
    const twice = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Bruno', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: token },
    });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().message ?? twice.json().error).toMatch(/Entre com a sua senha para aceitar o convite/);

    // Removed from every team: signing in without the invite is refused like a wrong password (A6)…
    const plain = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: TEST_PASSWORD } });
    expect(plain.statusCode).toBe(401);
    // …a made-up or someone else's invite does not help…
    const other = await ana.post('/workspaces/current/invites', { email: 'outra@exemplo.com.br', role: 'viewer' });
    const wrong = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: TEST_PASSWORD, inviteToken: tokenOf(other.body.inviteUrl) } });
    expect(wrong.statusCode).toBe(401);
    // …but "Entrar" from the invite page accepts it and opens the session in the office.
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: TEST_PASSWORD, inviteToken: token } });
    expect(login.statusCode, login.body).toBe(200);
    const bruno = clientFor(app, login.json().token, brunoId, email);
    expect((await bruno.get('/auth/me')).body.workspace).toMatchObject({ role: 'editor' });
    const members = (await ana.get('/workspaces/current/members')).body;
    expect(JSON.stringify(members)).toContain(brunoId);
    // The invite page now says "você já faz parte".
    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).json()).toMatchObject({ accepted: true });
  });

  it('the invite e-mail goes in HTML with the office card, the role and the "Aceitar convite" button', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const res = await ana.post('/workspaces/current/invites', { email: 'carla@exemplo.com.br', role: 'partner', name: 'Carla <b>' });
    expect(res.status).toBe(201);
    const mail = mailer.outbox.find((m) => m.to === 'carla@exemplo.com.br')!;
    expect(mail.html).toContain('Aceitar convite');
    expect(mail.html).toContain(res.body.inviteUrl);
    expect(mail.html).toContain('Olá, Carla &lt;b&gt;');
    expect(mail.html).not.toContain('Carla <b>');
    expect(mail.html).toContain('Ana Dona');
    expect(mail.text).toContain(res.body.inviteUrl);
  });
});
