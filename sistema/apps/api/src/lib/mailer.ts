// Outgoing e-mail. `console` logs the message (development), `memory` keeps it for tests, `webhook`
// POSTs it as JSON to an endpoint you control (e.g. a Lambda or an e-mail service integration), and
// `ses` sends through Amazon SES v2 (production on AWS; see mailer-ses.ts) and `smtp` through the
// office's mailbox (production on the VPS; see mailer-smtp.ts). Both live apart so the browser demo
// never bundles the AWS SDK or nodemailer.

import type { EmailKind } from '@effinance/shared';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** HTML version (deliveries); the text stays as the alternative for clients that show only text. */
  html?: string;
  /** Where the client's answer goes (deliveries: the office's e-mail, never the no-reply sender). */
  replyTo?: string;
  /** For the e-mail log (lib/mail-outbox.ts); never sent to the mail server. */
  meta?: MailMeta;
}

/** What the e-mail log needs to know about a message (lib/mail-outbox.ts). */
export interface MailMeta {
  kind: EmailKind;
  /** The office it belongs to; null for account e-mails (password reset, security notices). */
  workspaceId?: string | null;
  /** "task:<id>", "member:<id>": no names. */
  ref?: string | null;
  /** Queue and retry on failure instead of throwing (only when nobody waits for it on screen). */
  retry?: boolean;
}

/** A single plain address for Reply-To (no display name, no line breaks, no list): anything else is dropped. */
export function safeReplyTo(value: string | null | undefined): string | undefined {
  const v = value?.trim();
  return v && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(v) && v.length <= 254 ? v : undefined;
}

/** Header-safe single line (subjects may carry user-chosen names such as a workspace's). */
export function oneLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
}

export interface Mailer {
  readonly name: 'console' | 'memory' | 'webhook' | 'ses' | 'smtp';
  /** True when messages actually leave the server (links must not be returned in API responses). */
  readonly delivers: boolean;
  send(message: MailMessage): Promise<void>;
}

export class ConsoleMailer implements Mailer {
  readonly name = 'console' as const;
  readonly delivers = false;
  constructor(private readonly log: (msg: string) => void = (m) => console.info(m)) {}
  async send(message: MailMessage) {
    this.log(`[mail] para ${message.to}: ${message.subject}\n${message.text}`);
  }
}

export class MemoryMailer implements Mailer {
  readonly name = 'memory' as const;
  readonly delivers = false;
  readonly outbox: MailMessage[] = [];
  async send(message: MailMessage) {
    this.outbox.push(message);
  }
}

export class WebhookMailer implements Mailer {
  readonly name = 'webhook' as const;
  readonly delivers = true;
  constructor(
    private readonly url: string,
    private readonly secret: string | undefined,
    private readonly from: string,
  ) {}
  async send(message: MailMessage) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.secret ? { authorization: `Bearer ${this.secret}` } : {}),
      },
      body: JSON.stringify({ from: this.from, to: message.to, text: message.text, html: message.html, subject: oneLine(message.subject), replyTo: safeReplyTo(message.replyTo) }),
    });
    if (!res.ok) throw new Error(`Mail webhook respondeu ${res.status}`);
  }
}
