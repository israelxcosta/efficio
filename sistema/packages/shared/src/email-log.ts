// Outgoing e-mail log (owner, 03/12/2026): every e-mail the system sends is recorded — kind, recipient,
// subject, time and situation — so a failure never goes unnoticed. Kinds the system can send again on
// its own (the daily digest, the audit notice) are retried after 10 min, 30 min and 2 h (Gmail asks for
// at least 10 minutes after a quota error, 4.7.28); the ones a person is waiting for on screen (a
// delivery, an invite) fail at once and the screen says so. The owner sees the log in Configurações →
// E-mails, with the day's count against the account's daily limit (Google Workspace: 2.000 per day).

import { z } from 'zod';
import { idSchema, isoDateSchema } from './schemas';

export const EMAIL_KINDS = ['digest', 'delivery', 'invite', 'audit_retention', 'review', 'alert', 'security', 'other'] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

export const EMAIL_KIND_LABELS: Record<EmailKind, string> = {
  digest: 'Pendências diárias',
  delivery: 'Envio ao cliente',
  invite: 'Convite',
  audit_retention: 'Aviso de auditoria',
  review: 'Avaliação',
  alert: 'Alerta do sistema',
  security: 'Segurança da conta',
  other: 'Outro',
};

export const EMAIL_STATUSES = ['sending', 'sent', 'retrying', 'failed'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = {
  sending: 'Enviando',
  sent: 'Enviado',
  retrying: 'Tentando de novo',
  failed: 'Falhou',
};

/** Waits before the 1st, 2nd and 3rd new attempt (ms): 10 min, 30 min, 2 h. */
export const EMAIL_RETRY_DELAYS_MS = [10 * 60_000, 30 * 60_000, 2 * 60 * 60_000] as const;
/** The first send plus the retries. */
export const EMAIL_MAX_ATTEMPTS = 1 + EMAIL_RETRY_DELAYS_MS.length;
/** Google Workspace: 2.000 messages per day per account. */
export const EMAIL_DAILY_LIMIT_DEFAULT = 2000;
/** The day's counter turns amber from this share of the limit. */
export const EMAIL_DAILY_WARNING_SHARE = 0.8;
/** Rows kept (days); the content kept for a retry or a resend is dropped after EMAIL_PAYLOAD_DAYS. */
export const EMAIL_LOG_RETENTION_DAYS = 90;
export const EMAIL_PAYLOAD_DAYS = 7;

/** GET /workspaces/current/email-log. */
export const emailLogQuerySchema = z.object({
  status: z.enum(EMAIL_STATUSES).optional(),
  kind: z.enum(EMAIL_KINDS).optional(),
  /** YYYY-MM-DD (America/Sao_Paulo). */
  day: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type EmailLogQuery = z.input<typeof emailLogQuerySchema>;

export const emailLogParamsSchema = z.object({ id: idSchema });

export interface EmailLogEntry {
  id: string;
  kind: EmailKind;
  /** The address (decrypted), or masked when the e-mail belongs to no office (account security). */
  to: string;
  subject: string;
  status: EmailStatus;
  attempts: number;
  /** Why it failed (the mail server's answer, shortened). */
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  nextAttemptAt: string | null;
  /** "Reenviar" is offered: failed and its content is still kept (EMAIL_PAYLOAD_DAYS). */
  canResend: boolean;
}

export interface EmailLogSummary {
  /** Sent today for this office (America/Sao_Paulo calendar day). */
  sentToday: number;
  /**
   * The mail account (shared by every office of the server) passed EMAIL_DAILY_WARNING_SHARE of its
   * daily limit. Only a yes/no: the account's count would tell other offices' volume and whether a
   * password reset went out (audit 03/12/2026).
   */
  accountNearLimit: boolean;
  dailyLimit: number;
  /** Failed for good in the last 7 days (this office). */
  failedLast7Days: number;
  /** Waiting for a new attempt (this office). */
  retrying: number;
}

export interface EmailLogResponse {
  summary: EmailLogSummary;
  items: EmailLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}
