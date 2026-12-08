// Regression tests of the database security audit (migration 0004): catalog invariants (RLS,
// privileges, indexes), tenant integrity of foreign keys, domain checks, transaction-local tenant
// context, LGPD clean-up, encryption backfill bookkeeping and retention.

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq, ilike, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ACCOUNT_TYPES,
  BANK_ACCOUNT_KINDS,
  BANK_CONNECTION_STATUSES,
  CARD_BRANDS,
  CATEGORY_TYPES,
  FEE_ADJUSTMENT_INDEXES,
  FEE_ENTRY_KINDS,
  FREQUENCIES,
  IMPORT_FORMATS,
  LATE_FEE_KINDS,
  MEMBER_ROLES,
  OPEN_FINANCE_PROVIDERS,
  PAYMENT_METHODS,
  PLAN_CODES,
  RECURRENCE_KINDS,
  REGIME_GROUP_REGIMES,
  SUBSCRIPTION_STATUSES,
  TRANSACTION_ORIGINS,
  TRANSACTION_TYPES,
  TRANSFER_KINDS,
  WORKSPACE_KINDS,
} from '@effinance/shared';
import type { App } from '../src/app';
import { backfillEncryption, needsBackfill } from '../src/db/backfill';
import type { DbExecutor } from '../src/db/client';
import { purgeExpiredSecurityRows } from '../src/db/retention';
import {
  accounts,
  bankConnectionAccounts,
  bankConnections,
  categories,
  clientFees,
  contacts,
  creditCards,
  goalContributions,
  goals,
  importBatches,
  importTombstones,
  passwordResets,
  recurrences,
  sessions,
  transactions,
  users,
  workspaceInvites,
  workspaces,
  type RecurrenceTemplate,
} from '../src/db/schema';
import { executeRows, likePattern } from '../src/lib/sql';
import { TENANT_STATEMENT_TIMEOUT, withTenant } from '../src/lib/tenant';
import { API_ROLE, IDENTITY_GRANTS, IDENTITY_TABLES, TENANT_TABLES } from './db-roles';
import { admin, createTestApp, registerUser, resetDb } from './helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
});

interface PgFailure {
  code: string | undefined;
  message: string;
  detail: string | undefined;
}

/** Drizzle wraps the driver error; the Postgres error (code, detail) is in `cause`. */
async function pgFailure(promise: Promise<unknown>): Promise<PgFailure | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    const e = ((error as { cause?: unknown }).cause ?? error) as { code?: string; message: string; detail?: string };
    return { code: e.code, message: e.message, detail: e.detail };
  }
}

const rows = <T>(query: ReturnType<typeof sql>) => executeRows<T>(admin(), query);

const migrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../drizzle');

/** Applies a migration file again (they are re-runnable), statement by statement, as the owner. */
async function rerunMigration(file: string) {
  const source = await readFile(path.join(migrationsFolder, file), 'utf8');
  for (const statement of source.split('--> statement-breakpoint')) {
    if (statement.trim()) await admin().execute(sql.raw(statement));
  }
}

const TEMPLATE: RecurrenceTemplate = {
  type: 'expense',
  description: 'Aluguel',
  amount: 1000,
  accountId: null,
  creditCardId: null,
  categoryId: null,
  subcategoryId: null,
  contactId: null,
  paymentMethod: null,
  notes: null,
};

/** A workspace with one row of every referenced table, written with the owner connection. */
async function seedTenant(label: string) {
  const db = admin();
  const ws = randomUUID();
  await db.insert(workspaces).values({ id: ws, name: label, kind: 'personal' });
  const [account] = await db
    .insert(accounts)
    .values({ workspaceId: ws, name: `Conta ${label}`, type: 'checking', color: '#000000', icon: 'wallet' })
    .returning();
  const [category] = await db
    .insert(categories)
    .values({ workspaceId: ws, name: 'Casa', type: 'expense', icon: 'wallet', color: '#000000' })
    .returning();
  const [subcategory] = await db
    .insert(categories)
    .values({ workspaceId: ws, parentId: category!.id, name: 'Luz', type: 'expense', icon: 'wallet', color: '#000000' })
    .returning();
  const [card] = await db
    .insert(creditCards)
    .values({
      workspaceId: ws,
      name: 'Cartão',
      bank: 'nubank',
      brand: 'visa',
      limit: 100000,
      closingDay: 1,
      dueDay: 10,
      color: '#000000',
      defaultAccountId: account!.id,
    })
    .returning();
  const [contact] = await db.insert(contacts).values({ workspaceId: ws, name: `Contato ${label}` }).returning();
  const [client] = await db
    .insert(contacts)
    .values({ workspaceId: ws, kind: 'client', name: `Cliente ${label}`, taxRegime: 'simples_nacional', simplesAnnex: 'III', contractStartDate: '2025-01-10' })
    .returning();
  const [fee] = await db.insert(clientFees).values({ workspaceId: ws, clientId: client!.id, periodIndex: 0, startDate: '2026-01-01', endDate: '2026-12-31', amount: 90000 }).returning();
  const [goal] = await db
    .insert(goals)
    .values({ workspaceId: ws, name: 'Meta', targetAmount: 1000, icon: 'wallet', color: '#000000', accountId: account!.id })
    .returning();
  const [contribution] = await db
    .insert(goalContributions)
    .values({ workspaceId: ws, goalId: goal!.id, amount: 100, date: '2026-10-01' })
    .returning();
  const [series] = await db
    .insert(recurrences)
    .values({ workspaceId: ws, kind: 'fixed', frequency: 'monthly', startDate: '2026-10-01', template: TEMPLATE })
    .returning();
  const [connection] = await db
    .insert(bankConnections)
    .values({
      workspaceId: ws,
      provider: 'fake',
      providerItemId: `v1.item.${label}`,
      providerItemHash: `hash-${label}`,
      institutionName: 'Banco Simulado',
      status: 'active',
    })
    .returning();
  const [bankFeed, cardFeed] = await db
    .insert(bankConnectionAccounts)
    .values([
      { workspaceId: ws, connectionId: connection!.id, providerAccountId: 'v1.a.b', providerAccountHash: `acc-${label}`, kind: 'bank', name: 'Conta', linkedAccountId: account!.id },
      { workspaceId: ws, connectionId: connection!.id, providerAccountId: 'v1.c.d', providerAccountHash: `card-${label}`, kind: 'credit_card', name: 'Cartão', linkedCreditCardId: card!.id },
    ])
    .returning();
  const [batch] = await db
    .insert(importBatches)
    .values({ workspaceId: ws, origin: 'file', format: 'ofx', fileName: 'extrato.ofx', accountId: account!.id, connectionId: connection!.id, createdCount: 1 })
    .returning();
  const [tombstone] = await db
    .insert(importTombstones)
    .values({ workspaceId: ws, accountId: account!.id, externalId: `removed-${label}` })
    .returning();
  const [tx] = await db
    .insert(transactions)
    .values({
      workspaceId: ws,
      type: 'expense',
      description: 'Conta de luz',
      amount: 100,
      date: '2026-10-01',
      accountId: account!.id,
      categoryId: category!.id,
      subcategoryId: subcategory!.id,
      contactId: contact!.id,
      recurrenceId: series!.id,
      recurrenceKind: 'fixed',
      frequency: 'monthly',
      occurrenceIndex: 0,
      origin: 'file',
      importBatchId: batch!.id,
      externalId: `FITID-${label}`,
    })
    .returning();
  return {
    ws,
    account: account!.id,
    category: category!.id,
    subcategory: subcategory!.id,
    card: card!.id,
    contact: contact!.id,
    client: client!.id,
    fee: fee!.id,
    goal: goal!.id,
    contribution: contribution!.id,
    series: series!.id,
    tx: tx!.id,
    connection: connection!.id,
    bankFeed: bankFeed!.id,
    cardFeed: cardFeed!.id,
    batch: batch!.id,
    tombstone: tombstone!.id,
  };
}

async function countRows(table: string, workspaceId: string): Promise<number> {
  const [r] = await rows<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)} where workspace_id = ${workspaceId}`);
  return r!.n;
}

// ---------------------------------------------------------------------------
// Catalog invariants
// ---------------------------------------------------------------------------

describe('catalog: row level security and privileges', () => {
  it('every table is classified; every tenant table has ENABLE + FORCE RLS with USING and WITH CHECK', async () => {
    const tables = await rows<{ name: string; rls: boolean; force: boolean; has_ws: boolean }>(sql`
      select c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force,
             exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped) as has_ws
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')`);
    // A new table must be added to one of the lists (and, if it holds tenant data, get a policy).
    const known = new Set<string>([...TENANT_TABLES, ...IDENTITY_TABLES]);
    expect(tables.map((t) => t.name).filter((n) => !known.has(n))).toEqual([]);

    for (const name of TENANT_TABLES) {
      const t = tables.find((x) => x.name === name);
      expect(t, name).toMatchObject({ rls: true, force: true, has_ws: true });
      const all = await rows<{ name: string; cmd: string; permissive: boolean; qual: string; check: string; roles: string }>(sql`
        select polname as name, polcmd as cmd, polpermissive as permissive,
               pg_get_expr(polqual, polrelid) as qual, pg_get_expr(polwithcheck, polrelid) as check,
               (select string_agg(rolname, ',') from pg_roles where oid = any(polroles)) as roles
          from pg_policy where polrelid = ${`public.${name}`}::regclass`);
      // The one exception (migration 0025): the public onboarding page finds its link by the token's hash,
      // read-only, for the tenant role, only with the transaction setting that route alone sets — and,
      // since 0027, only while the link can be used (not revoked, not expired).
      const extra = all.filter((p) => p.name === 'onboarding_links_public_token' || p.name === 'task_deliveries_public_token');
      if (name === 'task_deliveries') {
        // The same for the delivery page (`/d/<token>`, migration 0034).
        expect(extra).toEqual([
          {
            name: 'task_deliveries_public_token',
            cmd: 'r',
            permissive: true,
            qual: "((token_hash = NULLIF(current_setting('app.delivery_token'::text, true), ''::text)) AND (revoked_at IS NULL) AND (expires_at > now()))",
            check: null,
            roles: 'effinance_app',
          },
        ]);
      }
      if (name === 'onboarding_links') {
        expect(extra).toEqual([
          {
            name: 'onboarding_links_public_token',
            cmd: 'r',
            permissive: true,
            qual: "((token_hash = NULLIF(current_setting('app.onboarding_token'::text, true), ''::text)) AND (revoked_at IS NULL) AND (expires_at > now()))",
            check: null,
            roles: 'effinance_app',
          },
        ]);
      }
      const policies = all.filter((p) => !extra.includes(p));
      expect(policies, name).toHaveLength(1);
      const [p] = policies;
      expect(p!.cmd).toBe('*');
      expect(p!.permissive).toBe(true);
      for (const expr of [p!.qual, p!.check]) {
        // Missing/empty setting → NULL → no row (fail closed); never a coalesce to "any".
        expect(expr).toContain("workspace_id = (NULLIF(current_setting('app.workspace_id'::text, true), ''::text))::uuid");
      }
    }
  });

  it('effinance_app: RLS-bound, owns nothing, plain DML on financial tables only', async () => {
    const [role] = await rows<Record<string, boolean>>(sql`
      select rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb, rolreplication,
             exists (select 1 from pg_auth_members m where m.member = r.oid) as member_of_other,
             exists (select 1 from pg_class c where c.relowner = r.oid) as owns_relations
        from pg_roles r where rolname = 'effinance_app'`);
    expect(role).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcanlogin: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
      member_of_other: false,
      owns_relations: false,
    });

    const privileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
    const grants = await rows<{ table_name: string; privilege_type: string }>(sql`
      select table_name, privilege_type from information_schema.role_table_grants
       where grantee = 'effinance_app' and table_schema = 'public'`);
    for (const table of [...TENANT_TABLES, ...IDENTITY_TABLES]) {
      const got = grants.filter((g) => g.table_name === table).map((g) => g.privilege_type).sort();
      const want = (TENANT_TABLES as readonly string[]).includes(table) ? ['DELETE', 'INSERT', 'SELECT', 'UPDATE'] : [];
      expect(got, table).toEqual(want);
    }
    expect(grants.every((g) => privileges.includes(g.privilege_type))).toBe(true);
  });

  it('API login: no superuser/bypass/inherit, nothing on financial tables, least privilege elsewhere', async () => {
    const [role] = await rows<Record<string, boolean>>(sql`
      select rolsuper, rolbypassrls, rolinherit, rolcreaterole, rolcreatedb from pg_roles where rolname = ${API_ROLE}`);
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false });

    const all = ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger'] as const;
    for (const table of [...TENANT_TABLES, ...IDENTITY_TABLES]) {
      const allowed: readonly string[] = (IDENTITY_GRANTS as Record<string, readonly string[]>)[table] ?? [];
      for (const privilege of all) {
        const [r] = await rows<{ ok: boolean }>(sql`select has_table_privilege(${API_ROLE}, ${`public.${table}`}, ${privilege}) as ok`);
        expect(r!.ok, `${privilege} on ${table}`).toBe(allowed.includes(privilege));
      }
    }
    // Append-only audit trail, enforced by the database.
    const failure = await pgFailure(app.db.execute(sql`delete from audit_logs`));
    expect(failure?.message).toMatch(/permission denied for table audit_logs/);

    const [db] = await rows<{ temp: boolean; create: boolean; migrations: boolean }>(sql`
      select has_database_privilege(${API_ROLE}, current_database(), 'TEMP') as temp,
             has_schema_privilege(${API_ROLE}, 'public', 'CREATE') as create,
             has_schema_privilege(${API_ROLE}, 'drizzle', 'USAGE') as migrations`);
    expect(db).toEqual({ temp: false, create: false, migrations: false });
  });

  it('no SECURITY DEFINER function; every function in public pins search_path and is not executable by PUBLIC', async () => {
    const fns = await rows<{ name: string; definer: boolean; config: string[] | null; public_exec: boolean }>(sql`
      select p.proname as name, p.prosecdef as definer, p.proconfig as config,
             has_function_privilege('public', p.oid, 'EXECUTE') as public_exec
        from pg_proc p where p.pronamespace = 'public'::regnamespace`);
    expect(fns.length).toBeGreaterThan(0);
    for (const f of fns) {
      expect(f.definer, f.name).toBe(false);
      expect(f.config?.some((c) => c.startsWith('search_path=')), f.name).toBe(true);
      expect(f.public_exec, f.name).toBe(false);
    }
  });

  it('every foreign key is backed by an index (deletes never scan tables shared by every tenant)', async () => {
    const missing = await rows<{ name: string }>(sql`
      select c.conname as name from pg_constraint c
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace
         and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = any (c.conkey))`);
    expect(missing).toEqual([]);
    const [sub] = await rows<{ ok: boolean }>(sql`select to_regclass('public.transactions_subcategory_idx') is not null as ok`);
    expect(sub!.ok).toBe(true);
  });

  it('CHECK lists match the shared contract (a new enum value needs a migration)', async () => {
    const defs = await rows<{ name: string; def: string }>(sql`
      select conname as name, pg_get_constraintdef(oid) as def from pg_constraint
       where contype = 'c' and connamespace = 'public'::regnamespace`);
    const values = (name: string) => {
      const def = defs.find((d) => d.name === name)?.def;
      expect(def, name).toBeDefined();
      return [...def!.matchAll(/'([^']*)'::text/g)].map((m) => m[1]).sort();
    };
    const sorted = (list: readonly string[]) => [...list].sort();
    expect(values('accounts_type_chk')).toEqual(sorted(ACCOUNT_TYPES));
    expect(values('credit_cards_brand_chk')).toEqual(sorted(CARD_BRANDS));
    expect(values('categories_type_chk')).toEqual(sorted(CATEGORY_TYPES));
    expect(values('transactions_type_chk')).toEqual(sorted(TRANSACTION_TYPES));
    expect(values('transactions_recurrence_kind_chk')).toEqual(sorted(RECURRENCE_KINDS));
    expect(values('recurrences_kind_chk')).toEqual(sorted(RECURRENCE_KINDS.filter((k) => k !== 'single')));
    expect(values('transactions_frequency_chk')).toEqual(sorted(FREQUENCIES));
    expect(values('recurrences_frequency_chk')).toEqual(sorted(FREQUENCIES));
    expect(values('transactions_payment_method_chk')).toEqual(sorted(PAYMENT_METHODS));
    expect(values('transactions_transfer_kind_chk')).toEqual(sorted(TRANSFER_KINDS));
    expect(values('subscriptions_status_chk')).toEqual(sorted(SUBSCRIPTION_STATUSES));
    expect(values('subscriptions_plan_code_chk')).toEqual(sorted(PLAN_CODES));
    expect(values('workspaces_kind_chk')).toEqual(sorted(WORKSPACE_KINDS));
    expect(values('workspace_members_role_chk')).toEqual(sorted(MEMBER_ROLES));
    expect(values('workspace_invites_role_chk')).toEqual(sorted(MEMBER_ROLES.filter((r) => r !== 'owner')));
    // Migration 0005.
    expect(values('transactions_origin_chk')).toEqual(sorted(TRANSACTION_ORIGINS));
    expect(values('import_batches_origin_chk')).toEqual(sorted(TRANSACTION_ORIGINS.filter((o) => o !== 'manual')));
    expect(values('import_batches_format_chk')).toEqual(sorted(IMPORT_FORMATS));
    expect(values('bank_connections_provider_chk')).toEqual(sorted(OPEN_FINANCE_PROVIDERS));
    expect(values('open_finance_events_provider_chk')).toEqual(sorted(OPEN_FINANCE_PROVIDERS));
    expect(values('bank_connections_status_chk')).toEqual(sorted(BANK_CONNECTION_STATUSES));
    expect(values('bank_connection_accounts_kind_chk')).toEqual(sorted(BANK_ACCOUNT_KINDS));
    expect(values('bank_connection_accounts_card_brand_chk')).toEqual(sorted(CARD_BRANDS));
    // Migrations 0008 and 0009.
    expect(values('transactions_late_fee_kind_chk')).toEqual(sorted(LATE_FEE_KINDS));
    expect(values('transactions_fee_kind_chk')).toEqual(sorted(FEE_ENTRY_KINDS));
    // Migration 0021.
    expect(values('fee_adjustments_chosen_index_chk')).toEqual(sorted(FEE_ADJUSTMENT_INDEXES));
    // Migration 0023.
    expect(values('regime_group_exclusions_regime_chk')).toEqual(sorted(REGIME_GROUP_REGIMES));
  });

  it('late fees and generated fee rows keep their shape (CHECKs of 0008/0009)', async () => {
    const a = await seedTenant('A');
    const base = { workspaceId: a.ws, type: 'income' as const, description: 'x', amount: 100, date: '2026-10-01' };
    const fee = { ...base, feeKind: 'fee' as const, feeCompetence: '2026-09' };
    const broken: [string, Record<string, unknown>][] = [
      ['late fee without kind', { ...base, lateFeeOf: a.tx }],
      ['kind without competence', { ...base, feeKind: 'fee' }],
      ['competence without kind', { ...base, feeCompetence: '2026-09' }],
      ['bad competence', { ...fee, feeCompetence: '2026-13' }],
      ['generated expense', { ...fee, type: 'expense' }],
      ['fee pointing to a fee', { ...fee, feeOf: a.tx }],
      ['fee with headcount', { ...fee, employees: 3 }],
      ['employee charge without fee', { ...fee, feeKind: 'employees', employees: 3 }],
      ['employee charge without headcount', { ...fee, feeKind: 'employees', feeOf: a.tx }],
      ['zero employees', { ...fee, feeKind: 'employees', feeOf: a.tx, employees: 0 }],
    ];
    for (const [label, values] of broken) {
      const failure = await pgFailure(admin().insert(transactions).values(values as typeof transactions.$inferInsert));
      expect(failure?.code, label).toBe('23514');
    }
    // A client is billed once per competence.
    await admin().insert(transactions).values({ ...fee, contactId: a.client });
    expect((await pgFailure(admin().insert(transactions).values({ ...fee, contactId: a.client })))?.code).toBe('23505');
  });
});

// ---------------------------------------------------------------------------
// Tenant context
// ---------------------------------------------------------------------------

describe('tenant context', () => {
  it('fails closed with an empty setting and errors on a malformed one', async () => {
    const a = await seedTenant('A');
    const run = (value: string) =>
      app.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('role', 'effinance_app', true), set_config('app.workspace_id', ${value}, true)`);
        return executeRows<{ n: number }>(tx, sql`select count(*)::int as n from accounts`);
      });
    expect((await run(''))[0]!.n).toBe(0);
    expect((await run(a.ws))[0]!.n).toBe(1);
    expect((await pgFailure(run(`${a.ws}' or 'x' = 'x`)))?.code).toBe('22P02');
    // withTenant refuses anything that is not a uuid before touching the database.
    for (const bad of ['', 'not-a-uuid', `${a.ws}' or 1=1 --`, undefined as unknown as string]) {
      await expect(withTenant(app.db, bad, async () => 1)).rejects.toThrow(/invalid workspace id/);
    }
  });

  it('role and workspace are transaction-local: nothing leaks to the next user of the connection', async () => {
    const a = await seedTenant('A');
    // One connection only, so the checks below run on the very connection the tenant used.
    const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const db = drizzle(client) as unknown as DbExecutor;
    const context = () =>
      executeRows<{ who: string; ws: string | null; timeout: string }>(
        db,
        sql`select current_user as who, nullif(current_setting('app.workspace_id', true), '') as ws,
                   current_setting('statement_timeout') as timeout`,
      );
    try {
      const [outside] = await context();
      const inside = await withTenant(db, a.ws, (tx) => executeRows<{ who: string; ws: string; timeout: string }>(tx, sql`
        select current_user as who, current_setting('app.workspace_id', true) as ws, current_setting('statement_timeout') as timeout`));
      expect(inside[0]).toEqual({ who: 'effinance_app', ws: a.ws, timeout: TENANT_STATEMENT_TIMEOUT });
      expect((await context())[0]).toEqual({ who: API_ROLE, ws: null, timeout: outside!.timeout });
      expect(outside!.timeout).not.toBe(TENANT_STATEMENT_TIMEOUT);

      await expect(
        withTenant(db, a.ws, async (tx) => {
          await tx.execute(sql`select 1`);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect((await context())[0]).toEqual({ who: API_ROLE, ws: null, timeout: outside!.timeout });
      // Outside a tenant transaction the login role sees no financial table at all.
      expect((await pgFailure(db.execute(sql`select 1 from transactions limit 1`)))?.message).toMatch(/permission denied/);
    } finally {
      await client.end({ timeout: 5 });
    }
  });

  it('LIKE wildcards typed by the user are matched literally', async () => {
    const a = await seedTenant('A');
    await admin().insert(transactions).values([
      { workspaceId: a.ws, type: 'expense', description: '100% garantido', amount: 1, date: '2026-10-02' },
      { workspaceId: a.ws, type: 'expense', description: 'conta_luz', amount: 1, date: '2026-10-02' },
    ]);
    const search = (term: string) =>
      withTenant(app.db, a.ws, (tx) =>
        tx.select({ d: transactions.description }).from(transactions).where(ilike(transactions.description, likePattern(term))),
      );
    expect((await search('%')).map((r) => r.d)).toEqual(['100% garantido']);
    expect((await search('_')).map((r) => r.d)).toEqual(['conta_luz']);
  });
});

// ---------------------------------------------------------------------------
// Tenant integrity of references
// ---------------------------------------------------------------------------

describe('foreign keys never cross workspaces', () => {
  it('a tenant cannot reference rows of another workspace, and cannot tell whether an id exists', async () => {
    const a = await seedTenant('A');
    const b = await seedTenant('B');
    const base = { workspaceId: b.ws, type: 'expense' as const, description: 'x', amount: 100, date: '2026-10-01' };

    const attempts: [string, (tx: DbExecutor, id: string) => Promise<unknown>, string][] = [
      ['transactions.account_id', (tx, id) => tx.insert(transactions).values({ ...base, accountId: id }), a.account],
      ['transactions.to_account_id', (tx, id) => tx.insert(transactions).values({ ...base, type: 'transfer', toAccountId: id }), a.account],
      ['transactions.credit_card_id', (tx, id) => tx.insert(transactions).values({ ...base, creditCardId: id }), a.card],
      ['transactions.category_id', (tx, id) => tx.insert(transactions).values({ ...base, categoryId: id }), a.category],
      ['transactions.subcategory_id', (tx, id) => tx.insert(transactions).values({ ...base, subcategoryId: id }), a.subcategory],
      ['transactions.contact_id', (tx, id) => tx.insert(transactions).values({ ...base, contactId: id }), a.contact],
      ['transactions.recurrence_id', (tx, id) => tx.insert(transactions).values({ ...base, recurrenceId: id, occurrenceIndex: 9 }), a.series],
      [
        'goal_contributions.goal_id',
        (tx, id) => tx.insert(goalContributions).values({ workspaceId: b.ws, goalId: id, amount: 5, date: '2026-10-01' }),
        a.goal,
      ],
      [
        'categories.parent_id',
        (tx, id) =>
          tx.insert(categories).values({ workspaceId: b.ws, parentId: id, name: 'Intrusa', type: 'expense', icon: 'wallet', color: '#000000' }),
        a.category,
      ],
      [
        'credit_cards.default_account_id',
        (tx, id) =>
          tx.update(creditCards).set({ defaultAccountId: id }).where(eq(creditCards.id, b.card)),
        a.account,
      ],
      ['goals.account_id', (tx, id) => tx.update(goals).set({ accountId: id }).where(eq(goals.id, b.goal)), a.account],
      // Migration 0005: imports and Open Finance.
      ['transactions.import_batch_id', (tx, id) => tx.insert(transactions).values({ ...base, origin: 'file', importBatchId: id }), a.batch],
      ...(['accountId', 'creditCardId', 'connectionId'] as const).map(
        (column): [string, (tx: DbExecutor, id: string) => Promise<unknown>, string] => [
          `import_batches.${column}`,
          (tx, id) => tx.insert(importBatches).values({ workspaceId: b.ws, origin: 'file', format: 'csv', fileName: 'x.csv', [column]: id }),
          column === 'accountId' ? a.account : column === 'creditCardId' ? a.card : a.connection,
        ],
      ),
      // Migration 0007: client fees.
      [
        'client_fees.client_id',
        (tx, id) => tx.insert(clientFees).values({ workspaceId: b.ws, clientId: id, periodIndex: 5, startDate: '2026-01-01', endDate: '2026-12-31', amount: 100 }),
        a.client,
      ],
      [
        'import_tombstones.account_id',
        (tx, id) => tx.insert(importTombstones).values({ workspaceId: b.ws, accountId: id, externalId: randomUUID() }),
        a.account,
      ],
      [
        'import_tombstones.credit_card_id',
        (tx, id) => tx.insert(importTombstones).values({ workspaceId: b.ws, creditCardId: id, externalId: randomUUID() }),
        a.card,
      ],
      [
        'bank_connection_accounts.connection_id',
        (tx, id) =>
          tx.insert(bankConnectionAccounts).values({ workspaceId: b.ws, connectionId: id, providerAccountId: 'x', providerAccountHash: randomUUID(), kind: 'bank', name: 'x' }),
        a.connection,
      ],
      [
        'bank_connection_accounts.linked_account_id',
        (tx, id) => tx.update(bankConnectionAccounts).set({ linkedAccountId: id }).where(eq(bankConnectionAccounts.id, b.bankFeed)),
        a.account,
      ],
      [
        'bank_connection_accounts.linked_credit_card_id',
        (tx, id) => tx.update(bankConnectionAccounts).set({ linkedCreditCardId: id }).where(eq(bankConnectionAccounts.id, b.cardFeed)),
        a.card,
      ],
      // Migrations 0008 and 0009: self references (late fee, employee charge).
      [
        'transactions.late_fee_of',
        (tx, id) => tx.insert(transactions).values({ ...base, type: 'income', lateFeeOf: id, lateFeeKind: 'interest' }),
        a.tx,
      ],
      [
        'transactions.fee_of',
        (tx, id) =>
          tx.insert(transactions).values({ ...base, type: 'income', feeKind: 'employees', feeCompetence: '2026-09', feeOf: id, employees: 2 }),
        a.tx,
      ],
      // Re-pointing an existing row is blocked as well.
      ['transactions.account_id (update)', (tx, id) => tx.update(transactions).set({ accountId: id }).where(eq(transactions.id, b.tx)), a.account],
    ];

    for (const [label, attempt, foreignId] of attempts) {
      const crossTenant = await pgFailure(withTenant(app.db, b.ws, (tx) => attempt(tx, foreignId)));
      expect(crossTenant?.code, label).toBe('23503');
      // Same answer as for an id that exists nowhere: no existence oracle.
      const unknown = await pgFailure(withTenant(app.db, b.ws, (tx) => attempt(tx, randomUUID())));
      expect(unknown, label).toEqual(crossTenant);
      expect(crossTenant?.detail ?? '', label).not.toContain(foreignId);
    }
    // The other tenant's rows are untouched.
    for (const table of ['transactions', 'goal_contributions', 'categories']) {
      expect(await countRows(table, a.ws)).toBe(table === 'categories' ? 2 : 1);
    }
  });

  it('ON DELETE stays inside the tenant: SET NULL clears only the reference, CASCADE never reaches others', async () => {
    const a = await seedTenant('A');
    const b = await seedTenant('B');
    const before = await Promise.all(TENANT_TABLES.map((t) => countRows(t, b.ws)));

    await withTenant(app.db, a.ws, async (tx) => {
      await tx.delete(contacts).where(eq(contacts.id, a.contact));
      await tx.delete(contacts).where(eq(contacts.id, a.client));
      await tx.delete(recurrences).where(eq(recurrences.id, a.series));
      await tx.delete(goals).where(eq(goals.id, a.goal));
    });
    const [txRow] = await admin().select().from(transactions).where(eq(transactions.id, a.tx));
    expect(txRow).toMatchObject({ workspaceId: a.ws, contactId: null, recurrenceId: null, accountId: a.account });
    expect(await countRows('goal_contributions', a.ws)).toBe(0);
    expect(await countRows('client_fees', a.ws)).toBe(0); // fees go with the client

    // The account is still used by a transaction: deleting it is refused (inside the tenant only).
    expect((await pgFailure(withTenant(app.db, a.ws, (tx) => tx.delete(accounts).where(eq(accounts.id, a.account)))))?.code).toBe('23503');
    await withTenant(app.db, a.ws, async (tx) => {
      await tx.delete(transactions).where(eq(transactions.id, a.tx));
      await tx.delete(accounts).where(eq(accounts.id, a.account));
      await tx.delete(categories).where(eq(categories.id, a.category));
    });
    const [card] = await admin().select().from(creditCards).where(eq(creditCards.id, a.card));
    expect(card).toMatchObject({ workspaceId: a.ws, defaultAccountId: null });
    expect(await countRows('categories', a.ws)).toBe(0); // subcategory cascaded
    // Imports keep their history; feeds stop pointing at the deleted account.
    const [batch] = await admin().select().from(importBatches).where(eq(importBatches.id, a.batch));
    expect(batch).toMatchObject({ workspaceId: a.ws, accountId: null, connectionId: a.connection });
    const [feed] = await admin().select().from(bankConnectionAccounts).where(eq(bankConnectionAccounts.id, a.bankFeed));
    expect(feed).toMatchObject({ workspaceId: a.ws, linkedAccountId: null });
    // Tombstones belong to the destination account.
    expect(await countRows('import_tombstones', a.ws)).toBe(0);

    // Revoking a connection removes its feeds and keeps the batches (without the connection).
    await withTenant(app.db, a.ws, (tx) => tx.delete(bankConnections).where(eq(bankConnections.id, a.connection)));
    expect(await countRows('bank_connection_accounts', a.ws)).toBe(0);
    expect((await admin().select().from(importBatches).where(eq(importBatches.id, a.batch)))[0]).toMatchObject({ connectionId: null });

    expect(await Promise.all(TENANT_TABLES.map((t) => countRows(t, b.ws)))).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Domain checks and uniqueness
// ---------------------------------------------------------------------------

describe('domain checks', () => {
  it('rejects values outside the contract, negative/zero money and ownership through invites', async () => {
    const a = await seedTenant('A');
    const exec = (q: ReturnType<typeof sql>) => pgFailure(admin().execute(q));
    const checks: [string, ReturnType<typeof sql>][] = [
      ['account type', sql`update accounts set type = 'crypto' where id = ${a.account}`],
      ['card limit', sql`update credit_cards set "limit" = -1 where id = ${a.card}`],
      ['card brand', sql`update credit_cards set brand = 'bogus' where id = ${a.card}`],
      ['goal target', sql`update goals set target_amount = 0 where id = ${a.goal}`],
      ['contribution', sql`update goal_contributions set amount = 0 where id = ${a.contribution}`],
      ['payment method', sql`update transactions set payment_method = 'barter' where id = ${a.tx}`],
      ['transfer kind', sql`update transactions set transfer_kind = 'bogus' where id = ${a.tx}`],
      ['invoice month', sql`update transactions set invoice_month = '2026-13' where id = ${a.tx}`],
      ['frequency', sql`update transactions set frequency = 'daily' where id = ${a.tx}`],
      ['installments', sql`update transactions set installment_number = 0 where id = ${a.tx}`],
      ['series kind', sql`update recurrences set kind = 'single' where id = ${a.series}`],
      ['series counters', sql`update recurrences set next_index = -1 where id = ${a.series}`],
      ['subscription status', sql`insert into subscriptions (workspace_id, status) values (${a.ws}, 'free_forever')`],
      [
        'subscription plan',
        sql`insert into subscriptions (workspace_id, status, plan_code) values (${a.ws}, 'active', 'enterprise_unlimited')`,
      ],
      ['transaction origin', sql`update transactions set origin = 'scraped' where id = ${a.tx}`],
      ['manual row with an external id', sql`update transactions set origin = 'manual' where id = ${a.tx}`],
      ['external id size', sql`update transactions set external_id = ${'x'.repeat(201)} where id = ${a.tx}`],
      ['batch origin', sql`update import_batches set origin = 'manual' where id = ${a.batch}`],
      ['file batch without format', sql`update import_batches set format = null where id = ${a.batch}`],
      ['batch counts', sql`update import_batches set created_count = -1 where id = ${a.batch}`],
      ['batch with account and card', sql`update import_batches set credit_card_id = ${a.card} where id = ${a.batch}`],
      ['connection status', sql`update bank_connections set status = 'happy' where id = ${a.connection}`],
      ['connection provider', sql`update bank_connections set provider = 'belvo' where id = ${a.connection}`],
      ['institution image over http', sql`update bank_connections set institution_image_url = 'javascript:alert(1)' where id = ${a.connection}`],
      ['bank feed linked to a card', sql`update bank_connection_accounts set linked_credit_card_id = ${a.card} where id = ${a.bankFeed}`],
      ['feed kind', sql`update bank_connection_accounts set kind = 'loan' where id = ${a.bankFeed}`],
      ['event provider', sql`insert into open_finance_events (provider, event_id, event_type) values ('belvo', 'e1', 'item/updated')`],
      ['event id size', sql`insert into open_finance_events (provider, event_id, event_type) values ('pluggy', ${'e'.repeat(201)}, 'item/updated')`],
      ['platform key name', sql`insert into platform_keys (name, wrapped_key) values ('Bad Name!', 'x')`],
      ['tombstone without destination', sql`update import_tombstones set account_id = null where id = ${a.tombstone}`],
      ['tombstone with two destinations', sql`update import_tombstones set credit_card_id = ${a.card} where id = ${a.tombstone}`],
      // Migration 0007: clients and fees.
      ['contact kind', sql`update contacts set kind = 'partner' where id = ${a.contact}`],
      ['tax regime', sql`update contacts set tax_regime = 'flat_tax' where id = ${a.client}`],
      ['client without regime', sql`update contacts set tax_regime = null where id = ${a.client}`],
      ['client without contract start', sql`update contacts set contract_start_date = null where id = ${a.client}`],
      ['annex outside the Simples', sql`update contacts set tax_regime = 'real_profit' where id = ${a.client}`],
      ['simples annex', sql`update contacts set simples_annex = 'VI' where id = ${a.client}`],
      ['inactive without reason', sql`update contacts set status = 'inactive', inactivated_at = '2026-01-01' where id = ${a.client}`],
      ['reason while active', sql`update contacts set inactivated_at = '2026-01-01', inactivation_reason = 'contract_end' where id = ${a.client}`],
      ['inactivation reason', sql`update contacts set status = 'inactive', inactivated_at = '2026-01-01', inactivation_reason = 'moved' where id = ${a.client}`],
      ['fee amount', sql`update client_fees set amount = 0 where id = ${a.fee}`],
      ['employee fee', sql`update client_fees set employee_fee = -1 where id = ${a.fee}`],
      ['fee period', sql`update client_fees set period_index = -1 where id = ${a.fee}`],
      [
        'invite as owner',
        sql`insert into workspace_invites (workspace_id, email, role, token_hash, expires_at)
            values (${a.ws}, 'x@teste.com', 'owner', 'h-owner', now() + interval '1 day')`,
      ],
    ];
    for (const [label, q] of checks) expect((await exec(q))?.code, label).toBe('23514');
  });

  it('one owner per workspace and one pending invite per e-mail', async () => {
    const a = await seedTenant('A');
    const [u1, u2] = await admin()
      .insert(users)
      .values([
        { name: 'U1', email: 'u1@teste.com', passwordHash: 'x' },
        { name: 'U2', email: 'u2@teste.com', passwordHash: 'x' },
      ])
      .returning();
    await admin().execute(sql`insert into workspace_members (workspace_id, user_id, role) values (${a.ws}, ${u1!.id}, 'owner')`);
    const second = await pgFailure(
      admin().execute(sql`insert into workspace_members (workspace_id, user_id, role) values (${a.ws}, ${u2!.id}, 'owner')`),
    );
    expect(second?.code).toBe('23505');

    const invite = (email: string, hash: string) =>
      admin().execute(sql`insert into workspace_invites (workspace_id, email, role, token_hash, expires_at)
                          values (${a.ws}, ${email}, 'viewer', ${hash}, now() + interval '7 days')`);
    await invite('fulano@teste.com', 'h1');
    expect((await pgFailure(invite('Fulano@Teste.com', 'h2')))?.code).toBe('23505');
    await admin().execute(sql`update workspace_invites set accepted_at = now() where token_hash = 'h1'`);
    await invite('fulano@teste.com', 'h3'); // accepted invites do not block a new one
  });
});

// ---------------------------------------------------------------------------
// LGPD, encryption backfill and retention
// ---------------------------------------------------------------------------

describe('data protection', () => {
  it('deleting an account removes the invites addressed to its e-mail (with the API privileges)', async () => {
    const a = await seedTenant('A');
    const [user] = await admin().insert(users).values({ name: 'Convidada', email: 'convidada@teste.com', passwordHash: 'x' }).returning();
    await admin().execute(sql`insert into workspace_invites (workspace_id, email, role, token_hash, expires_at) values
      (${a.ws}, 'CONVIDADA@teste.com', 'viewer', 'h-a', now() + interval '7 days'),
      (${a.ws}, 'outra@teste.com', 'viewer', 'h-b', now() + interval '7 days')`);

    await app.db.delete(users).where(eq(users.id, user!.id));
    const left = await rows<{ email: string }>(sql`select email from workspace_invites order by email`);
    expect(left).toEqual([{ email: 'outra@teste.com' }]);
  });

  it('the backfill re-checks workspaces that already have a key but were never verified', async () => {
    const alice = await registerUser(app, 'Alice');
    const ws = (await alice.get('/auth/me')).body.workspace.id as string;
    // Workspaces created by the API are born encrypted.
    expect(await needsBackfill(app.db)).toBe(false);

    // A legacy row (written before field encryption) in a workspace whose key exists already. Since 0027
    // the database refuses clear notes: the row is written as before that migration (its CHECK dropped),
    // then 0027 is re-run (NOT VALID over the clear text) and validated once the backfill is done.
    await admin().execute(sql.raw('alter table transactions drop constraint transactions_notes_chk'));
    let restored = false;
    try {
      const [legacy] = await admin()
        .insert(transactions)
        .values({ workspaceId: ws, type: 'expense', description: 'Legado', amount: 100, date: '2026-10-01', notes: 'segredo antigo' })
        .returning();
      await rerunMigration('0027_encrypted_notes_public_token.sql');
      restored = true;
      await admin().update(workspaces).set({ encryptionBackfilledAt: null }).where(eq(workspaces.id, ws));
      expect(await needsBackfill(app.db)).toBe(true);

      const result = await backfillEncryption(app.db);
      expect(result).toEqual({ workspaces: 1, rows: 1 });
      const [stored] = await rows<{ notes: string }>(sql`select notes from transactions where id = ${legacy!.id}`);
      expect(stored!.notes).toMatch(/^v1\./);
      expect(await needsBackfill(app.db)).toBe(false);
      await admin().execute(sql.raw('alter table transactions validate constraint transactions_notes_chk'));
      expect((await alice.get(`/transactions/${legacy!.id}`)).body.notes).toBe('segredo antigo');
    } finally {
      if (!restored) await rerunMigration('0027_encrypted_notes_public_token.sql');
    }
  });

  it('the retention purge removes expired sessions, used/expired reset links and stale invites only', async () => {
    const a = await seedTenant('A');
    const [user] = await admin().insert(users).values({ name: 'U', email: 'u@teste.com', passwordHash: 'x' }).returning();
    const now = new Date('2026-10-20T12:00:00Z');
    const day = 86_400_000;
    const at = (days: number) => new Date(now.getTime() + days * day);
    const session = (hash: string, expiresAt: Date) => ({
      familyId: randomUUID(),
      userId: user!.id,
      tokenHash: hash,
      sessionStartedAt: at(-40),
      expiresAt,
    });
    await admin().insert(sessions).values([session('s-expired', at(-1)), session('s-live', at(10))]);
    await admin().insert(passwordResets).values([
      { userId: user!.id, tokenHash: 'r-used', expiresAt: at(1), usedAt: at(-1) },
      { userId: user!.id, tokenHash: 'r-expired', expiresAt: at(-1) },
      { userId: user!.id, tokenHash: 'r-live', expiresAt: at(1) },
    ]);
    await admin().insert(workspaceInvites).values([
      { workspaceId: a.ws, email: 'velho@teste.com', role: 'viewer', tokenHash: 'i-expired', expiresAt: at(-31) },
      { workspaceId: a.ws, email: 'aceito@teste.com', role: 'viewer', tokenHash: 'i-accepted', expiresAt: at(-20), acceptedAt: at(-31) },
      { workspaceId: a.ws, email: 'recente@teste.com', role: 'viewer', tokenHash: 'i-recent', expiresAt: at(-2) },
      { workspaceId: a.ws, email: 'pendente@teste.com', role: 'viewer', tokenHash: 'i-live', expiresAt: at(5) },
    ]);

    await admin().execute(sql`insert into open_finance_events (provider, event_id, event_type, created_at) values
      ('pluggy', 'evt-old', 'item/updated', ${at(-31).toISOString()}::timestamptz), ('pluggy', 'evt-recent', 'item/updated', ${at(-2).toISOString()}::timestamptz)`);

    expect(await purgeExpiredSecurityRows(admin(), now)).toEqual({ sessions: 1, passwordResets: 2, invites: 2, webhookEvents: 1, emailLog: 0, auditLogs: 0 });
    expect((await rows<{ event_id: string }>(sql`select event_id from open_finance_events`)).map((r) => r.event_id)).toEqual(['evt-recent']);
    expect((await admin().select({ h: sessions.tokenHash }).from(sessions)).map((r) => r.h)).toEqual(['s-live']);
    expect((await admin().select({ h: passwordResets.tokenHash }).from(passwordResets)).map((r) => r.h)).toEqual(['r-live']);
    expect((await admin().select({ h: workspaceInvites.tokenHash }).from(workspaceInvites)).map((r) => r.h).sort()).toEqual([
      'i-live',
      'i-recent',
    ]);
  });
});
