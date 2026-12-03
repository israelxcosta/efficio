// Outgoing e-mail log (owner, 03/12/2026): every e-mail leaves a row; the ones the system can send again
// are retried (10 min, 30 min, 2 h) and the owner is told when the last attempt fails; the ones a person
// waits for on screen fail at once. Configurações › E-mails lists them for the owner only.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EMAIL_MAX_ATTEMPTS } from '@effinance/shared';
import type { App } from '../src/app';
import { purgeExpiredSecurityRows } from '../src/db/retention';
import { errorText, maskEmail, nextDelayMs, OutboxMailer, outboxOf } from '../src/lib/mail-outbox';
import { createSmtpMailer } from '../src/lib/mailer-smtp';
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
    // This office's sent e-mails only (the alert, the delivery, the invite); the account only as near/not near.
    expect(res.body.summary).toMatchObject({ sentToday: 3, accountNearLimit: false, dailyLimit: 2000, failedLast7Days: 1, retrying: 0 });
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
    // "Reenviar" already started a pass in the background; wait for every pass to finish.
    await outbox.retryDue();
    await outbox.idle();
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

describe('e-mail log: audit 03/12/2026', () => {
  /** Holds each message until `release()`; records the order the messages were handed over. */
  class GateMailer implements Mailer {
    readonly name = 'memory' as const;
    readonly delivers = false;
    readonly order: string[] = [];
    private waiting: (() => void)[] = [];
    async send(message: MailMessage) {
      await new Promise<void>((r) => this.waiting.push(r));
      this.order.push(message.to);
    }
    release() {
      for (const r of this.waiting.splice(0)) r();
    }
  }
  const tick = () => new Promise((r) => setTimeout(r, 30));

  it('a message a person waits for goes ahead of the batch and gives up when the queue does not move', async () => {
    const ana = await registerUser(app, 'Ana Fila');
    const ws = await workspaceOf(ana);
    const gate = new GateMailer();
    const box = new OutboxMailer(gate, admin(), { gapMs: 0, urgentMaxWaitMs: 200 });
    const digest = (to: string) => box.send({ to, subject: 'Pendências', text: 'x', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    const all = [digest('d1@x.com'), digest('d2@x.com'), digest('d3@x.com')];
    const urgent = box.send({ to: 'cliente@x.com', subject: 'Guias', text: 'x', meta: { kind: 'delivery', workspaceId: ws } });
    for (let i = 0; i < 4; i++) {
      await tick();
      gate.release();
    }
    await Promise.all([...all, urgent]);
    // The one already going finishes; the delivery goes next, ahead of the digests still waiting.
    expect(gate.order[1]).toBe('cliente@x.com');
    expect([...gate.order].sort()).toEqual(['cliente@x.com', 'd1@x.com', 'd2@x.com', 'd3@x.com']);
    // The mail server hangs: the delivery gives up after the wait and is logged as failed.
    void digest('d4@x.com');
    await expect(box.send({ to: 'cliente2@x.com', subject: 'Guias', text: 'x', meta: { kind: 'delivery', workspaceId: ws } })).rejects.toThrow(/Fila de e-mails ocupada/);
    gate.release();
    await tick();
    gate.release();
    await box.idle();
    expect(gate.order).not.toContain('cliente2@x.com');
    expect((await rows()).find((r) => r.kind === 'delivery' && r.status === 'failed')).toBeTruthy();
  });

  it('a new attempt of the daily e-mail does not reach someone who left the office or turned it off', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const ws = await workspaceOf(ana);
    const bruno = await member(app, ana, 'editor', 'Bruno Equipe');
    const brunoId = (await bruno.get('/auth/me')).body.user.id as string;
    mailer.outbox.length = 0;
    mailer.failures = 1;
    await outbox.send({ to: bruno.email, subject: 'Suas pendências', text: 'x', meta: { kind: 'digest', workspaceId: ws, ref: `member:${brunoId}`, retry: true } });
    await admin().execute(sql`update workspace_members set daily_digest = false where user_id = ${brunoId}`);
    await dueNow();
    expect(await outbox.retryDue()).toEqual({ sent: 0, failed: 1, retried: 0 });
    expect(mailer.outbox).toHaveLength(0);
    expect((await rows())[1]).toMatchObject({ kind: 'digest', status: 'failed', kept: false, last_error: 'Destinatário não recebe mais este e-mail' });
  });

  it('the account\'s daily limit: routine e-mails stop at 90%, the rest is kept for security e-mails', async () => {
    const ana = await registerUser(app, 'Ana Limite');
    const ws = await workspaceOf(ana);
    const inner = new FlakyMailer();
    const box = new OutboxMailer(inner, admin(), { gapMs: 0, dailyLimit: 10 });
    for (let i = 0; i < 9; i++) await box.send({ to: `c${i}@x.com`, subject: 'Guias', text: 'x', meta: { kind: 'delivery', workspaceId: ws } });
    await expect(box.send({ to: 'c9@x.com', subject: 'Guias', text: 'x', meta: { kind: 'delivery', workspaceId: ws } })).rejects.toThrow(/Limite diário/);
    // The daily e-mail waits for later instead of failing; a password reset still goes.
    await box.send({ to: 'eq@x.com', subject: 'Pendências', text: 'x', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    await box.send({ to: 'ana@x.com', subject: 'Redefinir senha', text: 'x', meta: { kind: 'security' } });
    expect(inner.outbox.map((m) => m.to)).toEqual([...Array.from({ length: 9 }, (_, i) => `c${i}@x.com`), 'ana@x.com']);
    const digest = (await rows()).find((r) => r.kind === 'digest')!;
    expect(digest).toMatchObject({ status: 'retrying', kept: true });
    expect(digest.last_error).toMatch(/Limite diário/);
  });

  it('a Gmail quota answer (4.7.28) keeps its code through the SMTP mailer and waits 2 h', async () => {
    const ana = await registerUser(app, 'Ana Cota');
    const ws = await workspaceOf(ana);
    const smtp = await createSmtpMailer(
      { from: 'nao-responda@efficio.com.br', host: 'smtp.invalid', port: 465, secure: true, user: 'u', password: 'p' },
      () => ({
        async sendMail() {
          throw Object.assign(new Error('Message failed'), { code: 'EMESSAGE', responseCode: 421, response: '421-4.7.28 Unusual rate of unsolicited mail from <a@b.c>' });
        },
      }),
    );
    const box = new OutboxMailer(smtp, admin(), { gapMs: 0 });
    const before = Date.now();
    await box.send({ to: 'eq@x.com', subject: 'Pendências', text: 'x', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    const [row] = (await admin().execute(sql`select last_error, next_attempt_at from email_log`)) as unknown as { last_error: string; next_attempt_at: Date }[];
    expect(row!.last_error).toBe('Falha ao enviar e-mail por SMTP (EMESSAGE 421 4.7.28)');
    expect(new Date(row!.next_attempt_at).getTime() - before).toBeGreaterThanOrEqual(2 * 60 * 60_000 - 5_000);
  });
});
