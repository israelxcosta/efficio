// Reenviar convite e situação do envio (owner, 14/12/2026): "o usuário disse que não recebeu o convite".
// The list shows how the invite e-mail went (email_log) and "Reenviar" sends a new link (the old one stops).

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import type { MailMessage, Mailer } from '../src/lib/mailer';
import { admin, createTestApp, registerUser, resetDb } from './helpers';
import { member } from './task-helpers';

/** Fails the next `failures` messages, then delivers. */
class FlakyMailer implements Mailer {
  readonly name = 'memory' as const;
  readonly delivers = false;
  readonly outbox: MailMessage[] = [];
  failures = 0;
  async send(message: MailMessage) {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('550 5.1.1 The email account that you tried to reach does not exist');
    }
    this.outbox.push(message);
  }
}

let app: App;
let mailer: FlakyMailer;
beforeAll(async () => {
  mailer = new FlakyMailer();
  app = await createTestApp({ mailer });
});
afterAll(async () => {
  await resetDb(app);
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  mailer.outbox.length = 0;
  mailer.failures = 0;
});

const tokenOf = (url: string) => url.split('/convite/')[1]!;
const preview = (token: string) => app.inject({ method: 'GET', url: `/api/invites/${token}` });

describe('reenviar convite', () => {
  it('lista mostra o envio como "sent"; reenviar troca o link, renova o prazo e manda o e-mail de novo', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const first = await ana.post('/workspaces/current/invites', { email: 'bruno@exemplo.com.br', role: 'editor', name: 'Bruno' });
    expect(first.status).toBe(201);
    const list = await ana.get('/workspaces/current/invites');
    expect(list.body[0]).toMatchObject({ id: first.body.id, delivery: { status: 'sent', error: null } });
    await admin().execute(sql`update workspace_invites set expires_at = now() + interval '1 day' where id = ${first.body.id}`);

    const again = await ana.post(`/workspaces/current/invites/${first.body.id}/resend`);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(new Date(again.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(tokenOf(again.body.inviteUrl)).not.toBe(tokenOf(first.body.inviteUrl));
    expect((await preview(tokenOf(first.body.inviteUrl))).statusCode).toBe(404);
    expect((await preview(tokenOf(again.body.inviteUrl))).statusCode).toBe(200);
    expect(mailer.outbox.filter((m) => m.to === 'bruno@exemplo.com.br')).toHaveLength(2);
  });

  it('envio que falhou aparece como "failed" com o motivo; reenviar depois entrega', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    mailer.failures = 1;
    const first = await ana.post('/workspaces/current/invites', { email: 'carla@exemplo.com.br', role: 'viewer', name: 'Carla' });
    expect(first.status).toBeGreaterThanOrEqual(400);
    const list = await ana.get('/workspaces/current/invites');
    expect(list.body).toHaveLength(1);
    expect(list.body[0].delivery.status).toBe('failed');
    expect(list.body[0].delivery.error).toContain('550 5.1.1');
    const again = await ana.post(`/workspaces/current/invites/${list.body[0].id}/resend`);
    expect(again.status).toBe(200);
    expect((await ana.get('/workspaces/current/invites')).body[0].delivery.status).toBe('sent');
  });

  it('convite expirado (até 30 dias) continua na lista e pode ser reenviado', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const first = await ana.post('/workspaces/current/invites', { email: 'dani@exemplo.com.br', role: 'viewer' });
    await admin().execute(sql`update workspace_invites set expires_at = now() - interval '3 days' where id = ${first.body.id}`);
    const list = await ana.get('/workspaces/current/invites');
    expect(list.body.map((i: { id: string }) => i.id)).toEqual([first.body.id]);
    expect((await ana.post(`/workspaces/current/invites/${first.body.id}/resend`)).status).toBe(200);
    expect(new Date((await ana.get('/workspaces/current/invites')).body[0].expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('sem a permissão de membros → 403; convite de outro escritório ou já aceito → 404', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const carla = await member(app, ana, 'viewer', 'Carla Colaboradora');
    const inv = await ana.post('/workspaces/current/invites', { email: 'edu@exemplo.com.br', role: 'viewer' });
    expect((await carla.post(`/workspaces/current/invites/${inv.body.id}/resend`)).status).toBe(403);
    const eve = await registerUser(app, 'Eve Outra');
    expect((await eve.post(`/workspaces/current/invites/${inv.body.id}/resend`)).status).toBe(404);
    await admin().execute(sql`update workspace_invites set accepted_at = now() where id = ${inv.body.id}`);
    expect((await ana.post(`/workspaces/current/invites/${inv.body.id}/resend`)).status).toBe(404);
  });
});
