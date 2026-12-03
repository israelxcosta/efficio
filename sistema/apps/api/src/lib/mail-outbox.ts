// Outgoing e-mail log and retries (owner, 03/12/2026; docs/api.md → "Registro de e-mails").
// `OutboxMailer` wraps the real mailer: every message goes out one at a time (≥ 1 s apart, a single
// connection — Google's sender guidelines ask for no bursts) and leaves a row in `email_log`. Messages a
// person is waiting for on screen (a delivery, an invite) fail at once and the error reaches the screen;
// the ones the system can send again by itself (`retry: true`: the daily digest, the audit notice) are
// queued and retried after 10 min, 30 min and 2 h (Gmail: wait ≥ 10 min after 4.7.28). After the last
// attempt the office's owner is told by e-mail. Server-only: the demo never wraps its mailer.
// Audit 03/12/2026: messages a person waits for go ahead of the batch ones and give up after
// URGENT_MAX_WAIT_MS (below the 30 s idle-in-transaction limit); due rows are claimed atomically
// (no message goes twice); rows left `sending` by a restart come back to the queue or show as failed.

import { and, asc, eq, inArray, lte, notInArray, sql } from 'drizzle-orm';
import {
  EMAIL_DAILY_LIMIT_DEFAULT,
  EMAIL_MAX_ATTEMPTS,
  EMAIL_RETRY_DELAYS_MS,
  type EmailKind,
} from '@effinance/shared';
import type { DbExecutor } from '../db/client';
import { emailLog, users, workspaceMembers, workspaces } from '../db/schema';
import { getCipher } from './crypto/keyring';
import type { MailMessage, MailMeta, Mailer } from './mailer';

const TABLE = 'email_log';
/** A message a person waits for (delivery, invite, password) gives up after this long in the queue. */
export const URGENT_MAX_WAIT_MS = 20_000;
/** At most this many messages wait in memory; beyond it a new one fails at once. */
export const OUTBOX_MAX_QUEUE = 5000;
/**
 * Share of the account's daily limit (Google: 2000 per 24 h, for every office together) that routine
 * e-mails may use; the rest is kept for invites, alerts and security e-mails (password reset).
 */
export const DAILY_ROUTINE_SHARE = 0.9;
const RESERVED_KINDS: readonly EmailKind[] = ['security', 'invite', 'alert'];
const LIMIT_RETRY_MS = 2 * 60 * 60_000;
const LIMIT_TEXT = 'Limite diário de e-mails da conta atingido';
/** A row still `sending` after this long (and not in this process) was cut by a restart. */
export const STALE_SENDING_MS = 15 * 60_000;

export type LoggedMessage = MailMessage;

type Payload = Pick<MailMessage, 'to' | 'subject' | 'text' | 'html' | 'replyTo'>;

/** "j***@efficio.com.br": kept for e-mails of no office (no key to encrypt the address with). */
export function maskEmail(email: string): string {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 1)}***@${domain}`;
}

/** The mail server's answer, one line, no addresses, at most 300 characters. */
export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[^\s<>@]+@[^\s<>@]+/g, '…@…')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/** Gmail/Workspace quota or rate errors: wait longer before the next attempt. */
function isQuotaError(text: string): boolean {
  // Gmail: 4.7.28 / 4.7.0 (rate), 5.4.5 (daily limit); SMTP 421/450/451/452/454 (try later).
  return /4\.7\.(?:28|0)\b|5\.4\.5|\((?:\w+ )?(?:421|450|451|452|454)\b|sending limit|quota|rate limit|too many/i.test(text);
}

/** Wait before attempt `attempts + 1` (attempts already made ≥ 1); a quota error waits at least 2 h. */
export function nextDelayMs(attempts: number, error: string): number {
  const base = EMAIL_RETRY_DELAYS_MS[Math.min(attempts, EMAIL_RETRY_DELAYS_MS.length) - 1] ?? EMAIL_RETRY_DELAYS_MS[0];
  return isQuotaError(error) ? Math.max(base, 2 * 60 * 60_000) : base;
}

export interface OutboxOptions {
  /** Minimum gap between two messages (ms). Tests use 0. */
  gapMs?: number;
  /** Messages per 24 h of the mail account (`MAIL_DAILY_LIMIT`; default 2000, Google Workspace). */
  dailyLimit?: number;
  /** How long a message a person waits for may wait in the queue (default URGENT_MAX_WAIT_MS). */
  urgentMaxWaitMs?: number;
  now?: () => Date;
  log?: { warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
}

export class OutboxMailer implements Mailer {
  readonly name: Mailer['name'];
  readonly delivers: boolean;
  /** Waiting messages by priority: security (password reset), then the ones a person waits for, then batch. */
  private readonly queues: [(() => void)[], (() => void)[], (() => void)[]] = [[], [], []];
  private busy = false;
  /** Rows this process is sending now (never taken as interrupted by `recoverStale`). */
  private readonly inflight = new Set<string>();
  private last = 0;
  private readonly pending = new Set<Promise<unknown>>();
  private readonly gapMs: number;
  private readonly now: () => Date;
  private sent24h = 0;
  private countedAt = 0;
  private counting: Promise<void> | null = null;
  /** Messages sent by this process (a recount adds the ones sent while it ran). */
  private sentHere = 0;

  constructor(
    readonly inner: Mailer,
    private readonly db: DbExecutor,
    private readonly options: OutboxOptions = {},
  ) {
    this.name = inner.name;
    this.delivers = inner.delivers;
    this.gapMs = options.gapMs ?? 1000;
    this.now = options.now ?? (() => new Date());
    void this.refreshCount();
  }

  /** The wrapped mailer's outbox when it keeps one (MemoryMailer in development and tests). */
  get outbox(): MailMessage[] {
    return (this.inner as { outbox?: MailMessage[] }).outbox ?? [];
  }

  /**
   * One message at a time, at least `gapMs` apart. When the queue is free the message starts right away
   * (synchronously), so a caller that does not wait still has it handed to the mailer. Priority 0
   * (security) goes first, then 1 (a person waits for it), then 2 (batch); 0 and 1 fail after
   * URGENT_MAX_WAIT_MS without starting.
   */
  private paced<T>(fn: () => Promise<T>, priority: 0 | 1 | 2 = 2): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const run = () => {
        if (timer) clearTimeout(timer);
        this.busy = true;
        const go = () => {
          let p: Promise<T>;
          try {
            p = fn();
          } catch (error) {
            p = Promise.reject(error);
          }
          p.then(resolve, reject).finally(() => {
            this.last = Date.now();
            this.busy = false;
            (this.queues[0].shift() ?? this.queues[1].shift() ?? this.queues[2].shift())?.();
          });
        };
        const wait = this.last + this.gapMs - Date.now();
        if (wait > 0) setTimeout(go, wait);
        else go();
      };
      if (!this.busy) return run();
      if (this.queues[0].length + this.queues[1].length + this.queues[2].length >= OUTBOX_MAX_QUEUE) {
        return reject(new Error('Fila de e-mails cheia; tente de novo em instantes.'));
      }
      const queue = this.queues[priority];
      queue.push(run);
      if (priority < 2) {
        timer = setTimeout(() => {
          const at = queue.indexOf(run);
          if (at < 0) return;
          queue.splice(at, 1);
          reject(new Error('Fila de e-mails ocupada; tente de novo em instantes.'));
        }, this.options.urgentMaxWaitMs ?? URGENT_MAX_WAIT_MS);
        timer.unref?.();
      }
    });
  }

  /** Resolves when every message handed over so far has been sent and logged (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  send(message: LoggedMessage): Promise<void> {
    return this.track(this.deliver(message));
  }

  private track<T>(job: Promise<T>): Promise<T> {
    this.pending.add(job);
    void job.catch(() => undefined).finally(() => this.pending.delete(job));
    return job;
  }

  /** Recounts the e-mails sent in the last 24 h by the whole server (at most once a minute). */
  private refreshCount(): Promise<void> {
    if (this.counting) return this.counting;
    const now = this.now().getTime();
    const before = this.sentHere;
    this.counting = this.db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(emailLog)
      .where(
        and(
          sql`${emailLog.createdAt} > ${new Date(now - 25 * 3_600_000).toISOString()}::timestamptz`,
          eq(emailLog.status, 'sent'),
          sql`${emailLog.sentAt} > ${new Date(now - 24 * 3_600_000).toISOString()}::timestamptz`,
        ),
      )
      .then(([row]) => {
        this.sent24h = (row?.n ?? 0) + (this.sentHere - before);
        this.countedAt = Date.now();
      })
      .catch((err: unknown) => this.options.log?.error({ err }, 'e-mail daily count failed'))
      .finally(() => (this.counting = null));
    return this.counting;
  }

  /**
   * Whether a message of this kind may go now without breaking the account's daily limit. Decided on
   * the kept count (never delays a message); a count older than a minute is refreshed in the background.
   */
  private withinLimit(kind: EmailKind): boolean {
    if (Date.now() - this.countedAt > 60_000) void this.refreshCount();
    const limit = this.options.dailyLimit ?? EMAIL_DAILY_LIMIT_DEFAULT;
    const ceiling = RESERVED_KINDS.includes(kind) ? limit : Math.floor(limit * DAILY_ROUTINE_SHARE);
    return this.sent24h < ceiling;
  }

  private async deliver(message: LoggedMessage): Promise<void> {
    const { meta, ...plain } = message;
    const info: MailMeta = meta ?? { kind: 'other' };
    // The row is written while the message goes out (never delays nor blocks the e-mail itself).
    const recorded = this.record(plain, info).catch((err: unknown) => {
      this.options.log?.error({ err }, 'e-mail log insert failed');
      return null;
    });
    let failure: { error: unknown } | null = null;
    if (!this.withinLimit(info.kind)) {
      // Over the daily limit: routine e-mails wait (the ones the system can send again) or fail at once.
      failure = { error: new Error(`${LIMIT_TEXT}; tente de novo mais tarde.`) };
      this.options.log?.warn({ kind: info.kind }, 'daily e-mail limit reached');
    } else {
      try {
        await this.paced(() => this.inner.send(plain), info.kind === 'security' ? 0 : info.retry ? 2 : 1);
      } catch (error) {
        failure = { error };
      }
    }
    const id = await recorded;
    try {
      if (!failure) {
        // Sent: a failure to log it is only logged (the e-mail must not go again nor the caller fail).
        this.sent24h += 1;
        this.sentHere += 1;
        if (id) await this.markSent(id).catch((err: unknown) => this.options.log?.error({ err, emailLogId: id }, 'e-mail log update failed'));
        return;
      }
      const text = errorText(failure.error);
      if (id && info.retry) {
        await this.db
          .update(emailLog)
          .set({ status: 'retrying', attempts: 1, lastError: text, nextAttemptAt: new Date(this.now().getTime() + nextDelayMs(1, text)), updatedAt: this.now() })
          .where(eq(emailLog.id, id));
        this.options.log?.warn({ emailLogId: id, kind: info.kind }, 'e-mail queued for a new attempt');
        return;
      }
      if (id) await this.db.update(emailLog).set({ status: 'failed', attempts: 1, lastError: text, updatedAt: this.now() }).where(eq(emailLog.id, id));
      throw failure.error;
    } finally {
      if (id) this.inflight.delete(id);
    }
  }

  private async record(plain: Payload, meta: MailMeta): Promise<string> {
    const ws = meta.workspaceId ?? null;
    const cipher = ws ? await getCipher(ws) : null;
    const recipient = cipher ? await cipher.encrypt(TABLE, 'recipient', plain.to) : maskEmail(plain.to);
    // Without an office only the fixed subjects of the security e-mails are kept in clear text.
    const subject = cipher ? await cipher.encrypt(TABLE, 'subject', plain.subject) : meta.kind === 'security' ? plain.subject : 'E-mail do sistema';
    const payload = cipher && meta.retry ? await cipher.encrypt(TABLE, 'payload', JSON.stringify(plain)) : null;
    const [row] = await this.db
      .insert(emailLog)
      .values({ workspaceId: ws, kind: meta.kind, recipient: recipient!, subject: subject!, status: 'sending', attempts: 0, payload, ref: meta.ref ?? null })
      .returning({ id: emailLog.id });
    this.inflight.add(row!.id);
    return row!.id;
  }

  private markSent(id: string) {
    const at = this.now();
    return this.db
      .update(emailLog)
      .set({ status: 'sent', attempts: sql`${emailLog.attempts} + 1`, sentAt: at, nextAttemptAt: null, payload: null, lastError: null, updatedAt: at })
      .where(eq(emailLog.id, id));
  }

  /**
   * Rows left `sending` by a restart (older than STALE_SENDING_MS and not being sent by this process):
   * back to the queue when their content is kept, otherwise shown as failed. Returns how many.
   */
  async recoverStale(): Promise<number> {
    const now = this.now();
    const busy = [...this.inflight];
    const rows = await this.db
      .update(emailLog)
      .set({
        status: sql`case when ${emailLog.payload} is not null then 'retrying' else 'failed' end`,
        nextAttemptAt: sql`case when ${emailLog.payload} is not null then ${now.toISOString()}::timestamptz else null end`,
        lastError: sql`coalesce(${emailLog.lastError}, 'Envio interrompido (o servidor reiniciou)')`,
        updatedAt: now,
      })
      .where(
        and(
          eq(emailLog.status, 'sending'),
          lte(emailLog.updatedAt, new Date(now.getTime() - STALE_SENDING_MS)),
          busy.length ? notInArray(emailLog.id, busy) : undefined,
        ),
      )
      .returning({ id: emailLog.id });
    if (rows.length) this.options.log?.warn({ count: rows.length }, 'interrupted e-mails recovered');
    return rows.length;
  }

  /** The daily digest goes only to someone still in the office who still wants it. */
  private async stillWanted(row: typeof emailLog.$inferSelect): Promise<boolean> {
    if (row.kind !== 'digest' || !row.workspaceId || !row.ref?.startsWith('member:')) return true;
    const [member] = await this.db
      .select({ on: workspaceMembers.dailyDigest })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, row.workspaceId), eq(workspaceMembers.userId, row.ref.slice('member:'.length))))
      .limit(1);
    return member?.on === true;
  }

  /**
   * The rows due for a new attempt (at most `limit`), one at a time. Each row is claimed atomically
   * (`sending`, FOR UPDATE SKIP LOCKED) before it goes, so two passes never send it twice. A row that
   * fails its last attempt becomes `failed` and the office's owner gets an e-mail.
   */
  retryDue(limit = 50): Promise<{ sent: number; failed: number; retried: number }> {
    return this.track(this.runRetries(limit));
  }

  private async runRetries(limit: number): Promise<{ sent: number; failed: number; retried: number }> {
    await this.recoverStale();
    if (Date.now() - this.countedAt > 60_000) await this.refreshCount();
    const now = this.now();
    const due = this.db
      .select({ id: emailLog.id })
      .from(emailLog)
      .where(and(eq(emailLog.status, 'retrying'), lte(emailLog.nextAttemptAt, now)))
      .orderBy(asc(emailLog.nextAttemptAt))
      .limit(limit)
      .for('update', { skipLocked: true });
    const claimed = await this.db.update(emailLog).set({ status: 'sending', updatedAt: now }).where(inArray(emailLog.id, due)).returning();
    claimed.sort((a, b) => (a.nextAttemptAt?.getTime() ?? 0) - (b.nextAttemptAt?.getTime() ?? 0));
    for (const row of claimed) this.inflight.add(row.id);
    let sent = 0;
    let failed = 0;
    let retried = 0;
    for (const row of claimed) {
      try {
        const attempts = row.attempts + 1;
        let plain: Payload | null = null;
        try {
          const cipher = row.workspaceId ? await getCipher(row.workspaceId) : null;
          const json = cipher ? await cipher.decrypt(TABLE, 'payload', row.payload) : null;
          plain = json ? (JSON.parse(json) as Payload) : null;
        } catch (err) {
          this.options.log?.error({ err, emailLogId: row.id }, 'e-mail payload unreadable');
        }
        if (!plain) {
          await this.db.update(emailLog).set({ status: 'failed', payload: null, nextAttemptAt: null, lastError: 'Conteúdo indisponível para nova tentativa', updatedAt: this.now() }).where(eq(emailLog.id, row.id));
          failed += 1;
          continue;
        }
        if (!(await this.stillWanted(row))) {
          await this.db.update(emailLog).set({ status: 'failed', payload: null, nextAttemptAt: null, lastError: 'Destinatário não recebe mais este e-mail', updatedAt: this.now() }).where(eq(emailLog.id, row.id));
          failed += 1;
          continue;
        }
        if (!this.withinLimit(row.kind)) {
          // Not an attempt: back to the queue for later, the content kept.
          await this.db
            .update(emailLog)
            .set({ status: 'retrying', lastError: LIMIT_TEXT, nextAttemptAt: new Date(this.now().getTime() + LIMIT_RETRY_MS), updatedAt: this.now() })
            .where(eq(emailLog.id, row.id));
          retried += 1;
          continue;
        }
        let error: unknown = null;
        try {
          await this.paced(() => this.inner.send(plain!));
        } catch (e) {
          error = e ?? new Error('send failed');
        }
        if (!error) {
          this.sent24h += 1;
        this.sentHere += 1;
          await this.markSent(row.id).catch((err: unknown) => this.options.log?.error({ err, emailLogId: row.id }, 'e-mail log update failed'));
          sent += 1;
          continue;
        }
        const text = errorText(error);
        if (attempts >= EMAIL_MAX_ATTEMPTS) {
          // Kept for a manual "Reenviar" until the daily clean-up drops it (EMAIL_PAYLOAD_DAYS).
          await this.db.update(emailLog).set({ status: 'failed', attempts, lastError: text, nextAttemptAt: null, updatedAt: this.now() }).where(eq(emailLog.id, row.id));
          failed += 1;
          if (row.workspaceId && row.kind !== 'alert') await this.alertOwner(row.workspaceId, row.kind).catch(() => undefined);
        } else {
          await this.db
            .update(emailLog)
            .set({ status: 'retrying', attempts, lastError: text, nextAttemptAt: new Date(this.now().getTime() + nextDelayMs(attempts, text)), updatedAt: this.now() })
            .where(eq(emailLog.id, row.id));
          retried += 1;
        }
      } finally {
        this.inflight.delete(row.id);
      }
    }
    return { sent, failed, retried };
  }

  /** Tells the office's owner (logged as `alert`, never retried, never alerting about itself). */
  private async alertOwner(workspaceId: string, kind: EmailKind): Promise<void> {
    const [owner] = await this.db
      .select({ email: users.email, name: users.name, office: workspaces.name })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner')))
      .limit(1);
    if (!owner) return;
    const first = owner.name.trim().split(/\s+/)[0] ?? owner.name;
    await this.send({
      to: owner.email,
      subject: `E-mail não enviado · ${owner.office}`,
      text: `Olá, ${first}.\n\nUm e-mail do sistema (${kind}) não pôde ser enviado depois de ${EMAIL_MAX_ATTEMPTS} tentativas.\nVeja o motivo e reenvie em Configurações › E-mails.`,
      meta: { kind: 'alert', workspaceId },
    }).catch(() => undefined);
  }

  /** "Reenviar": a failed row whose content is still kept goes back to the queue, due now. */
  async resend(workspaceId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .update(emailLog)
      .set({ status: 'retrying', attempts: sql`least(${emailLog.attempts}, ${EMAIL_MAX_ATTEMPTS - 1})`, nextAttemptAt: this.now(), updatedAt: this.now() })
      .where(and(eq(emailLog.id, id), eq(emailLog.workspaceId, workspaceId), eq(emailLog.status, 'failed'), sql`${emailLog.payload} is not null`))
      .returning({ id: emailLog.id });
    return rows.length > 0;
  }
}

/** The outbox behind `app.platform.mailer`, if it is one (the demo and some tests use plain mailers). */
export function outboxOf(mailer: Mailer): OutboxMailer | null {
  return mailer instanceof OutboxMailer ? mailer : null;
}
