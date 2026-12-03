// Outgoing e-mail log (owner, 03/12/2026): every e-mail leaves a row; the ones the system can send again
// are retried (10 min, 30 min, 2 h) and the owner is told when the last attempt fails; the ones a person
// waits for on screen fail at once. Configurações › E-mails lists them for the owner only.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EMAIL_MAX_ATTEMPTS } from '@effinance/shared';
import type { App } from '../src/app';
import { purgeExpiredSecurityRows } from '../src/db/retention';
import { errorText, maskEmail, nextDelayMs, outboxOf, type OutboxMailer } from '../src/lib/mail-outbox';
import type { MailMessage, Mailer } from '../src/lib/mailer';
import { admin, createTestApp, registerUser, resetDb } from './helpers';
import { member, workspaceOf } from './task-helpers';

/** Fails the next `failures` messages, then delivers. */
class FlakyMailer implements Mailer {
  readonly name = 'memory' as const;
  readonly delivers = false;
  readonly outbox: MailMessage[] = [];
  failures = 0;
  async send(message: MailMessage) {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('421 4.7.28 Our system has detected an unusual rate of mail from you <x@y.com>');
    }
    this.outbox.push(message);
  }
}

let app: App;
let mailer: FlakyMailer;
let outbox: OutboxMailer;
beforeAll(async () => {
  mailer = new FlakyMailer();
  app = await createTestApp({ mailer });
  outbox = outboxOf(app.platform.mailer)!;
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  mailer.failures = 0;
  mailer.outbox.length = 0;
});

const rows = () => admin().execute(sql`select kind, status, attempts, recipient, subject, payload is not null as kept, last_error from email_log order by created_at`) as unknown as Promise<
  { kind: string; status: string; attempts: number; recipient: string; subject: string; kept: boolean; last_error: string | null }[]
>;
const dueNow = () => admin().execute(sql`update email_log set next_attempt_at = now() - interval '1 second' where status = 'retrying'`);

describe('e-mail log', () => {
  it('helpers: masked address, error text without addresses, waits of 10 min / 30 min / 2 h and longer for quota', () => {
    expect(maskEmail('israel@efficio.com.br')).toBe('i***@efficio.com.br');
    expect(errorText(new Error('550 bad <ana@x.com>\nline'))).toBe('550 bad <…@…> line');
    expect(nextDelayMs(1, 'connection reset')).toBe(10 * 60_000);
    expect(nextDelayMs(2, 'connection reset')).toBe(30 * 60_000);
    expect(nextDelayMs(3, 'connection reset')).toBe(2 * 60 * 60_000);
    expect(nextDelayMs(1, '421 4.7.28 rate')).toBe(2 * 60 * 60_000);
  });

  it('a sent e-mail leaves an encrypted row; one a person waits for fails at once and keeps nothing to resend', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const ws = await workspaceOf(ana);
    await app.platform.mailer.send({ to: 'cliente@padaria.com', subject: 'Guias de outubro', text: 'x', meta: { kind: 'delivery', workspaceId: ws, ref: 'task:1' } });
    mailer.failures = 1;
    await expect(app.platform.mailer.send({ to: 'cliente@padaria.com', subject: 'Guias de novembro', text: 'x', meta: { kind: 'delivery', workspaceId: ws } })).rejects.toThrow(/4\.7\.28/);
    const list = await rows();
    expect(list.map((r) => [r.kind, r.status, r.attempts, r.kept])).toEqual([
      ['delivery', 'sent', 1, false],
      ['delivery', 'failed', 1, false],
    ]);
    // Encrypted with the office's key; the error has no address.
    expect(list[0]!.recipient).toMatch(/^v1\./);
    expect(list[0]!.subject).toMatch(/^v1\./);
    expect(list[1]!.last_error).not.toContain('x@y.com');
    // Account e-mails (no office): masked address.
    await app.platform.mailer.send({ to: 'pessoa@teste.com', subject: 'Redefinição de senha', text: 'x', meta: { kind: 'security' } });
    expect((await rows()).at(-1)).toMatchObject({ kind: 'security', recipient: 'p***@teste.com', status: 'sent' });
  });

  it('the daily digest is queued and retried; after the last attempt it fails and the owner is told', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const ws = await workspaceOf(ana);
    mailer.failures = 1;
    await app.platform.mailer.send({ to: 'bruno@efficio.com.br', subject: 'Suas pendências', text: 'x', html: '<p>x</p>', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    expect((await rows())[0]).toMatchObject({ status: 'retrying', attempts: 1, kept: true });
    // Not due yet: nothing happens.
    expect(await outbox.retryDue()).toEqual({ sent: 0, failed: 0, retried: 0 });
    await dueNow();
    expect(await outbox.retryDue()).toEqual({ sent: 1, failed: 0, retried: 0 });
    expect((await rows())[0]).toMatchObject({ status: 'sent', attempts: 2, kept: false });
    expect(mailer.outbox.at(-1)).toMatchObject({ to: 'bruno@efficio.com.br', html: '<p>x</p>' });

    // Every attempt fails: retried up to EMAIL_MAX_ATTEMPTS, then failed (content kept for "Reenviar").
    mailer.failures = EMAIL_MAX_ATTEMPTS;
    await app.platform.mailer.send({ to: 'carla@efficio.com.br', subject: 'Suas pendências', text: 'x', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    for (let i = 1; i < EMAIL_MAX_ATTEMPTS; i++) {
      await dueNow();
      await outbox.retryDue();
    }
    const after = await rows();
    expect(after[1]).toMatchObject({ kind: 'digest', status: 'failed', attempts: EMAIL_MAX_ATTEMPTS, kept: true });
    // The owner got the alert (logged as `alert`).
    expect(after[2]).toMatchObject({ kind: 'alert', status: 'sent' });
    expect(mailer.outbox.at(-1)).toMatchObject({ to: ana.email, subject: expect.stringContaining('E-mail não enviado') });
  });

  it('Configurações › E-mails: owner only, this office only, the day count and "Reenviar"', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const bruno = await member(app, ana, 'partner', 'Bruno Sócio');
    const other = await registerUser(app, 'Outro Escritório');
    const ws = await workspaceOf(ana);
    await app.platform.mailer.send({ to: 'cliente@padaria.com', subject: 'Guias de outubro', text: 'x', meta: { kind: 'delivery', workspaceId: ws } });
    await app.platform.mailer.send({ to: 'segredo@outro.com', subject: 'Do outro', text: 'x', meta: { kind: 'delivery', workspaceId: await workspaceOf(other) } });
    mailer.failures = EMAIL_MAX_ATTEMPTS;
    await app.platform.mailer.send({ to: 'equipe@efficio.com.br', subject: 'Suas pendências', text: 'x', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    for (let i = 1; i < EMAIL_MAX_ATTEMPTS; i++) {
      await dueNow();
      await outbox.retryDue();
    }

    expect((await bruno.get('/workspaces/current/email-log')).status).toBe(403);
    const res = await ana.get('/workspaces/current/email-log');
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: any) => [i.kind, i.to, i.subject, i.status])).toEqual([
      ['alert', ana.email, expect.stringContaining('E-mail não enviado'), 'sent'],
      ['digest', 'equipe@efficio.com.br', 'Suas pendências', 'failed'],
      ['delivery', 'cliente@padaria.com', 'Guias de outubro', 'sent'],
      // Bruno's invite went through the log too.
      ['invite', expect.stringContaining('@teste.com'), expect.stringContaining('Convite'), 'sent'],
    ]);
    expect(JSON.stringify(res.body)).not.toContain('segredo@outro.com');
    expect(res.body.summary).toMatchObject({ dailyLimit: 2000, failedLast7Days: 1, retrying: 0 });
    expect(res.body.summary.sentToday).toBeGreaterThanOrEqual(3);
    const failed = res.body.items.find((i: any) => i.status === 'failed');
    expect(failed.canResend).toBe(true);
    expect(res.body.items.find((i: any) => i.kind === 'delivery').canResend).toBe(false);
    expect((await ana.get('/workspaces/current/email-log?status=failed')).body.items).toHaveLength(1);
    expect((await ana.get('/workspaces/current/email-log?kind=delivery')).body.items).toHaveLength(1);

    // "Reenviar": back to the queue and out.
    expect((await bruno.post(`/workspaces/current/email-log/${failed.id}/resend`)).status).toBe(403);
    // Another office's owner cannot touch it (not found in their office).
    expect((await other.post(`/workspaces/current/email-log/${failed.id}/resend`)).status).toBe(422);
    const resent = await ana.post(`/workspaces/current/email-log/${failed.id}/resend`);
    expect(resent.status).toBe(202);
    await outbox.retryDue();
    const again = (await ana.get('/workspaces/current/email-log?kind=digest')).body.items[0];
    expect(again).toMatchObject({ status: 'sent', canResend: false });
    expect((await ana.post(`/workspaces/current/email-log/${failed.id}/resend`)).status).toBe(422);
  });

  it('the daily clean-up drops rows after 90 days and the kept content after 7', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const ws = await workspaceOf(ana);
    mailer.failures = 1;
    await app.platform.mailer.send({ to: 'a@efficio.com.br', subject: 'x', text: 'x', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    await admin().execute(sql`update email_log set status = 'failed', created_at = now() - interval '8 days'`);
    await app.platform.mailer.send({ to: 'b@efficio.com.br', subject: 'y', text: 'y', meta: { kind: 'delivery', workspaceId: ws } });
    await admin().execute(sql`update email_log set created_at = now() - interval '91 days' where status = 'sent'`);
    const result = await purgeExpiredSecurityRows(admin());
    expect(result.emailLog).toBe(1);
    expect((await rows()).map((r) => [r.status, r.kept])).toEqual([['failed', false]]);
  });
});
