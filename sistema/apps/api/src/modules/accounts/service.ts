import { and, asc, eq, or } from 'drizzle-orm';
import { endOfMonth, type Account, type accountInputSchema } from '@effinance/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../db/client';
import { accounts, transactions, type AccountRow } from '../../db/schema';
import { today } from '../../lib/clock';
import { ConflictError } from '../../lib/errors';
import { getAccountOrThrow } from '../common/ownership';
import { ensureMaterialized } from '../transactions/series';
import { accountMovements, type AccountMovementSums } from './balances';

type AccountInput = Omit<z.output<typeof accountInputSchema>, 'isDefault'> & { isDefault?: boolean };

export function toAccount(row: AccountRow, sums?: AccountMovementSums): Account {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    bank: row.bank,
    color: row.color,
    icon: row.icon,
    initialBalance: row.initialBalance,
    includeInTotal: row.includeInTotal,
    archived: row.archived,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    balance: row.initialBalance + (sums?.realized ?? 0),
    projectedBalance: row.initialBalance + (sums?.projected ?? 0),
  };
}

/** Accounts with current and end-of-month projected balances. */
export async function listAccountsWithBalances(
  db: DbExecutor,
  workspaceId: string,
  includeArchived = false,
): Promise<Account[]> {
  const now = today();
  const rows = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), includeArchived ? undefined : eq(accounts.archived, false)))
    .orderBy(asc(accounts.archived), asc(accounts.createdAt));
  const sums = await accountMovements(db, workspaceId, now, endOfMonth(now));
  return rows.map((r) => toAccount(r, sums.get(r.id)));
}

export async function listAccounts(db: DbExecutor, workspaceId: string, includeArchived = false) {
  await ensureMaterialized(db, workspaceId);
  return listAccountsWithBalances(db, workspaceId, includeArchived);
}

export async function getAccountWithBalance(db: DbExecutor, workspaceId: string, id: string): Promise<Account> {
  const row = await getAccountOrThrow(db, workspaceId, id);
  const now = today();
  const sums = await accountMovements(db, workspaceId, now, endOfMonth(now));
  return toAccount(row, sums.get(row.id));
}

/** The office's default account (not archived), or null. */
export async function defaultAccountId(db: DbExecutor, workspaceId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.isDefault, true), eq(accounts.archived, false)));
  return row?.id ?? null;
}

/** One default per office: marking an account unmarks the others; an archived account is never the default. */
async function withDefault(db: DbExecutor, workspaceId: string, input: AccountInput): Promise<AccountInput & { isDefault: boolean }> {
  const isDefault = Boolean(input.isDefault) && !input.archived;
  if (isDefault) await db.update(accounts).set({ isDefault: false }).where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.isDefault, true)));
  return { ...input, isDefault };
}

export async function createAccount(db: DbExecutor, workspaceId: string, input: AccountInput): Promise<Account> {
  const [row] = await db.insert(accounts).values({ workspaceId, ...(await withDefault(db, workspaceId, input)) }).returning();
  return toAccount(row!);
}

export async function updateAccount(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: AccountInput,
): Promise<Account> {
  await getAccountOrThrow(db, workspaceId, id);
  await db.update(accounts).set(await withDefault(db, workspaceId, input)).where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
  return getAccountWithBalance(db, workspaceId, id);
}

export async function deleteAccount(db: DbExecutor, workspaceId: string, id: string): Promise<void> {
  await getAccountOrThrow(db, workspaceId, id);
  const [used] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(or(eq(transactions.accountId, id), eq(transactions.toAccountId, id)))
    .limit(1);
  if (used) {
    throw new ConflictError('Esta conta possui lançamentos. Arquive-a em vez de excluir.');
  }
  await db.delete(accounts).where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
}
