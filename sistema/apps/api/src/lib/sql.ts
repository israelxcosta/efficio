import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';

/** SUM that never returns null and comes back as a JS number (pg returns numeric as string). */
export function sumOf(expr: SQL | unknown) {
  return sql<number>`coalesce(sum(${expr}), 0)`.mapWith(Number);
}

export function countAll() {
  return sql<number>`count(*)`.mapWith(Number);
}

const ACCENTED = 'áàâãäåéèêëíìîïóòôõöúùûüçñýÁÀÂÃÄÅÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑÝ';
const PLAIN = 'aaaaaaeeeeiiiiooooouuuucnyAAAAAAEEEEIIIIOOOOOUUUUCNY';

/**
 * A text as an alphabetical sort key, without case or accents ("Ângela" sorts with "angela"). The
 * accents go before `lower`, which only folds ASCII under the C locale (and under PGlite).
 */
export function foldedText(expr: SQL | unknown) {
  return sql`lower(translate(${expr}, ${ACCENTED}, ${PLAIN}))`;
}

/** Escapes LIKE wildcards in user input. */
export function likePattern(term: string) {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return typeof value === 'number' ? value : Number(value);
}

/** Raw query rows: postgres-js returns an array, PGlite (browser demo) returns `{ rows }`. */
export async function executeRows<T>(db: DbExecutor, query: SQL): Promise<T[]> {
  const result: unknown = await db.execute(query);
  return Array.isArray(result) ? (result as T[]) : ((result as { rows?: T[] }).rows ?? []);
}

/**
 * Splits an id list for `IN (...)` filters: Postgres takes at most 65 535 bind parameters per
 * query, and lists that grow with the data (a statement, a long report) must stay far below it.
 */
export function inChunks<T>(values: readonly T[], size = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}
