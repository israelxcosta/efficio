// Configurações › E-mails (owner, 03/12/2026): the office's outgoing e-mails with the day's count against
// the account's daily limit. Owner only (`members`); rows of other offices never appear. The day's count
// is this office's; the shared account shows only "near the limit" (audit 03/12/2026: the server's count
// told whether a password reset went out, i.e. whether an address has an account).

import { and, desc, eq, gte, sql, type SQL } from 'drizzle-orm';
import {
  dateInTimeZone,
  EMAIL_DAILY_LIMIT_DEFAULT,
  EMAIL_DAILY_WARNING_SHARE,
  TASK_TIME_ZONE,
  type EmailLogEntry,
  type EmailLogResponse,
  type emailLogQuerySchema,
} from '@effinance/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../db/client';
import { emailLog } from '../../db/schema';
import { getCipher } from '../../lib/crypto/keyring';

const TABLE = 'email_log';
const count = sql<number>`count(*)`.mapWith(Number);
const DAY = (column: SQL | typeof emailLog.createdAt | typeof emailLog.sentAt) => sql`(${column} at time zone ${TASK_TIME_ZONE})::date`;

export async function listEmailLog(
  db: DbExecutor,
  workspaceId: string,
  q: z.output<typeof emailLogQuerySchema>,
  options: { dailyLimit?: number; now?: Date } = {},
): Promise<EmailLogResponse> {
  const now = options.now ?? new Date();
  const today = dateInTimeZone(now, TASK_TIME_ZONE);
  const where = and(
    eq(emailLog.workspaceId, workspaceId),
    q.status ? eq(emailLog.status, q.status) : undefined,
    q.kind ? eq(emailLog.kind, q.kind) : undefined,
    q.day ? sql`${DAY(emailLog.createdAt)} = ${q.day}` : undefined,
  );
  const dailyLimit = options.dailyLimit ?? EMAIL_DAILY_LIMIT_DEFAULT;
  const [rows, [total], [sentToday], [account], [failed], [retrying]] = await Promise.all([
    db
      .select()
      .from(emailLog)
      .where(where)
      .orderBy(desc(emailLog.createdAt), desc(emailLog.id))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize),
    db.select({ n: count }).from(emailLog).where(where),
    db
      .select({ n: count })
      .from(emailLog)
      .where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.status, 'sent'), sql`${DAY(emailLog.sentAt)} = ${today}`)),
    db
      .select({ n: count })
      .from(emailLog)
      .where(and(eq(emailLog.status, 'sent'), gte(emailLog.sentAt, new Date(now.getTime() - 86_400_000)))),
    db
      .select({ n: count })
      .from(emailLog)
      .where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.status, 'failed'), gte(emailLog.updatedAt, new Date(now.getTime() - 7 * 86_400_000)))),
    db.select({ n: count }).from(emailLog).where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.status, 'retrying'))),
  ]);
  const cipher = await getCipher(workspaceId);
  const items: EmailLogEntry[] = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      kind: r.kind,
      to: (await cipher.decrypt(TABLE, 'recipient', r.recipient).catch(() => null)) ?? '—',
      subject: (await cipher.decrypt(TABLE, 'subject', r.subject).catch(() => null)) ?? '—',
      status: r.status,
      attempts: r.attempts,
      error: r.lastError,
      createdAt: r.createdAt.toISOString(),
      sentAt: r.sentAt?.toISOString() ?? null,
      nextAttemptAt: r.nextAttemptAt?.toISOString() ?? null,
      canResend: r.status === 'failed' && r.payload !== null,
    })),
  );
  return {
    summary: {
      sentToday: sentToday?.n ?? 0,
      accountNearLimit: (account?.n ?? 0) >= dailyLimit * EMAIL_DAILY_WARNING_SHARE,
      dailyLimit,
      failedLast7Days: failed?.n ?? 0,
      retrying: retrying?.n ?? 0,
    },
    items,
    total: total?.n ?? 0,
    page: q.page,
    pageSize: q.pageSize,
  };
}
