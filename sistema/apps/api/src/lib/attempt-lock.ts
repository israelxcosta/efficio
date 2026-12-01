// One attempt at a time per account (login password, 2FA code, step-up password). The count of recent
// failures, the check and the record of a new failure run in one transaction under a transaction-scoped
// advisory lock, so a burst of parallel guesses (a botnet, many IPs) cannot all read the same count and
// slip past the per-account budget (security audit 30/11/2026, A2). A second attempt while one is
// running gets 429 at once: nothing waits holding a database connection. Browser-safe (PGlite too).

import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import { TooManyRequestsError } from './errors';

export const PARALLEL_ATTEMPT_MESSAGE = 'Muitas tentativas ao mesmo tempo. Aguarde alguns segundos e tente novamente.';

/** Runs `fn` holding the lock of `key` (e.g. `login:<e-mail>`); throws 429 when another attempt holds it. */
export async function withAttemptLock<T>(db: DbExecutor, key: string, fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const result = await tx.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as ok`);
    // postgres-js returns the rows; PGlite returns { rows }.
    const rows = (Array.isArray(result) ? result : (result as unknown as { rows: unknown[] }).rows) as { ok: boolean }[];
    if (rows[0]?.ok !== true) throw new TooManyRequestsError(PARALLEL_ATTEMPT_MESSAGE);
    return fn(tx);
  });
}
