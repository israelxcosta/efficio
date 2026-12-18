// Auditoria de dados em repouso, banco e LGPD (agentes security-postgres-sql + security-privacy-lgpd,
// 30/11/2026). Só testes: nenhum código de produção ou migração foi alterado.
// - Os testes "CORRIGIDO: …" provaram uma lacuna (auditoria 30/11/2026) e agora são regressão; o
//   "RISCO ACEITO" é `it.fails` (ver docs/security/auditoria-2026-11-30.md).
// - Os demais fixam o que está correto: RLS forçado em todas as tabelas de espaço (inclusive as colunas
//   das migrações 0028/0029), papéis separados, funções sem SECURITY DEFINER, cifra AES-256-GCM com IV
//   aleatório e AAD, índice cego por espaço, logs sem dado pessoal e os scripts de backup/restauração.
// Hoje fixo em 2026-10-20 (vitest.config.ts).

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql, TransactionRollbackError } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { DEFERRED_CHECKS, validateDeferredChecks } from '../src/db/migrate';
import { runDailyJobs } from '../src/jobs/daily';
import { DecryptionError } from '../src/lib/crypto/field-cipher';
import { getCipher } from '../src/lib/crypto/keyring';
import { serializeError, sanitizeUrl } from '../src/lib/log';
import { errorText, OutboxMailer, outboxOf } from '../src/lib/mail-outbox';
import { createSmtpMailer } from '../src/lib/mailer-smtp';
import { executeRows } from '../src/lib/sql';
import { documentIndex, responsibleNameIndex } from '../src/modules/contacts/service';
import { FakeDriveProvider } from '../src/modules/drive/provider';
import { settleOpenFinanceJobs } from '../src/modules/open-finance/webhooks';
import { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';
import { addDays as addISODays, feePeriod, TASK_TIME_ZONE } from '@effinance/shared';
import { todayIn } from '../src/lib/clock';
import { ADMIN_URL, API_ROLE } from './db-roles';
import { driveCookieOf } from './drive-helpers';
import { admin, createAccount, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';
import { cnpj, createClient, member, myTask, ownDepartment, PDF_BASE64, workspaceOf } from './task-helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../../..');
const migrationsFolder = path.resolve(here, '../drizzle');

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

const rows = <T>(query: ReturnType<typeof sql>) => executeRows<T>(admin(), query);

async function pgFailure(promise: Promise<unknown>): Promise<{ code?: string; message?: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return ((error as { cause?: unknown }).cause ?? error) as { code?: string; message?: string };
  }
}

const silentLog = () => ({ info: () => {}, warn: () => {}, error: () => {} });

const PASS_A = 'Senha#Portal-Cliente-A';
const PASS_B = 'Senha#Portal-Cliente-B';

async function clientWithAccess(owner: Client, name: string, password: string, doc: string, start = '2026-01-10'): Promise<string> {
  const res = await owner.post('/clients', {
    name,
    document: doc,
    taxRegime: 'simples_nacional',
    simplesAnnex: 'I',
    contractStartDate: start,
    responsibleName: 'Joaquim Pereira',
    responsibleDocument: '529.982.247-25',
    simplesAccessCode: { action: 'set', value: `SIMPLES-${password}` },
    accountantPassword: { action: 'set', value: password },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

/** An office with a client, a paid + reconciled receivable (0028) and a task asked by WhatsApp (0029). */
async function seedOffice(name: string, doc: string) {
  const owner = await registerUser(app, name);
  const ws = await workspaceOf(owner);
  const client = await clientWithAccess(owner, `${name} Cliente Ltda`, PASS_A, doc);
  const bank = await createAccount(owner, { name: 'Banco' });
  const tx = await owner.post('/transactions', {
    type: 'income', description: 'Honorários', amount: 100_000, date: '2026-10-05', accountId: bank, contactId: client,
  });
  expect(tx.status, JSON.stringify(tx.body)).toBe(201);
  const txId = tx.body[0].id as string;
  expect((await owner.patch(`/transactions/${txId}/paid`, { paid: true, paidAt: '2026-10-05' })).status).toBe(200);
  expect((await owner.patch('/transactions/reconcile', { ids: [txId], reconciled: true })).body.updated).toBe(1);
  await ownDepartment(owner);
  const task = await owner.post('/tasks', { title: 'Enviar DAS', assigneeId: owner.userId, clientId: client, requestChannel: 'whatsapp' });
  expect(task.status, JSON.stringify(task.body)).toBe(201);
  return { owner, ws, client, txId, taskId: task.body.id as string };
}

// ---------------------------------------------------------------------------------------------------
// RLS, papéis e funções
// ---------------------------------------------------------------------------------------------------

describe('RLS e papéis (inclui as colunas de 0028 conciliação e 0029 request_channel)', () => {
  it('toda tabela com workspace_id fora das de identidade tem ENABLE + FORCE e só a política do espaço (fail closed)', async () => {
    const tables = await rows<{ name: string; rls: boolean; force: boolean; policies: string[] }>(sql`
      select c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force,
             coalesce(array(select pg_get_expr(p.polqual, p.polrelid) from pg_policy p where p.polrelid = c.oid
                             and p.polname not in ('onboarding_links_public_token', 'task_deliveries_public_token')), '{}') as policies
        from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
         and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)`);
    // email_log (0039): outside RLS on purpose (a rolled-back delivery keeps its failed row); recipient and
    // subject are encrypted with the office key and the API filters by workspace (modules/workspaces/email-log.ts).
    const identity = ['audit_logs', 'email_log', 'open_finance_items', 'sessions', 'subscriptions', 'workspace_invites', 'workspace_members'];
    const tenant = tables.filter((t) => !identity.includes(t.name));
    expect(tenant.length).toBeGreaterThanOrEqual(42);
    expect(tenant.filter((t) => !t.rls || !t.force).map((t) => t.name)).toEqual([]);
    for (const t of tenant) {
      expect(t.policies, t.name).toEqual(["(workspace_id = (NULLIF(current_setting('app.workspace_id'::text, true), ''::text))::uuid)"]);
    }
  });

  it('como effinance_app: sem espaço nada aparece; com A nada de B; mover/alterar linha para B é recusado', async () => {
    const a = await seedOffice('Escritório A', '11.222.333/0001-81');
    const b = await seedOffice('Escritório B', '45.723.174/0001-10');
    const tables = await rows<{ name: string }>(sql`
      select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relrowsecurity order by 1`);
    // As the API login (least privileged), exactly like withTenant (SET LOCAL ROLE + setting).
    const tenantTx = <T>(ws: string | null, fn: (tx: Parameters<Parameters<App['db']['transaction']>[0]>[0]) => Promise<T>) =>
      app.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('role', 'effinance_app', true)`);
        if (ws) await tx.execute(sql`select set_config('app.workspace_id', ${ws}, true)`);
        return fn(tx);
      });

    const visibleWithout: Record<string, number> = {};
    const foreignWithA: Record<string, number> = {};
    await tenantTx(null, async (tx) => {
      for (const { name } of tables) {
        const [r] = await executeRows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(name)}`);
        if (r!.n > 0) visibleWithout[name] = r!.n;
      }
    });
    await tenantTx(a.ws, async (tx) => {
      for (const { name } of tables) {
        const [r] = await executeRows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(name)} where workspace_id <> ${a.ws}`);
        if (r!.n > 0) foreignWithA[name] = r!.n;
      }
    });
    expect(visibleWithout).toEqual({});
    expect(foreignWithA).toEqual({});
    // The rows exist (for the superuser): the zero above is RLS, not an empty database.
    const [both] = await rows<{ n: number }>(sql`select count(distinct workspace_id)::int as n from transactions where reconciled_at is not null`);
    expect(both!.n).toBe(2);

    // 0028/0029 under A: B's reconciliation and B's task are out of reach; nothing can be moved to B.
    const touched = await tenantTx(a.ws, (tx) =>
      executeRows<{ id: string }>(tx, sql`update transactions set reconciled_at = null where id = ${b.txId} returning id`),
    );
    expect(touched).toEqual([]);
    expect(await pgFailure(tenantTx(a.ws, (tx) => tx.execute(sql`update tasks set workspace_id = ${b.ws} where id = ${a.taskId}`)))).toMatchObject({
      code: '42501',
    });
    expect(
      await pgFailure(tenantTx(a.ws, (tx) => tx.execute(sql`update tasks set request_channel = 'fax' where id = ${a.taskId}`))),
    ).toMatchObject({ code: '23514' });
  });

  it('login da API: sem tabela financeira fora do withTenant, sem DDL; funções sem SECURITY DEFINER e com search_path fixo', async () => {
    for (const table of ['contacts', 'transactions', 'tasks', 'offices', 'onboarding_links']) {
      expect(await pgFailure(app.db.execute(sql`select 1 from ${sql.identifier(table)} limit 1`)), table).toMatchObject({ code: '42501' });
    }
    expect(await pgFailure(app.db.execute(sql`create table x_audit (id int)`))).toMatchObject({ code: '42501' });
    expect(await pgFailure(app.db.execute(sql`alter table transactions disable row level security`))).toMatchObject({ code: '42501' });
    const [role] = await rows<Record<string, boolean>>(sql`
      select rolsuper, rolbypassrls, rolinherit, (select count(*) from pg_class where relowner = r.oid) > 0 as owns
        from pg_roles r where rolname = 'effinance_api_test'`);
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, rolinherit: false, owns: false });
    const fns = await rows<{ name: string; definer: boolean; pinned: boolean; public_exec: boolean }>(sql`
      select p.proname as name, p.prosecdef as definer,
             coalesce(array_to_string(p.proconfig, ',') like '%search_path=pg_catalog, pg_temp%', false) as pinned,
             has_function_privilege('public', p.oid, 'execute') as public_exec
        from pg_proc p where p.pronamespace = 'public'::regnamespace`);
    expect(fns.some((f) => f.name === 'transactions_reconciled_reset')).toBe(true);
    expect(fns.filter((f) => f.definer || !f.pinned || f.public_exec)).toEqual([]);
  });

  it('sql.raw só com constantes do próprio código (sem entrada do cliente)', async () => {
    const offenders: string[] = [];
    async function scan(dir: string) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await scan(full);
        else if (entry.name.endsWith('.ts')) {
          const text = await readFile(full, 'utf8');
          if (/sql\.raw\(|\.unsafe\(/.test(text)) offenders.push(path.relative(path.resolve(here, '..'), full));
        }
      }
    }
    await scan(path.resolve(here, '../src'));
    // schema.ts: CHECK patterns (constants); migrate.ts: VALIDATE of names from the fixed DEFERRED_CHECKS.
    expect(offenders.sort()).toEqual(['src/db/migrate.ts', 'src/db/schema.ts']);
  });
});

// ---------------------------------------------------------------------------------------------------
// Cifra por campo
// ---------------------------------------------------------------------------------------------------

describe('cifra por campo (AES-256-GCM, chave por escritório, índice cego)', () => {
  it('IV aleatório de 96 bits, tag de 128 bits, AAD espaço:tabela:coluna e índice cego separado por espaço e por domínio', async () => {
    const a = await registerUser(app, 'Ana');
    const b = await registerUser(app, 'Bia');
    const [wsA, wsB] = [await workspaceOf(a), await workspaceOf(b)];
    const [ca, cb] = [await getCipher(wsA), await getCipher(wsB)];
    const cpf = '52998224725';
    const one = (await ca.encrypt('contacts', 'document', cpf))!;
    const two = (await ca.encrypt('contacts', 'document', cpf))!;
    expect(one).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(one).not.toBe(two);
    expect(one.split('.')[1]).not.toBe(two.split('.')[1]);
    expect(Buffer.from(one.split('.')[2]!, 'base64url').length).toBe(cpf.length + 16);
    expect(await ca.decrypt('contacts', 'document', one)).toBe(cpf);
    await expect(cb.decrypt('contacts', 'document', one)).rejects.toBeInstanceOf(DecryptionError);
    await expect(ca.decrypt('contacts', 'email', one)).rejects.toBeInstanceOf(DecryptionError);
    await expect(ca.decrypt('offices', 'document', one)).rejects.toBeInstanceOf(DecryptionError);
    // Blind index: per workspace key (HKDF of the data key) and per domain (CPF vs responsible name).
    expect(await documentIndex(ca, cpf)).not.toBe(await documentIndex(cb, cpf));
    expect(await documentIndex(ca, cpf)).toMatch(/^[0-9a-f]{64}$/);
    expect(await documentIndex(ca, 'joao')).not.toBe(await responsibleNameIndex(ca, 'joao'));
    // Envelope: only the wrapped key (by the master key) is stored, one per workspace.
    const keys = await rows<{ wrapped_key: string; key_id: string }>(sql`select wrapped_key, key_id from workspaces where id in (${wsA}, ${wsB})`);
    expect(new Set(keys.map((k) => k.wrapped_key)).size).toBe(2);
    for (const k of keys) {
      expect(k.key_id).toMatch(/^local:[0-9a-f]{12}$/);
      expect(Buffer.from(k.wrapped_key.split('.')[1]!, 'base64url').length).toBe(32 + 16);
    }
  });

  it('dados pessoais e credenciais do cliente gravados só como texto cifrado; o banco recusa texto claro', async () => {
    const owner = await registerUser(app, 'Ana');
    const id = await clientWithAccess(owner, 'Padaria Ltda', PASS_A, '11.222.333/0001-81');
    const [row] = await rows<Record<string, string | null>>(sql`
      select document, responsible_name, responsible_document, simples_access_code, accountant_password, document_hash
        from contacts where id = ${id}`);
    const { document_hash: hash, ...encrypted } = row!;
    for (const [k, v] of Object.entries(encrypted)) expect(v, k).toMatch(/^v1\./);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toMatch(/52998224725|11222333000181|Senha#|Joaquim/);
    const refused = await pgFailure(admin().execute(sql`update contacts set accountant_password = 'senha-em-claro' where id = ${id}`));
    expect(refused).toMatchObject({ code: '23514' });
  });

  // Risco aceito (auditoria 30/11/2026, D3): exige escrita direta no banco; amarrar o id da linha no
  // AAD pede uma versão v2 da cifra com recifragem de tudo. `it.fails` acusa quando for corrigido.
  it.fails('RISCO ACEITO (Baixa): AAD não amarra a linha — a senha de portal copiada para outro cliente do mesmo escritório é revelada sem erro', async () => {
    const owner = await registerUser(app, 'Ana');
    const a = await clientWithAccess(owner, 'Cliente A Ltda', PASS_A, '11.222.333/0001-81');
    const b = await clientWithAccess(owner, 'Cliente B Ltda', PASS_B, '45.723.174/0001-10');
    // Someone with write access to the database swaps the ciphertext (no key needed).
    await admin().execute(sql`update contacts set accountant_password = (select accountant_password from contacts where id = ${a}) where id = ${b}`);
    const shown = await owner.post(`/clients/${b}/credentials/reveal`, { field: 'accountantPassword' });
    // Expected: a ciphertext bound to the row (AAD with the contact id) fails to decrypt on another row.
    expect(shown.body?.value).not.toBe(PASS_A);
  });

  it('CORRIGIDO (Baixa): CHECKs NOT VALID da 0013 (tasks.description, task_comments.text) ficam fora de DEFERRED_CHECKS e nunca são validados', async () => {
    const notValid = new Set<string>();
    for (const file of (await readdir(migrationsFolder)).filter((f) => f.endsWith('.sql'))) {
      const text = await readFile(path.join(migrationsFolder, file), 'utf8');
      for (const statement of text.split('--> statement-breakpoint')) {
        const m = /ADD CONSTRAINT "([^"]+)"[\s\S]*NOT VALID/i.exec(statement);
        if (m) notValid.add(m[1]!);
      }
    }
    const deferred = new Set(DEFERRED_CHECKS.map(([, c]) => c));
    expect.soft([...notValid].filter((c) => !deferred.has(c)).sort()).toEqual([]);
    // The same in the catalog: after the automatic validation of `migrate`, these stay NOT VALID forever.
    await validateDeferredChecks(admin());
    const pending = await rows<{ name: string }>(sql`select conname as name from pg_constraint where contype = 'c' and not convalidated order by 1`);
    expect(pending.map((p) => p.name)).toEqual([]);
  });

  it('CORRIGIDO (Baixa): users.mfa_secret_enc aceita a semente TOTP em texto claro (sem CHECK de formato, ao contrário dos outros campos cifrados)', async () => {
    const ana = await registerUser(app, 'Ana');
    // The API login itself (UPDATE on users) writes a base32 seed in clear: nothing in the database refuses it.
    const failure = await pgFailure(app.db.execute(sql`update users set mfa_secret_enc = 'JBSWY3DPEHPK3PXP' where id = ${ana.userId}`));
    await admin().execute(sql`update users set mfa_secret_enc = null where id = ${ana.userId}`);
    expect(failure).toMatchObject({ code: '23514' });
  });

  it('logs e erros: parâmetros de consulta, valores citados pelo Postgres, e-mail, CPF/CNPJ e tokens saem mascarados', () => {
    const err = new Error('Failed query: update contacts set email = $1 where id = $2\nparams: joao@cliente.com,52998224725');
    (err as { cause?: unknown }).cause = Object.assign(new Error('invalid input syntax for type uuid: "529.982.247-25"'), { code: '22P02' });
    const out = JSON.stringify(serializeError(err));
    expect(out).not.toMatch(/joao@cliente\.com|52998224725|529\.982\.247-25/);
    expect(out).toContain('22P02');
    expect(sanitizeUrl('/api/public/onboarding/abcDEF123?x=1')).toBe('/api/public/onboarding/[token]?x=[redacted]');
    expect(sanitizeUrl('/api/search?q=52998224725&page=2')).toBe('/api/search?q=[redacted]&page=2');
  });
});

// ---------------------------------------------------------------------------------------------------
// LGPD: retenção, exportação e exclusão
// ---------------------------------------------------------------------------------------------------

describe('LGPD: minimização, exportação e exclusão', () => {
  it('CORRIGIDO (Média): cliente inativado por transferência de contabilidade mantém senhas de portais e CPF reveláveis, mesmo 6 anos depois e após as rotinas diárias', async () => {
    const owner = await registerUser(app, 'Ana');
    const id = await clientWithAccess(owner, 'Saiu Para Outra Contabilidade Ltda', PASS_A, '11.222.333/0001-81');
    const off = await owner.post(`/clients/${id}/inactivate`, { date: '2026-10-01', reason: 'accounting_transfer' });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    // Expected: the accesses to government portals go when the service ends (LGPD art. 6º III, 15 e 16).
    const shown = await owner.post(`/clients/${id}/credentials/reveal`, { field: 'accountantPassword' });
    expect.soft(shown.body?.value ?? null, 'senha revelável depois da inativação').toBeNull();
    // Six years later (beyond the 5-year fiscal retention), with the daily clean-up run as the owner.
    const jobs = await runDailyJobs({ db: app.db, maintenanceDb: admin(), billingEnabled: false, log: silentLog(), now: () => new Date('2032-10-20T06:00:00Z') });
    expect(jobs.retention).not.toBe('failed');
    const [row] = await rows<{ simples_access_code: string | null; accountant_password: string | null; responsible_document: string | null }>(sql`
      select simples_access_code, accountant_password, responsible_document from contacts where id = ${id}`);
    expect(row).toEqual({ simples_access_code: null, accountant_password: null, responsible_document: null });
  });

  it('CORRIGIDO (Baixa): a exportação do titular/escritório não traz os reajustes de honorários (fee_adjustments e itens)', async () => {
    const owner = await registerUser(app, 'Ana Titular');
    const client = await createClient(owner, { tradeName: 'Padaria Pão Dourado', contractStartDate: '2024-12-10' });
    for (const fee of [{ amount: 80_000 }, { amount: 85_000 }]) expect((await owner.post(`/clients/${client}/fees`, fee)).status).toBe(201);
    const batch = await owner.post('/fee-adjustments', { month: '2026-12', igpmBps: -103, ipcaBps: 468, inpcBps: 450, cctBps: 550, clientIds: [client] });
    expect(batch.status, JSON.stringify(batch.body)).toBe(201);
    const exported = await owner.get('/workspaces/current/export');
    expect(exported.status).toBe(200);
    expect.soft(Object.keys(exported.body)).toEqual(expect.arrayContaining(['feeAdjustments']));
    expect(JSON.stringify(exported.body).includes(batch.body.adjustment.id), 'o lote de reajuste aparece na exportação').toBe(true);
  });

  it('CORRIGIDO (Média): exclusão de cliente não deixa registro e restaurar.sh não reaplica exclusões — um backup restaurado devolve o dado eliminado à base ativa', async () => {
    const owner = await registerUser(app, 'Ana');
    const id = await clientWithAccess(owner, 'Pediu Eliminação Ltda', PASS_A, '11.222.333/0001-81');
    expect((await owner.del(`/clients/${id}`)).status).toBe(204);
    expect(await rows(sql`select 1 from contacts where id = ${id}`)).toEqual([]);
    const restore = await readFile(path.join(ROOT, 'deploy/scripts/restaurar.sh'), 'utf8');
    // Expected: the restore lists/reapplies the deletions made after the backup (docs/deploy-hostinger.md 9.3.1).
    expect.soft(/deleted|exclus[õo]es/i.test(restore), 'restaurar.sh reaplica as exclusões posteriores ao backup').toBe(true);
    const trail = await rows<{ action: string }>(sql`select action from audit_logs where entity_id = ${id}`);
    expect(trail.map((t) => t.action)).toEqual(expect.arrayContaining([expect.stringMatching(/deleted$/)]));
  });

  it('exclusão de conta: nomes gravados nas linhas do escritório viram "Usuário excluído" (todas as colunas *_name com FK para users)', async () => {
    const withName = await rows<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
       where table_schema = 'public' and column_name ~ '(_by_name|author_name|actor_name)$'`);
    const triggers = await rows<{ table: string }>(sql`
      select distinct tgrelid::regclass::text as table from pg_trigger where not tgisinternal and tgname ~ 'forget'`);
    const covered = new Set(triggers.map((t) => t.table));
    expect(withName.length).toBeGreaterThanOrEqual(17);
    expect(withName.filter((c) => !covered.has(c.table_name)).map((c) => `${c.table_name}.${c.column_name}`)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------------------------------

describe('backups (deploy/scripts)', () => {
  it('backup.sh: pg_dump direto para gpg AES-256 (nada em claro no disco), senha aleatória de 256 bits, conferência e retenção', async () => {
    const backup = await readFile(path.join(ROOT, 'deploy/scripts/backup.sh'), 'utf8');
    const secrets = await readFile(path.join(ROOT, 'deploy/scripts/gerar-segredos.sh'), 'utf8');
    expect(backup).toMatch(/set -euo pipefail/);
    expect(backup).toMatch(/umask 077/);
    expect(backup).toMatch(/pg_dump[^\n]*\\\n\s*\| gpg "\$\{gpg_opts\[@\]\}" --symmetric --cipher-algo AES256/);
    expect(backup).toMatch(/--passphrase-file "\$PASS_FILE"/);
    expect(backup).toMatch(/GNUPGHOME="\$\(mktemp -d\)"/);
    expect(backup).toMatch(/pg_restore --list/);
    expect(backup).toMatch(/MANTER_DIARIOS=14/);
    expect(backup).toMatch(/MANTER_SEMANAIS=8/);
    // A cópia de fora não é apagada pelo servidor por padrão (auditoria 13/12/2026, P3): a retenção do
    // remoto (15/12) só liga com RCLONE_KEEP_DAYS > 0 no .env.
    expect(backup).toMatch(/RCLONE_KEEP_DAYS="\$\(ler_env RCLONE_KEEP_DAYS 0\)"/);
    expect(backup).toMatch(/RCLONE_KEEP_WEEKLY_DAYS="\$\(ler_env RCLONE_KEEP_WEEKLY_DAYS 0\)"/);
    expect(backup).toMatch(/\(\( dias > 0 \)\) \|\| return 0/);
    expect(secrets).toMatch(/^RCLONE_KEEP_DAYS=0$/m);
    expect(backup).not.toMatch(/ENCRYPTION_MASTER_KEY/);
    expect(secrets).toMatch(/openssl rand -base64 32 \| tr -d '\\n' >"\$PASS_FILE"/);
    expect(secrets).toMatch(/chmod 600 "\$PASS_FILE"/);
  });

  it('restaurar.sh: decifra direto no pg_restore, banco novo, confirmação antes de trocar, REASSIGN para o dono e grants mínimos', async () => {
    const restore = await readFile(path.join(ROOT, 'deploy/scripts/restaurar.sh'), 'utf8');
    expect(restore).toMatch(/--decrypt "\$arquivo" \\\n\s*\| dc exec -T db pg_restore -U postgres -d "\$novo" --exit-on-error/);
    expect(restore).toMatch(/CREATE DATABASE \\"\$novo\\" OWNER efficio_owner/);
    expect(restore).toMatch(/REVOKE ALL ON DATABASE \\"\$novo\\" FROM PUBLIC/);
    expect(restore).toMatch(/REASSIGN OWNED BY efficio TO efficio_owner/);
    expect(restore).toMatch(/grants_api "\$novo"/);
    expect(restore).toMatch(/confirmar RESTAURAR/);
  });
});

// ---------------------------------------------------------------------------------------------------
// Auditoria 02/12/2026 (escopo: git diff 74b060a..HEAD — migrações 0031–0035)
// ---------------------------------------------------------------------------------------------------
// Entregas ao cliente (0034: delivery_templates, task_deliveries, task_delivery_events e a política
// pública `task_deliveries_public_token`), Google Drive do escritório (0035: drive_connections,
// drive_folders, task_attachments.drive_*), contacts.whatsapp_group (cifrado) e convites (0031–0033).
// - Os testes "ACHADO (…)" provam uma lacuna e ficam FALHANDO até a correção (viram regressão depois).
// - Os demais fixam o que foi verificado e está correto.

describe('auditoria 02/12/2026 — entregas (0034), Google Drive (0035) e LGPD', () => {
  const SECRET = 'audit-drive-state-secret-'.padEnd(40, 'x');
  const fake = new FakeDriveProvider();
  let dapp: App;
  beforeAll(async () => {
    dapp = await createTestApp({ drive: { provider: fake, stateSecret: SECRET } });
  });
  afterAll(async () => {
    await dapp.close();
  });
  beforeEach(() => {
    fake.folders.clear();
    fake.files.clear();
    fake.revoked.length = 0;
  });

  const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const sha = (token: string) => createHash('sha256').update(token).digest('hex');
  const publicGet = (p: string) => dapp.inject({ method: 'GET', url: `/api/public/deliveries/${p}`, headers: { 'user-agent': UA } });
  let seed = 52_000_000;

  async function delivery(owner: Client) {
    seed += 7;
    const client = await owner.post('/clients', {
      name: `Padaria Auditoria ${seed} Ltda`,
      tradeName: 'Padaria Auditoria',
      document: cnpj(seed),
      taxRegime: 'simples_nacional',
      simplesAnnex: 'I',
      contractStartDate: '2025-01-10',
      email: 'financeiro@auditoria.com.br',
      responsibleName: 'Marta Lima',
      responsiblePhone: '(19) 99685-9637',
    });
    expect(client.status, JSON.stringify(client.body)).toBe(201);
    const task = await myTask(owner, { title: 'Folha de outubro', clientId: client.body.id, dueDate: '2026-10-30' });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    const file = await owner.post(`/tasks/${task.body.id}/attachments`, { fileName: 'holerites-outubro.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    expect(file.status, JSON.stringify(file.body)).toBe(201);
    const created = await owner.post(`/tasks/${task.body.id}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [file.body.id] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return {
      clientId: client.body.id as string,
      taskId: task.body.id as string,
      fileId: file.body.id as string,
      deliveryId: created.body.delivery.id as string,
      token: (created.body.url as string).split('/d/')[1]!,
    };
  }

  async function connectDrive(owner: Client) {
    const started = await owner.post('/drive/google/connect');
    const state = new URL(started.body.url).searchParams.get('state')!;
    const res = await dapp.inject({ method: 'GET', url: `/api/public/drive/google/callback?code=good-code&state=${encodeURIComponent(state)}`, headers: { cookie: driveCookieOf(started) } });
    expect(res.headers.location).toContain('drive=ok');
  }

  /** As the API login, exactly like the public route / withTenant (SET LOCAL ROLE + settings). */
  const asApp = <T>(settings: Record<string, string>, fn: (tx: Parameters<Parameters<App['db']['transaction']>[0]>[0]) => Promise<T>) =>
    dapp.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('role', 'effinance_app', true)`);
      for (const [k, v] of Object.entries(settings)) await tx.execute(sql`select set_config(${k}, ${v}, true)`);
      return fn(tx);
    });

  it('RLS: tabelas novas com ENABLE + FORCE, só a política do espaço (+ a pública só de leitura), grants mínimos e o login da API sem acesso direto', async () => {
    const tables = ['delivery_templates', 'task_deliveries', 'task_delivery_events', 'drive_connections', 'drive_folders'];
    const meta = await rows<{ name: string; rls: boolean; force: boolean; owner: string }>(sql`
      select relname as name, relrowsecurity as rls, relforcerowsecurity as force, pg_get_userbyid(relowner) as owner
        from pg_class where relnamespace = 'public'::regnamespace and relname in ${sql.raw(`('${tables.join("','")}')`)} order by 1`);
    expect(meta.map((m) => [m.name, m.rls, m.force])).toEqual([...tables].sort().map((t) => [t, true, true]));
    const policies = await rows<{ table: string; name: string; cmd: string; roles: string[] }>(sql`
      select polrelid::regclass::text as table, polname as name, polcmd::text as cmd,
             array(select rolname from pg_roles where oid = any(polroles))::text[] as roles
        from pg_policy where polname like '%public_token' and polrelid = 'task_deliveries'::regclass`);
    // SELECT only, for the tenant role only: the public page can never write through it.
    expect(policies).toEqual([{ table: 'task_deliveries', name: 'task_deliveries_public_token', cmd: 'r', roles: ['effinance_app'] }]);
    const grants = await rows<{ table: string; grantee: string; privs: string }>(sql`
      select table_name as table, grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
        from information_schema.role_table_grants
       where table_schema = 'public' and table_name in ${sql.raw(`('${tables.join("','")}')`)} and grantee <> ${meta[0]!.owner}
       group by 1, 2 order by 1, 2`);
    expect(grants).toEqual([...tables].sort().map((t) => ({ table: t, grantee: 'effinance_app', privs: 'DELETE,INSERT,SELECT,UPDATE' })));
    for (const t of tables) {
      expect(await pgFailure(dapp.db.execute(sql`select 1 from ${sql.identifier(t)} limit 1`)), t).toMatchObject({ code: '42501' });
    }
    const [api] = await rows<{ super: boolean; bypass: boolean }>(sql`select rolsuper as super, rolbypassrls as bypass from pg_roles where rolname = 'effinance_api_test'`);
    expect(api).toEqual({ super: false, bypass: false });
  });

  it('política pública: com app.delivery_token mostra só o envio ativo daquele token, sem nenhuma outra tabela e sem escrita; revogado, vencido e vazio = nada', async () => {
    const ana = await registerUser(dapp, 'Ana Auditoria');
    const anaWs = await workspaceOf(ana);
    const d1 = await delivery(ana);
    const d2 = await delivery(ana);
    const d3 = await delivery(ana);
    expect((await ana.del(`/tasks/${d2.taskId}/deliveries/${d2.deliveryId}`)).status).toBe(204);
    await admin().execute(sql`update task_deliveries set created_at = now() - interval '31 days', expires_at = now() - interval '1 day' where id = ${d3.deliveryId}`);
    expect((await publicGet(d1.token)).statusCode).toBe(200);
    const eve = await registerUser(dapp, 'Eve Outra');
    const e1 = await delivery(eve);

    const seen = (token: string) => asApp({ 'app.delivery_token': token }, (tx) => executeRows<{ id: string }>(tx, sql`select id from task_deliveries`));
    expect((await seen(sha(d1.token))).map((r) => r.id)).toEqual([d1.deliveryId]);
    expect(await seen(sha(d2.token))).toEqual([]);
    expect(await seen(sha(d3.token))).toEqual([]);
    expect(await seen('')).toEqual([]);
    expect(await seen(d1.token)).toEqual([]); // the token itself (not its hash) matches nothing

    await asApp({ 'app.delivery_token': sha(d1.token) }, async (tx) => {
      for (const t of ['task_delivery_events', 'task_attachments', 'tasks', 'contacts', 'offices', 'delivery_templates', 'drive_connections']) {
        const [r] = await executeRows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(t)}`);
        expect(r!.n, t).toBe(0);
      }
      expect(await executeRows(tx, sql`update task_deliveries set expires_at = now() + interval '10 years' returning id`)).toEqual([]);
      expect(await executeRows(tx, sql`delete from task_deliveries returning id`)).toEqual([]);
    });
    expect(
      await pgFailure(
        asApp({ 'app.delivery_token': sha(d1.token) }, (tx) =>
          tx.execute(sql`insert into task_delivery_events (workspace_id, delivery_id, kind, device) values (${anaWs}, ${d1.deliveryId}, 'opened', 'mobile')`),
        ),
      ),
    ).toMatchObject({ code: '42501' });
    // Inside another workspace's transaction the public policy adds nothing but that one row (only the
    // public route sets the setting, and always as a transaction-local value).
    const mixed = await asApp({ 'app.workspace_id': await workspaceOf(eve), 'app.delivery_token': sha(d1.token) }, (tx) =>
      executeRows<{ id: string }>(tx, sql`select id from task_deliveries order by id`),
    );
    expect(mixed.map((r) => r.id).sort()).toEqual([d1.deliveryId, e1.deliveryId].sort());
    // The setting does not survive the transaction (set_config(..., true)) on the pooled connection.
    expect(await asApp({}, (tx) => executeRows(tx, sql`select id from task_deliveries`))).toEqual([]);
  });

  it('cifra em repouso: destinatário, nome, grupo do WhatsApp, token e e-mail do Drive só como texto cifrado; o banco recusa texto claro; IP do protocolo truncado', async () => {
    const ana = await registerUser(dapp, 'Ana Auditoria');
    const ws = await workspaceOf(ana);
    await connectDrive(ana);
    const d = await delivery(ana);
    expect((await publicGet(d.token)).statusCode).toBe(200);
    const [stored] = await rows<{ recipient_to: string; recipient_name: string; token_hash: string }>(sql`
      select recipient_to, recipient_name, token_hash from task_deliveries where id = ${d.deliveryId}`);
    expect(stored!.recipient_to).toMatch(/^v1\./);
    expect(stored!.recipient_name).toMatch(/^v1\./);
    expect(stored!.token_hash).toBe(sha(d.token));
    const [conn] = await rows<{ refresh_token: string; account_email: string }>(sql`select refresh_token, account_email from drive_connections where workspace_id = ${ws}`);
    expect(conn!.refresh_token).toMatch(/^v1\./);
    expect(conn!.account_email).toMatch(/^v1\./);
    const events = await rows<{ ip: string | null }>(sql`select ip from task_delivery_events where delivery_id = ${d.deliveryId}`);
    expect(events.length).toBe(1);
    for (const e of events) expect(e.ip === null || /(\.x|:x)$/.test(e.ip)).toBe(true);

    const a = admin();
    expect(await pgFailure(a.execute(sql`update task_deliveries set recipient_to = '5519996859637' where id = ${d.deliveryId}`))).toMatchObject({ code: '23514' });
    expect(await pgFailure(a.execute(sql`update task_deliveries set recipient_name = 'Marta Lima' where id = ${d.deliveryId}`))).toMatchObject({ code: '23514' });
    expect(await pgFailure(a.execute(sql`update drive_connections set refresh_token = '1//0g-texto-claro' where workspace_id = ${ws}`))).toMatchObject({ code: '23514' });
    expect(await pgFailure(a.execute(sql`update drive_connections set account_email = 'dono@gmail.com' where workspace_id = ${ws}`))).toMatchObject({ code: '23514' });
    expect(await pgFailure(a.execute(sql`update contacts set whatsapp_group = 'https://chat.whatsapp.com/AbCdEf' where id = ${d.clientId}`))).toMatchObject({ code: '23514' });
    // 0034 re-adds contacts_encrypted_fields_chk NOT VALID; DEFERRED_CHECKS validates it on migrate.
    const [chk] = await rows<{ valid: boolean }>(sql`select convalidated as valid from pg_constraint where conname = 'contacts_encrypted_fields_chk'`);
    expect(chk!.valid).toBe(true);
    expect(DEFERRED_CHECKS).toContainEqual(['contacts', 'contacts_encrypted_fields_chk']);
  });

  it('exportação LGPD: traz entregas (decifradas), protocolo, modelos, conexão e pastas do Drive — sem hash do token, sem refresh token e sem texto cifrado', async () => {
    const ana = await registerUser(dapp, 'Ana Auditoria');
    const ws = await workspaceOf(ana);
    await connectDrive(ana);
    const d = await delivery(ana);
    await settleOpenFinanceJobs();
    expect((await publicGet(d.token)).statusCode).toBe(200);
    const exported = await ana.get('/workspaces/current/export');
    expect(exported.status).toBe(200);
    const text = JSON.stringify(exported.body);
    const [del] = await rows<{ token_hash: string; recipient_to: string }>(sql`select token_hash, recipient_to from task_deliveries where id = ${d.deliveryId}`);
    const [conn] = await rows<{ refresh_token: string }>(sql`select refresh_token from drive_connections where workspace_id = ${ws}`);
    expect(text).not.toContain(del!.token_hash);
    expect(text).not.toContain(d.token);
    expect(text).not.toContain(conn!.refresh_token);
    expect(text).not.toContain('fake-refresh-token');
    expect(text).not.toMatch(/"tokenHash"|"refreshToken"/);
    expect(exported.body.taskDeliveries).toEqual([expect.objectContaining({ id: d.deliveryId, recipientTo: '5519996859637', recipientName: 'Marta Lima' })]);
    expect(exported.body.taskDeliveryEvents).toEqual([expect.objectContaining({ deliveryId: d.deliveryId, kind: 'opened' })]);
    expect(exported.body.driveConnection).toMatchObject({ accountEmail: 'escritorio@efficio.com.br', connectedByName: 'Ana Auditoria' });
    expect(exported.body.driveFolders.length).toBe(5);
    expect(Object.keys(exported.body)).toEqual(expect.arrayContaining(['deliveryTemplates', 'taskDeliveries', 'taskDeliveryEvents', 'driveConnection', 'driveFolders']));
    for (const key of ['taskDeliveries', 'driveConnection', 'contacts']) {
      expect(JSON.stringify(exported.body[key]), key).not.toMatch(/"v1\.[A-Za-z0-9_-]{16}\./);
    }
  });

  it('exclusão de conta: quem enviou/revogou um envio e quem conectou o Drive viram "Usuário excluído"', async () => {
    const ana = await registerUser(dapp, 'Ana Auditoria');
    const ws = await workspaceOf(ana);
    await connectDrive(ana);
    const d = await delivery(ana);
    const edu = await member(dapp, ana, 'editor', 'Edu Editor');
    await admin().execute(sql`update task_deliveries set created_by = ${edu.userId}, created_by_name = 'Edu Editor',
                                     revoked_at = now(), revoked_by = ${edu.userId}, revoked_by_name = 'Edu Editor' where id = ${d.deliveryId}`);
    await admin().execute(sql`update drive_connections set connected_by = ${edu.userId}, connected_by_name = 'Edu Editor' where workspace_id = ${ws}`);
    expect((await edu.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    const [row] = await rows(sql`select created_by, created_by_name, revoked_by, revoked_by_name from task_deliveries where id = ${d.deliveryId}`);
    expect(row).toEqual({ created_by: null, created_by_name: 'Usuário excluído', revoked_by: null, revoked_by_name: 'Usuário excluído' });
    const [conn] = await rows(sql`select connected_by, connected_by_name from drive_connections where workspace_id = ${ws}`);
    expect(conn).toEqual({ connected_by: null, connected_by_name: 'Usuário excluído' });
    const names = await rows<{ n: number }>(sql`select count(*)::int as n from audit_logs where metadata::text like '%Edu Editor%'`);
    expect(names[0]!.n).toBe(0);
  });

  it('CORRIGIDO (02/12/2026) (Média): sem retenção para o protocolo dos envios — IP, aparelho, navegador e sistema do cliente e o destinatário (celular/e-mail) ficam para sempre, ao contrário dos acessos do onboarding (12 meses após vencer)', async () => {
    const ana = await registerUser(dapp, 'Ana Auditoria');
    const d = await delivery(ana);
    expect((await publicGet(d.token)).statusCode).toBe(200);
    expect((await publicGet(`${d.token}/files/${d.fileId}`)).statusCode).toBe(200);
    // The link expired two years ago (30 days after it was sent); its accesses are as old.
    await admin().execute(sql`update task_deliveries set created_at = now() - interval '25 months', expires_at = now() - interval '24 months' where id = ${d.deliveryId}`);
    await admin().execute(sql`update task_delivery_events set at = now() - interval '25 months' where delivery_id = ${d.deliveryId}`);
    const jobs = await runDailyJobs({ db: dapp.db, maintenanceDb: admin(), billingEnabled: false, log: silentLog() });
    expect(jobs.retention).not.toBe('failed');
    const [left] = await rows<{ events: number; with_ip: number }>(sql`
      select count(*)::int as events, count(*) filter (where ip is not null or browser is not null or os is not null)::int as with_ip
        from task_delivery_events where delivery_id = ${d.deliveryId}`);
    // Expected (same rule as onboarding_accesses, ACCESS_RETENTION_MONTHS = 12, and docs privacy §8):
    // accesses of links expired more than 12 months ago are deleted (or at least lose IP/device data).
    expect.soft(left, 'protocolo de envio vencido há 24 meses ainda com IP/aparelho').toEqual({ events: 0, with_ip: 0 });
    // And nothing in the code deletes them: the daily job has no step for deliveries.
    const daily = await readFile(path.resolve(here, '../src/jobs/daily.ts'), 'utf8');
    expect(/task_?deliver/i.test(daily), 'jobs/daily.ts com limpeza de task_delivery_events').toBe(true);
  });

  it('CORRIGIDO (02/12/2026) (Média): a política de privacidade não informa o Drive (anexos e nomes de clientes enviados sem cifra ao Google) nem o protocolo dos envios — e afirma que o Google Drive recebe só arquivos cifrados', async () => {
    const legal = await readFile(path.join(ROOT, 'apps/web/src/features/legal/pages/legal.tsx'), 'utf8');
    const privacy = legal.slice(legal.indexOf('const PRIVACY'), legal.indexOf('function LegalPage'));
    const has = (re: RegExp) => re.test(privacy);
    expect({
      // §3 (dados): openings/downloads of the delivery page record device, browser, OS and truncated IP.
      '§3 protocolo dos links de envio': has(/links? de (envio|entrega)/i),
      // §5/§6 (operadores e transferência): attachments and client names go in clear to the office's Drive.
      '§5/§6 anexos copiados no Google Drive': has(/anexos[^.]*Google Drive|Google Drive[^.]*anexos/i),
      // §8 (retenção): how long the delivery protocol is kept; copies in the Drive survive deletions here.
      '§8 prazo dos acessos aos links de envio': has(/acessos aos links de (envio|entrega)/i),
      // Today the text says the opposite of what the Drive integration does.
      'não afirma "Google Drive recebe apenas arquivos cifrados"': !has(/recebe apenas arquivos cifrados/),
    }).toEqual({
      '§3 protocolo dos links de envio': true,
      '§5/§6 anexos copiados no Google Drive': true,
      '§8 prazo dos acessos aos links de envio': true,
      'não afirma "Google Drive recebe apenas arquivos cifrados"': true,
    });
  });

  it('CORRIGIDO (02/12/2026) (Baixa): excluir a conta (e o espaço) do proprietário não revoga no Google o acesso do Drive (o desconectar revoga) — a autorização segue válida e o refresh token cifrado fica nos backups por até 1 ano', async () => {
    const ana = await registerUser(dapp, 'Ana Auditoria');
    await connectDrive(ana);
    expect((await ana.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    expect(await rows(sql`select 1 from drive_connections`)).toEqual([]);
    // Expected: like Open Finance (revokeForDeletion in workspaces/deletion.ts), the grant is revoked.
    expect(fake.revoked, 'refresh token revogado no Google ao excluir o espaço').toContain('fake-refresh-token');
  });
});

// ---------------------------------------------------------------------------------------------------
// Auditoria 03/12/2026 — registro de e-mails (0039), migrações 0036–0039 e LGPD
// Os testes "FALHA (…)" provam uma lacuna e ficam falhando até a correção (relatório
// docs/security/dados-lgpd-2026-12-03.md); os demais fixam o que foi verificado e está correto.
// ---------------------------------------------------------------------------------------------------

describe('auditoria 03/12/2026 — registro de e-mails (0039) e LGPD', () => {
  const outbox = () => outboxOf(app.platform.mailer)!;
  const emailRows = (ws?: string) =>
    rows<{ workspace_id: string | null; kind: string; recipient: string; subject: string; payload: string | null; last_error: string | null; ref: string | null; status: string; whole: string }>(
      ws
        ? sql`select *, email_log::text as whole from email_log where workspace_id = ${ws} order by created_at`
        : sql`select *, email_log::text as whole from email_log order by created_at`,
    );

  /** Runs `fn` in a transaction that is always rolled back (grants and role changes included). */
  async function rolledBack<T>(fn: (tx: Parameters<Parameters<ReturnType<typeof admin>['transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    let out: T | undefined;
    await admin()
      .transaction(async (tx) => {
        out = await fn(tx);
        tx.rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof TransactionRollbackError)) throw error;
      });
    return out as T;
  }

  it('papéis: email_log fora do RLS de propósito, login da API só com SELECT/INSERT/UPDATE/DELETE, effinance_app sem acesso, FK em cascata com o escritório', async () => {
    const [t] = await rows<{ rls: boolean; force: boolean }>(sql`
      select relrowsecurity as rls, relforcerowsecurity as force from pg_class where oid = 'public.email_log'::regclass`);
    expect(t).toEqual({ rls: false, force: false });
    const grants = await rows<{ grantee: string; privs: string }>(sql`
      select grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
        from information_schema.role_table_grants where table_name = 'email_log' and grantee <> current_user group by grantee order by grantee`);
    expect(grants).toEqual([{ grantee: API_ROLE, privs: 'DELETE,INSERT,SELECT,UPDATE' }]);
    const [fk] = await rows<{ def: string }>(sql`
      select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'public.email_log'::regclass and contype = 'f'`);
    expect(fk!.def).toMatch(/REFERENCES workspaces\(id\) ON DELETE CASCADE/);
    // grants-api.sql (production) and db-roles.ts (tests) say the same.
    const grantsSql = await readFile(path.join(ROOT, 'deploy/sql/grants-api.sql'), 'utf8');
    expect(grantsSql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON email_log TO efficio;/);
  });

  it('DELETE só serve à limpeza de 90 dias: sem ele, excluir o escritório ainda apaga os e-mails (a cascata roda como dono da tabela)', async () => {
    const ana = await registerUser(app, 'Ana Cascata');
    const ws = await workspaceOf(ana);
    await app.platform.mailer.send({ to: 'cliente@padaria.com', subject: 'Guias de outubro', text: 'x', meta: { kind: 'delivery', workspaceId: ws } });
    expect(await emailRows(ws)).toHaveLength(1);
    const left = await rolledBack(async (tx) => {
      await tx.execute(sql`revoke delete on email_log from ${sql.identifier(API_ROLE)}`);
      await tx.execute(sql`set local role ${sql.identifier(API_ROLE)}`);
      await tx.execute(sql`delete from workspaces where id = ${ws}`);
      return executeRows<{ n: number }>(tx, sql`select count(*)::int as n from email_log where workspace_id = ${ws}`);
    });
    expect(left).toEqual([{ n: 0 }]);
    // And through the product: deleting the owner's account (sole office) leaves no row of that office.
    expect((await ana.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    expect(await emailRows(ws)).toEqual([]);
  });

  it('sem escritório (redefinição de senha): destinatário mascarado, assunto fixo sem nome nem e-mail, sem conteúdo (o link com o token nunca é gravado)', async () => {
    const ana = await registerUser(app, 'Ana Redefinição Privada');
    await outbox().idle();
    const before = (await emailRows()).length;
    const res = await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: ana.email } });
    expect(res.statusCode).toBeLessThan(300);
    await outbox().idle();
    const created = (await emailRows()).slice(before);
    expect(created.length).toBeGreaterThanOrEqual(1);
    const [token] = await rows<{ h: string }>(sql`select token_hash as h from password_resets order by created_at desc limit 1`).catch(() => [] as { h: string }[]);
    for (const r of created) {
      expect(r).toMatchObject({ workspace_id: null, kind: 'security', payload: null, last_error: null });
      expect(r.recipient).toMatch(/^[^*@]\*\*\*@teste\.com$/);
      expect(r.subject).toBe('Redefinição de senha — Efficio');
      expect(r.whole).not.toContain(ana.email);
      expect(r.whole).not.toMatch(/Redefinição Privada|Ana /);
      if (token) expect(r.whole).not.toContain(token.h);
      expect(r.whole).not.toMatch(/reset|token=/i);
    }
  });

  it('com escritório: destinatário, assunto e conteúdo só cifrados (AAD do escritório); conteúdo apagado ao enviar; outro escritório não decifra', async () => {
    const ana = await registerUser(app, 'Ana Cifra');
    const other = await registerUser(app, 'Outro Escritório');
    const ws = await workspaceOf(ana);
    const failing = { name: 'memory' as const, delivers: false, fails: 1, async send() { if (this.fails-- > 0) throw new Error('421 try later'); } };
    const box = new OutboxMailer(failing, admin(), { gapMs: 0 });
    await box.send({ to: 'joao.silva@cliente.com.br', subject: 'Pendências de João da Silva', text: 'CPF 529.982.247-25', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    const [queued] = await emailRows(ws);
    for (const v of [queued!.recipient, queued!.subject, queued!.payload!]) expect(v).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{23,}$/);
    expect(queued!.whole).not.toMatch(/joao|João|529\.982/);
    const mine = await getCipher(ws);
    expect(await mine.decrypt('email_log', 'recipient', queued!.recipient)).toBe('joao.silva@cliente.com.br');
    // Another office's key, or the right key under another column (AAD), does not open it.
    const theirs = await getCipher(await workspaceOf(other));
    await expect(theirs.decrypt('email_log', 'recipient', queued!.recipient)).rejects.toBeInstanceOf(DecryptionError);
    await expect(mine.decrypt('email_log', 'subject', queued!.recipient)).rejects.toBeInstanceOf(DecryptionError);
    await admin().execute(sql`update email_log set next_attempt_at = now() - interval '1 second' where workspace_id = ${ws}`);
    expect(await box.retryDue()).toMatchObject({ sent: 1 });
    expect((await emailRows(ws))[0]).toMatchObject({ status: 'sent', payload: null, last_error: null });
  });

  it('last_error: o SMTP de produção reduz a falha ao código (sem endereço, nome ou CPF da resposta do servidor); errorText mascara e-mails de outros provedores', async () => {
    const ana = await registerUser(app, 'Ana Erro');
    const ws = await workspaceOf(ana);
    const smtp = await createSmtpMailer(
      { from: 'nao-responda@efficio.com.br', host: 'smtp.invalid', port: 465, secure: true, user: 'u', password: 'p' },
      () => ({
        async sendMail() {
          throw Object.assign(new Error("Can't send mail - all recipients were rejected: 550 5.1.1 <joao.silva@cliente.com.br>: João da Silva CPF 529.982.247-25"), {
            code: 'EENVELOPE',
            responseCode: 550,
          });
        },
      }),
    );
    const box = new OutboxMailer(smtp, admin(), { gapMs: 0 });
    await expect(box.send({ to: 'joao.silva@cliente.com.br', subject: 'Guias', text: 'x', meta: { kind: 'delivery', workspaceId: ws } })).rejects.toThrow();
    const [row] = await emailRows(ws);
    expect(row!.last_error).toBe('Falha ao enviar e-mail por SMTP (EENVELOPE 550)');
    // SES / webhook messages go through errorText: addresses masked, one line, at most 300 characters.
    const ses = errorText(new Error('Email address is not verified. The following identities failed the check in region SA-EAST-1: joao.silva@cliente.com.br, "x"@[10.0.0.1]\r\nnext'));
    expect(ses).not.toMatch(/joao|cliente\.com|\n|\r/);
    expect(errorText(new Error('x'.repeat(1000)))).toHaveLength(300);
  });

  it('o painel só mostra o próprio escritório; a contagem do dia é só a do escritório (a da conta, só "perto do limite": correção M1 de authz, 03/12)', async () => {
    const ana = await registerUser(app, 'Ana Painel');
    const other = await registerUser(app, 'Outro Painel');
    await app.platform.mailer.send({ to: 'segredo@outro.com', subject: 'Assunto do outro', text: 'x', meta: { kind: 'delivery', workspaceId: await workspaceOf(other) } });
    await app.platform.mailer.send({ to: 'p@x.com', subject: 'Redefinição de senha — Efficio', text: 'x', meta: { kind: 'security' } });
    const res = await ana.get('/workspaces/current/email-log');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/segredo|Assunto do outro|p\*\*\*@x\.com/);
    expect(res.body.summary).toMatchObject({ sentToday: 0, accountNearLimit: false });
  });

  it('REGRESSÃO (Média, no HEAD 90b1ce9): GET /workspaces/current/email-log e POST …/:id/resend ficavam sem validação — os esquemas eram importados de "zod" (undefined; o typecheck falha), sem teto de pageSize; a árvore de trabalho já corrige o import', async () => {
    const ana = await registerUser(app, 'Ana Validação');
    const ws = await workspaceOf(ana);
    await admin().execute(sql`
      insert into email_log (workspace_id, kind, recipient, subject, status, attempts)
      select ${ws}, 'delivery', 'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBB', 'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBB', 'sent', 1 from generate_series(1, 120)`);
    const big = await ana.get('/workspaces/current/email-log?pageSize=100000');
    const badPage = await ana.get('/workspaces/current/email-log?page=abc');
    const badKind = await ana.get('/workspaces/current/email-log?kind=nada&status=sent&status=failed');
    const badId = await ana.post('/workspaces/current/email-log/nao-e-uuid/resend');
    expect({
      'pageSize acima de 100 recusado': big.status === 400 || (big.status === 200 && big.body.items.length <= 100),
      'page não numérica = 400': badPage.status,
      'kind/status inválidos = 400': badKind.status,
      'id inválido = 400': badId.status,
    }).toEqual({
      'pageSize acima de 100 recusado': true,
      'page não numérica = 400': 400,
      'kind/status inválidos = 400': 400,
      'id inválido = 400': 400,
    });
  });

  it('FALHA (Baixa): o banco aceita destinatário, assunto e conteúdo em texto claro numa linha de escritório (sem CHECK de formato, ao contrário dos outros campos cifrados)', async () => {
    const ana = await registerUser(app, 'Ana Check');
    const ws = await workspaceOf(ana);
    const failure = await rolledBack(async (tx) => {
      await tx.execute(sql`set local role ${sql.identifier(API_ROLE)}`);
      return pgFailure(
        tx.execute(sql`
          insert into email_log (workspace_id, kind, recipient, subject, status, attempts, payload)
          values (${ws}, 'delivery', 'joao.silva@cliente.com.br', 'Guias de João da Silva', 'sent', 1, '{"to":"joao.silva@cliente.com.br"}')`),
      );
    });
    expect(failure?.code, 'linha com workspace_id e texto claro recusada (23514)').toBe('23514');
  });

  it('FALHA (Média): a política de privacidade não cita o registro de e-mails (destinatário, assunto, situação, 90 dias) nem os serviços que recebem CNPJ/CEP além da BrasilAPI (CNPJá, ReceitaWS, ViaCEP)', async () => {
    const text = await readFile(path.join(ROOT, 'apps/web/src/features/legal/pages/legal.tsx'), 'utf8');
    expect({
      '§3/§8 registro de e-mails enviados': /registro (dos|de) e-mails/i.test(text),
      '§8 prazo de 90 dias do registro de e-mails': /e-mails[^.]*90 dias|90 dias[^.]*e-mails/i.test(text),
      '§5 CNPJá': /CNPJá/i.test(text),
      '§5 ReceitaWS': /ReceitaWS/i.test(text),
      '§5 ViaCEP': /ViaCEP/i.test(text),
    }).toEqual({
      '§3/§8 registro de e-mails enviados': true,
      '§8 prazo de 90 dias do registro de e-mails': true,
      '§5 CNPJá': true,
      '§5 ReceitaWS': true,
      '§5 ViaCEP': true,
    });
  });

  it('migrações 0036–0039: nenhuma tabela nova com workspace_id sem RLS, nenhum grant a PUBLIC, contacts.extra_emails no CHECK de cifra validado pelo db:migrate e na exportação', async () => {
    const text = (await Promise.all(['0036_fee_exemption.sql', '0037_task_category_defaults.sql', '0038_client_extra_emails.sql', '0039_email_log.sql'].map((f) => readFile(path.join(migrationsFolder, f), 'utf8'))))
      .join('\n')
      .replace(/--.*$/gm, ''); // comments (0039's mentions grants-api.sql)
    expect(text).not.toMatch(/GRANT|SECURITY DEFINER|DISABLE ROW LEVEL|NO FORCE|BYPASSRLS|password|secret/i);
    expect(DEFERRED_CHECKS).toContainEqual(['contacts', 'contacts_encrypted_fields_chk']);
    const [chk] = await rows<{ def: string }>(sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'contacts_encrypted_fields_chk'`);
    expect(chk!.def).toContain('extra_emails');
    const publicGrants = await rows(sql`select table_name from information_schema.role_table_grants where grantee = 'PUBLIC' and table_schema = 'public'`);
    expect(publicGrants).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------
// auditoria 08/12/2026 — vigências com datas próprias (0041), Tabela de serviços / cobrança de tarefa /
// renovação de certificado (0042) e LGPD
// ---------------------------------------------------------------------------------------------------

describe('auditoria 08/12/2026 — vigências com datas (0041), Tabela de serviços (0042) e LGPD', () => {
  const NEW_TABLES = ['service_prices', 'task_charges', 'certificate_renewals'] as const;
  const migrationFiles = async (upTo: number) =>
    (await readdir(migrationsFolder)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && Number(f.slice(0, 4)) <= upTo).sort();
  const migrationText = (f: string) => readFile(path.join(migrationsFolder, f), 'utf8');

  const WS_A = '11111111-1111-4111-8111-111111111111';
  const WS_B = '22222222-2222-4222-8222-222222222222';
  /** Vigências antes da 0041 (só period_index): 29/02, dia 31, sem dia de vencimento, dois escritórios. */
  const CASES = [
    { ws: WS_A, id: 'aaaaaaaa-0000-4000-8000-000000000001', start: '2024-02-29', dueDay: 25, periods: 5 },
    { ws: WS_A, id: 'aaaaaaaa-0000-4000-8000-000000000002', start: '2023-01-31', dueDay: null, periods: 3 },
    { ws: WS_B, id: 'bbbbbbbb-0000-4000-8000-000000000001', start: '2025-12-01', dueDay: 5, periods: 2 },
  ];
  const SEED = `
    insert into workspaces (id, name, kind) values ('${WS_A}', 'A', 'business'), ('${WS_B}', 'B', 'business');
    ${CASES.map(
      (c) => `
    select set_config('app.workspace_id', '${c.ws}', true);
    insert into contacts (id, workspace_id, name, kind, tax_regime, contract_start_date, fee_due_day)
      values ('${c.id}', '${c.ws}', 'Cliente ${c.start}', 'client', 'presumed_profit', '${c.start}', ${c.dueDay ?? 'null'});
    insert into client_fees (workspace_id, client_id, period_index, amount, employee_fee)
      select '${c.ws}', '${c.id}', g, 100000, 0 from generate_series(0, ${c.periods - 1}) g;`,
    ).join('\n')}
    select set_config('app.workspace_id', '', true);`;
  const RESULT = `
    select c.id as client_id, c.contract_start_date::text as start, c.fee_due_day, f.period_index,
           f.start_date::text as start_date, f.end_date::text as end_date, f.due_day
      from client_fees f join contacts c on c.workspace_id = f.workspace_id and c.id = f.client_id
     order by c.id, f.period_index`;
  type Backfilled = { client_id: string; start: string; fee_due_day: number | null; period_index: number; start_date: string; end_date: string; due_day: number };
  const expected = () =>
    CASES.flatMap((c) =>
      Array.from({ length: c.periods }, (_, i) => {
        const p = feePeriod(c.start, i);
        return { client_id: c.id, period_index: i, start_date: p.startDate, end_date: p.endDate, due_day: c.dueDay ?? 10 };
      }),
    );
  const strip = (r: Backfilled) => ({ client_id: r.client_id, period_index: r.period_index, start_date: r.start_date, end_date: r.end_date, due_day: r.due_day });

  it('0041 no Postgres, como dono SEM superusuário (FORCE RLS, como o efficio_owner da produção): datas = feePeriod(início, índice) inclusive 29/02, due_day = contacts.fee_due_day (ou 10), NOT NULL; re-executar não apaga edição; 0042 aplica', async () => {
    const DB = 'efficio_sec_dados_m40';
    const OWNER = 'sec_dados_owner';
    const su = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
    const url = new URL(ADMIN_URL);
    url.username = OWNER;
    url.password = OWNER;
    url.pathname = `/${DB}`;
    let owner: ReturnType<typeof postgres> | undefined;
    try {
      await su.unsafe(`drop database if exists ${DB} with (force)`);
      await su.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${OWNER}') then
        create role ${OWNER} login nosuperuser nobypassrls nocreatedb nocreaterole password '${OWNER}'; end if; end $$`);
      await su.unsafe(`grant effinance_app to ${OWNER} with admin option`);
      await su.unsafe(`create database ${DB} owner ${OWNER} template template0`);
      owner = postgres(url.toString(), { max: 1, onnotice: () => {} });
      const [who] = await owner<{ su: boolean }[]>`select rolsuper as su from pg_roles where rolname = current_user`;
      expect(who!.su).toBe(false);
      for (const f of await migrationFiles(40)) {
        const text = await migrationText(f);
        await owner.begin((tx) => tx.unsafe(text));
      }
      await owner.begin((tx) => tx.unsafe(SEED));
      // Sem o escritório na sessão, o dono não vê as vigências (FORCE RLS): o laço por escritório é necessário.
      expect(await owner`select count(*)::int as n from client_fees`).toEqual([{ n: 0 }]);

      const m41 = await migrationText('0041_fee_period_dates.sql');
      await owner.begin((tx) => tx.unsafe(m41));
      // Leitura como superusuário (sem RLS) no banco migrado.
      const suDb = postgres(ADMIN_URL.replace(/\/[^/]*$/, `/${DB}`), { max: 1, onnotice: () => {} });
      try {
        const got = (await suDb.unsafe(RESULT)) as unknown as Backfilled[];
        expect(got.map(strip)).toEqual(expected());
        const [cols] = await suDb<{ n: number }[]>`
          select count(*)::int as n from information_schema.columns
           where table_name = 'client_fees' and column_name in ('start_date', 'end_date', 'due_day') and is_nullable = 'NO'`;
        expect(cols!.n).toBe(3);

        // Re-executável: uma vigência já editada (encerrada antes) não volta às datas padrão.
        await owner.begin(async (tx) => {
          await tx`select set_config('app.workspace_id', ${WS_B}, true)`;
          await tx`update client_fees set end_date = '2026-05-31' where client_id = ${CASES[2]!.id} and period_index = 0`;
        });
        await owner.begin((tx) => tx.unsafe(m41));
        const [edited] = (await suDb`select end_date::text as e from client_fees where client_id = ${CASES[2]!.id} and period_index = 0`) as unknown as { e: string }[];
        expect(edited!.e).toBe('2026-05-31');

        // 0042 aplica como dono não superusuário (GRANT a effinance_app incluído) e nasce com RLS forçado.
        const m42 = await migrationText('0042_service_billing.sql');
        await owner.begin((tx) => tx.unsafe(m42));
        const rls = (await suDb`
          select relname, relrowsecurity as rls, relforcerowsecurity as force from pg_class
           where relname in ('service_prices', 'task_charges', 'certificate_renewals') order by relname`) as unknown as { relname: string; rls: boolean; force: boolean }[];
        expect(rls.every((r) => r.rls && r.force)).toBe(true);
        expect(rls).toHaveLength(3);
      } finally {
        await suDb.end();
      }
    } finally {
      await owner?.end();
      await su.unsafe(`drop database if exists ${DB} with (force)`).catch(() => {});
      await su.end();
    }
  }, 120_000);

  it('0041 no PGlite (demo): mesmas datas e vencimentos com dados anteriores; 0042 aplica', async () => {
    const pg = await PGlite.create();
    try {
      for (const f of await migrationFiles(40)) await pg.exec((await migrationText(f)).replaceAll('--> statement-breakpoint', ''));
      await pg.exec(SEED);
      await pg.exec((await migrationText('0041_fee_period_dates.sql')).replaceAll('--> statement-breakpoint', ''));
      const got = (await pg.query<Backfilled>(RESULT)).rows;
      expect(got.map(strip)).toEqual(expected());
      await pg.exec((await migrationText('0042_service_billing.sql')).replaceAll('--> statement-breakpoint', ''));
      const t = await pg.query<{ n: number }>(`select count(*)::int as n from pg_class where relname in ('service_prices', 'task_charges', 'certificate_renewals') and relforcerowsecurity`);
      expect(t.rows[0]!.n).toBe(3);
    } finally {
      await pg.close();
    }
  }, 120_000);

  it('0042 no catálogo: ENABLE + FORCE, uma política (USING = WITH CHECK, fail closed), CRUD só a effinance_app, nada ao login da API nem a PUBLIC, FKs compostas em cascata, sem coluna de texto (sem dado pessoal)', async () => {
    const policy = "(workspace_id = (NULLIF(current_setting('app.workspace_id'::text, true), ''::text))::uuid)";
    for (const table of NEW_TABLES) {
      const [t] = await rows<{ rls: boolean; force: boolean }>(sql`
        select relrowsecurity as rls, relforcerowsecurity as force from pg_class where oid = ${`public.${table}`}::regclass`);
      expect(t, table).toEqual({ rls: true, force: true });
      const pols = await rows<{ qual: string; chk: string; cmd: string; roles: string }>(sql`
        select pg_get_expr(polqual, polrelid) as qual, pg_get_expr(polwithcheck, polrelid) as chk, polcmd::text as cmd, polroles::text as roles
          from pg_policy where polrelid = ${`public.${table}`}::regclass`);
      expect(pols, table).toEqual([{ qual: policy, chk: policy, cmd: '*', roles: '{0}' }]);
      const grants = await rows<{ grantee: string; privs: string }>(sql`
        select grantee, string_agg(privilege_type, ',' order by privilege_type) as privs from information_schema.role_table_grants
         where table_schema = 'public' and table_name = ${table} and grantee <> current_user group by grantee order by grantee`);
      expect(grants, table).toEqual([{ grantee: 'effinance_app', privs: 'DELETE,INSERT,SELECT,UPDATE' }]);
      const types = await rows<{ column_name: string; data_type: string }>(sql`
        select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = ${table}`);
      expect(types.filter((c) => !['uuid', 'date', 'bigint', 'timestamp with time zone'].includes(c.data_type)), table).toEqual([]);
    }
    const fks = await rows<{ t: string; def: string }>(sql`
      select conrelid::regclass::text as t, pg_get_constraintdef(oid) as def from pg_constraint
       where contype = 'f' and conrelid::regclass::text in ('service_prices', 'task_charges', 'certificate_renewals') order by 1, 2`);
    expect(fks.map((f) => `${f.t}: ${f.def}`)).toEqual([
      'certificate_renewals: FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE',
      'certificate_renewals: FOREIGN KEY (workspace_id, client_id) REFERENCES contacts(workspace_id, id) ON DELETE CASCADE',
      'service_prices: FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE',
      'service_prices: FOREIGN KEY (workspace_id, category_id) REFERENCES task_categories(workspace_id, id) ON DELETE CASCADE',
      'task_charges: FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE',
      'task_charges: FOREIGN KEY (workspace_id, task_id) REFERENCES tasks(workspace_id, id) ON DELETE CASCADE',
    ]);
    // A migração não concede nada a PUBLIC nem ao login, sem SECURITY DEFINER / DISABLE / BYPASSRLS.
    const text = (await migrationText('0042_service_billing.sql')).replace(/--.*$/gm, '');
    expect(text).not.toMatch(/SECURITY DEFINER|DISABLE ROW LEVEL|NO FORCE|BYPASSRLS|TO PUBLIC|effinance_api|TO efficio\b/i);
    expect(text.match(/GRANT [^;]+;/g)).toEqual(NEW_TABLES.map(() => expect.stringMatching(/^GRANT SELECT, INSERT, UPDATE, DELETE ON "\w+" TO effinance_app;$/)));
  });

  /** An office whose client's certificate expires in 7 days (renewal task), priced and concluded (charge). */
  async function billedOffice(name: string, doc: string) {
    const owner = await registerUser(app, name);
    const ws = await workspaceOf(owner);
    const today = todayIn(TASK_TIME_ZONE);
    const res = await owner.post('/clients', {
      name: `${name} Cliente Ltda`, document: doc, taxRegime: 'presumed_profit', contractStartDate: '2025-01-01', openedAt: '2020-01-01',
      documents: [{ kind: 'digital_certificate', expiresAt: addISODays(today, 7), customName: null, note: 'A1' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = res.body.id as string;
    const cert = ((await owner.get('/service-prices')).body.items as { categoryId: string; categoryName: string }[]).find((i) => i.categoryName === 'Certificado digital')!;
    expect((await owner.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000 })).status).toBe(200);
    const [task] = await rows<{ id: string }>(sql`select id from tasks where client_id = ${client}`);
    expect(task, 'tarefa de renovação criada').toBeDefined();
    expect((await owner.patch(`/tasks/${task!.id}/status`, { status: 'done' })).status).toBe(200);
    const [charge] = await rows<{ id: string; transaction_id: string }>(sql`select id, transaction_id from task_charges where task_id = ${task!.id}`);
    const [price] = await rows<{ id: string }>(sql`select id from service_prices where workspace_id = ${ws}`);
    const [renewal] = await rows<{ id: string; task_id: string }>(sql`select id, task_id from certificate_renewals where client_id = ${client}`);
    expect(charge?.transaction_id).toBeTruthy();
    expect(renewal?.task_id).toBe(task!.id);
    return { owner, ws, client, taskId: task!.id, categoryId: cert.categoryId, chargeId: charge!.id, txId: charge!.transaction_id, priceId: price!.id, renewalId: renewal!.id };
  }

  const asApp = <T>(ws: string, fn: (tx: Parameters<Parameters<App['db']['transaction']>[0]>[0]) => Promise<T>) =>
    app.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('role', 'effinance_app', true)`);
      await tx.execute(sql`select set_config('app.workspace_id', ${ws}, true)`);
      return fn(tx);
    });

  it('como effinance_app: A não vê nem grava linhas de B nas três tabelas; FK composta recusa categoria, tarefa e cliente de B; task_charges.transaction_id aceita id de lançamento de outro escritório (sem FK, ninguém o lê)', async () => {
    const a = await billedOffice('Escritório A', '11.222.333/0001-81');
    const b = await billedOffice('Escritório B', '45.723.174/0001-10');
    for (const table of NEW_TABLES) {
      const seen = await asApp(a.ws, (tx) => executeRows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)} where workspace_id <> ${a.ws}`));
      expect(seen, table).toEqual([{ n: 0 }]);
      const moved = await pgFailure(asApp(a.ws, (tx) => tx.execute(sql`update ${sql.identifier(table)} set workspace_id = ${b.ws} where workspace_id = ${a.ws}`)));
      expect(moved?.code, table).toBe('42501');
    }
    // Linha de A apontando para registro de B: a FK composta (workspace_id, id) recusa.
    expect((await pgFailure(asApp(a.ws, (tx) => tx.execute(sql`insert into service_prices (workspace_id, category_id, amount, start_date, end_date) values (${a.ws}, ${b.categoryId}, 100, '2026-01-01', '2026-12-31')`))))?.code).toBe('23503');
    expect((await pgFailure(asApp(a.ws, (tx) => tx.execute(sql`insert into task_charges (workspace_id, task_id, amount) values (${a.ws}, ${b.taskId}, 100)`))))?.code).toBe('23503');
    expect((await pgFailure(asApp(a.ws, (tx) => tx.execute(sql`insert into certificate_renewals (workspace_id, client_id, expires_at) values (${a.ws}, ${b.client}, '2027-01-01')`))))?.code).toBe('23503');
    // Sem FK (de propósito): o id de um lançamento de B é aceito em A. Só o servidor grava a coluna e
    // nenhum código a lê (service-billing/service.ts:162 é a única escrita); um leitor futuro passa pelo RLS.
    const foreign = await pgFailure(asApp(a.ws, (tx) => tx.execute(sql`update task_charges set transaction_id = ${b.txId} where id = ${a.chargeId}`)));
    expect(foreign).toBeNull();
  });

  it('exclusões: tarefa excluída leva a cobrança (o lançamento em aberto sai junto, auditoria 13/12/2026 L-02) e deixa certificate_renewals.task_id pendurado (sem nova tarefa para o mesmo vencimento); cliente excluído leva a renovação; escritório excluído não deixa linha nas três tabelas', async () => {
    const a = await billedOffice('Ana Exclusão', '11.222.333/0001-81');
    expect((await a.owner.del(`/tasks/${a.taskId}`)).status).toBe(204);
    expect(await rows(sql`select 1 from task_charges where id = ${a.chargeId}`)).toEqual([]);
    expect(await rows(sql`select 1 from transactions where id = ${a.txId}`)).toEqual([]);
    const [renewal] = await rows<{ task_id: string }>(sql`select task_id from certificate_renewals where id = ${a.renewalId}`);
    expect(renewal!.task_id).toBe(a.taskId); // pendurado: aponta para tarefa que não existe mais
    expect(await rows(sql`select 1 from tasks where id = ${a.taskId}`)).toEqual([]);
    // Salvar o cliente de novo não recria a tarefa daquele vencimento (decisão do produto).
    expect(await rows(sql`select 1 from tasks where client_id = ${a.client}`)).toEqual([]);

    // Cliente sem tarefas nem lançamentos pode ser excluído: a renovação vai junto (cascata).
    expect((await a.owner.del(`/clients/${a.client}`)).status).toBe(204);
    expect(await rows(sql`select 1 from certificate_renewals where client_id = ${a.client}`)).toEqual([]);

    // Excluir a conta da dona (único escritório) apaga as três tabelas do escritório.
    const b = await billedOffice('Bia Escritório', '45.723.174/0001-10');
    expect((await b.owner.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    for (const table of NEW_TABLES) expect(await rows(sql`select 1 from ${sql.identifier(table)} where workspace_id = ${b.ws}`), table).toEqual([]);
  });

  it('FALHA (Baixa): a exportação LGPD do escritório não traz a Tabela de serviços, as cobranças de tarefa nem as renovações de certificado (0042)', async () => {
    const a = await billedOffice('Ana Exporta', '11.222.333/0001-81');
    const exported = await a.owner.get('/workspaces/current/export');
    expect(exported.status).toBe(200);
    const text = JSON.stringify(exported.body);
    // client_fees continua exportada inteira (com start_date/end_date/due_day da 0041).
    expect(exported.body.clientFees ?? []).toEqual(expect.any(Array));
    expect({
      service_prices: text.includes(a.priceId),
      task_charges: text.includes(a.chargeId),
      certificate_renewals: text.includes(a.renewalId),
    }).toEqual({ service_prices: true, task_charges: true, certificate_renewals: true });
  });

  it('FALHA (Baixa): vigência nova pelo padrão (addFee/reajuste: twelveMonthsFrom do fim anterior) diverge de feePeriod para contrato em 29/02 — a 4ª termina 27/02/2028 (feePeriod: 28/02) e a 5ª começa 28/02/2028 (29/02); daí mudar o início do contrato deixa de mover as vigências', async () => {
    const owner = await registerUser(app, 'Ana Bissexto');
    const id = await createClient(owner, { tradeName: 'Bissexto Ltda', contractStartDate: '2024-02-29' });
    for (let i = 0; i < 5; i++) {
      const res = await owner.post(`/clients/${id}/fees`, { amount: 100_000, employeeFee: 0, discountBps: 0, feeExempt: false, employeeFeeExempt: false });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const items = ((await owner.get(`/clients/${id}/fees`)).body.items as { index: number; startDate: string; endDate: string }[]).sort((x, y) => x.index - y.index);
    expect(items.map((f) => [f.index, f.startDate, f.endDate])).toEqual(
      Array.from({ length: 5 }, (_, i) => [i, feePeriod('2024-02-29', i).startDate, feePeriod('2024-02-29', i).endDate]),
    );
  });
});
