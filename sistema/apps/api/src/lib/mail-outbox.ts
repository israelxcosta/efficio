// Outgoing e-mail log and retries (owner, 03/12/2026; docs/api.md → "Registro de e-mails").
// `OutboxMailer` wraps the real mailer: every message goes out one at a time (≥ 1 s apart, a single
// connection — Google's sender guidelines ask for no bursts) and leaves a row in `email_log`. Messages a
// person is waiting for on screen (a delivery, an invite) fail at once and the error reaches the screen;
// the ones the system can send again by itself (`retry: true`: the daily digest, the audit notice) are
// queued and retried after 10 min, 30 min and 2 h (Gmail: wait ≥ 10 min after 4.7.28). After the last
// attempt the office's owner is told by e-mail. Server-only: the demo never wraps its mailer.

import { and, asc, eq, lte, sql } from 'drizzle-orm';
import {
  EMAIL_MAX_ATTEMPTS,
  EMAIL_RETRY_DELAYS_MS,
  type EmailKind,
} from '@effinance/shared';
import type { DbExecutor } from '../db/client';
import { emailLog, users, workspaceMembers, workspaces } from '../db/schema';
import { getCipher } from './crypto/keyring';
import type { MailMessage, MailMeta, Mailer } from './mailer';

const TABLE = 'email_log';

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
  return /4\.7\.28|sending limit|quota|rate limit|too many/i.test(text);
}

/** Wait before attempt `attempts + 1` (attempts already made ≥ 1); a quota error waits at least 2 h. */
export function nextDelayMs(attempts: number, error: string): number {
  const base = EMAIL_RETRY_DELAYS_MS[Math.min(attempts, EMAIL_RETRY_DELAYS_MS.length) - 1] ?? EMAIL_RETRY_DELAYS_MS[0];
  return isQuotaError(error) ? Math.max(base, 2 * 60 * 60_000) : base;
}

export interface OutboxOptions {
  /** Minimum gap between two messages (ms). Tests use 0. */
  gapMs?: number;
  now?: () => Date;
  log?: { warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
}

export class OutboxMailer implements Mailer {
  readonly name: Mailer['name'];
  readonly delivers: boolean;
  private queue: (() => void)[] = [];
  private busy = false;
  private last = 0;
  private readonly pending = new Set<Promise<unknown>>();
  private readonly gapMs: number;
  private readonly now: () => Date;

  constructor(
    readonly inner: Mailer,
    private readonly db: DbExecutor,
    private readonly options: OutboxOptions = {},
  ) {
    this.name = inner.name;
    this.delivers = inner.delivers;
    this.gapMs = options.gapMs ?? 1000;
    this.now = options.now ?? (() => new Date());
  }

  /** The wrapped mailer's outbox when it keeps one (MemoryMailer in development and tests). */
  get outbox(): MailMessage[] {
    return (this.inner as { outbox?: MailMessage[] }).outbox ?? [];
  }

  /**
   * One message at a time, at least `gapMs` apart. When the queue is free the message starts right away
   * (synchronously), so a caller that does not wait still has it handed to the mailer.
   */
  private paced<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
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
            this.queue.shift()?.();
          });
        };
        const wait = this.last + this.gapMs - Date.now();
        if (wait > 0) setTimeout(go, wait);
        else go();
      };
      if (this.busy) this.queue.push(run);
      else run();
    });
  }

  /** Resolves when every message handed over so far has been sent and logged (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  send(message: LoggedMessage): Promise<void> {
    const job = this.deliver(message);
    this.pending.add(job);
    void job.catch(() => undefined).finally(() => this.pending.delete(job));
    return job;
  }

  private async deliver(message: LoggedMessage): Promise<void> {
    const { meta, ...plain } = message;
    const info: MailMeta = meta ?? { kind: 'other' };
    // The row is written while the message goes out (never delays nor blocks the e-mail itself).
    const recorded = this.record(plain, info).catch((err: unknown) => {
      this.options.log?.error({ err }, 'e-mail log insert failed');
      return null;
    });
    let id: string | null = null;
    try {
      await this.paced(() => this.inner.send(plain));
      id = await recorded;
      if (id) await this.markSent(id);
    } catch (error) {
      id = id ?? (await recorded);
      const text = errorText(error);
      if (id && info.retry) {
        await this.db
          .update(emailLog)
          .set({ status: 'retrying', attempts: 1, lastError: text, nextAttemptAt: new Date(this.now().getTime() + nextDelayMs(1, text)), updatedAt: this.now() })
          .where(eq(emailLog.id, id));
        this.options.log?.warn({ emailLogId: id, kind: info.kind }, 'e-mail queued for a new attempt');
        return;
      }
      if (id) await this.db.update(emailLog).set({ status: 'failed', attempts: 1, lastError: text, updatedAt: this.now() }).where(eq(emailLog.id, id));
      throw error;
    }
  }

  private async record(plain: Payload, meta: MailMeta): Promise<string> {
    const ws = meta.workspaceId ?? null;
    const cipher = ws ? await getCipher(ws) : null;
    const recipient = cipher ? await cipher.encrypt(TABLE, 'recipient', plain.to) : maskEmail(plain.to);
    const subject = cipher ? await cipher.encrypt(TABLE, 'subject', plain.subject) : plain.subject;
    const payload = cipher && meta.retry ? await cipher.encrypt(TABLE, 'payload', JSON.stringify(plain)) : null;
    const [row] = await this.db
      .insert(emailLog)
      .values({ workspaceId: ws, kind: meta.kind, recipient: recipient!, subject: subject!, status: 'sending', attempts: 0, payload, ref: meta.ref ?? null })
      .returning({ id: emailLog.id });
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
   * The rows due for a new attempt (at most `limit`), one at a time. A row that fails its last attempt
   * becomes `failed` and the office's owner gets an e-mail. Returns how many were sent / failed for good.
   */
  async retryDue(limit = 50): Promise<{ sent: number; failed: number; retried: number }> {
    const due = await this.db
      .select()
      .from(emailLog)
      .where(and(eq(emailLog.status, 'retrying'), lte(emailLog.nextAttemptAt, this.now())))
      .orderBy(asc(emailLog.nextAttemptAt))
      .limit(limit);
    let sent = 0;
    let failed = 0;
    let retried = 0;
    for (const row of due) {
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
      try {
        await this.paced(() => this.inner.send(plain!));
        await this.markSent(row.id);
        sent += 1;
      } catch (error) {
        const text = errorText(error);
        if (attempts >= EMAIL_MAX_ATTEMPTS) {
          // Kept for a manual "Reenviar" until the daily clean-up drops it (EMAIL_PAYLOAD_DAYS).
          await this.db.update(emailLog).set({ status: 'failed', attempts, lastError: text, nextAttemptAt: null, updatedAt: this.now() }).where(eq(emailLog.id, row.id));
          failed += 1;
          if (row.workspaceId && row.kind !== 'alert') await this.alertOwner(row.workspaceId, row.kind).catch(() => undefined);
        } else {
          await this.db
            .update(emailLog)
            .set({ attempts, lastError: text, nextAttemptAt: new Date(this.now().getTime() + nextDelayMs(attempts, text)), updatedAt: this.now() })
            .where(eq(emailLog.id, row.id));
          retried += 1;
        }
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
