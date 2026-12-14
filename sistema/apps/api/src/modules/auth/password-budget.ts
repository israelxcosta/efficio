// Per-account budget of wrong passwords in step-ups (any IP): 10 in 15 minutes, each failure recorded
// in the audit log. Shared by the step-up (step-up.ts) and the 2FA enrollment (mfa.ts), so no endpoint
// that checks the current password works as an unlimited password oracle (audit 13/12/2026). Browser-safe.

import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client';
import { auditLogs, type UserRow } from '../../db/schema';
import { withAttemptLock } from '../../lib/attempt-lock';
import { audit, type AuditContext } from '../../lib/audit';
import { TooManyRequestsError } from '../../lib/errors';
import { verifyPassword } from '../../lib/password';

export const REAUTH_FAILED_ACTION = 'auth.reauth_failed';
/** Wrong passwords in step-ups allowed per account within 15 minutes, whatever the source IP. */
export const REAUTH_MAX_FAILURES = 10;

async function assertPasswordAttemptsLeft(db: DbExecutor, userId: string): Promise<void> {
  const [row] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.userId, userId),
        eq(auditLogs.action, REAUTH_FAILED_ACTION),
        gt(auditLogs.createdAt, sql`now() - interval '15 minutes'`),
      ),
    );
  if ((row?.n ?? 0) >= REAUTH_MAX_FAILURES) {
    throw new TooManyRequestsError('Muitas tentativas de senha. Aguarde 15 minutos e tente novamente.');
  }
}

/** True when the password is right; 429 once the budget is spent. One check at a time per account. */
export async function verifyPasswordWithinBudget(
  db: DbExecutor,
  user: UserRow,
  password: string,
  ctx: AuditContext = {},
): Promise<boolean> {
  return withAttemptLock(db, `reauth:${user.id}`, async (tx) => {
    await assertPasswordAttemptsLeft(tx, user.id);
    if (await verifyPassword(password, user.passwordHash)) return true;
    await audit(tx, { ...ctx, action: REAUTH_FAILED_ACTION, userId: user.id });
    return false;
  });
}
