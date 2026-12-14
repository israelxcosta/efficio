// Boletos Bradesco em lote: o banco (0046) e a configuração de cobrança.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { executeRows } from '../src/lib/sql';
import { createClient } from './task-helpers';
import { admin, createAccount, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';

let app: App;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await resetDb(app);
  await app.close();
});

const TABLES = ['billing_settings', 'boletos', 'boleto_items', 'boleto_files'];

describe('banco (0046)', () => {
  it('RLS: as quatro tabelas têm ENABLE + FORCE e política por escritório', async () => {
    for (const table of TABLES) {
      const [rls] = (await admin().execute(
        sql`select relrowsecurity as on, relforcerowsecurity as forced from pg_class where relname = ${table}`,
      )) as unknown as { on: boolean; forced: boolean }[];
      expect(rls, table).toEqual({ on: true, forced: true });
      const policies = (await admin().execute(
        sql`select policyname from pg_policies where tablename = ${table}`,
      )) as unknown as { policyname: string }[];
      expect(policies.map((p) => p.policyname), table).toEqual([`${table}_tenant_isolation`]);
    }
  });
});

async function settingsBody(c: Client, overrides: Record<string, unknown> = {}) {
  return {
    agency: '1234',
    agencyDv: '5',
    account: '123456',
    accountDv: '7',
    carteira: '09',
    companyCode: '6112620',
    issuer: 'company',
    accountId: await createAccount(c),
    nextNossoNumero: 1,
    fineBps: 200,
    interestMonthlyBps: 100,
    ...overrides,
  };
}

async function editor(owner: Client, email: string): Promise<Client> {
  const invite = await owner.post('/workspaces/current/invites', { email, role: 'editor' });
  expect(invite.status).toBe(201);
  const guest = await registerUser(app, 'Editora', email);
  const accepted = await guest.post(`/invites/${invite.body.inviteUrl.split('/convite/')[1]}/accept`);
  expect(accepted.status).toBe(200);
  return guest;
}

describe('configuração de cobrança', () => {
  it('sem configuração devolve os padrões; o dono grava e lê de volta', async () => {
    const owner = await registerUser(app, 'Dona Boletos');
    const empty = await owner.get('/boletos/settings');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ configured: false, fineBps: 200, interestMonthlyBps: 100, carteira: '09', issuer: 'company' });

    const saved = await owner.put('/boletos/settings', await settingsBody(owner));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ configured: true, agency: '1234', companyCode: '00000000000006112620', nextRemessaSeq: 1 });
    const again = await owner.put('/boletos/settings', await settingsBody(owner, { agencyDv: null, nextNossoNumero: 50, fineBps: 0 }));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ agencyDv: null, nextNossoNumero: 50, fineBps: 0 });
    expect((await owner.get('/boletos/settings')).body.nextNossoNumero).toBe(50);
  });

  it('companyCode: 21 dígitos ou não numérico dá 400', async () => {
    const owner = await registerUser(app, 'Dona Código');
    for (const companyCode of ['1'.repeat(21), '12a', '']) {
      const res = await owner.put('/boletos/settings', await settingsBody(owner, { companyCode }));
      expect(res.status, companyCode).toBe(400);
    }
    const full = await owner.put('/boletos/settings', await settingsBody(owner, { companyCode: '1'.repeat(20) }));
    expect(full.status).toBe(200);
    expect(full.body.companyCode).toBe('1'.repeat(20));
  });

  it('colaborador sem finance leva 403; editor sem office leva 403 ao gravar mas lê', async () => {
    const owner = await registerUser(app, 'Dona Permissões');
    const invite = await owner.post('/workspaces/current/invites', { email: 'colab@teste.com', role: 'viewer' });
    const viewer = await registerUser(app, 'Colaboradora', 'colab@teste.com');
    expect((await viewer.post(`/invites/${invite.body.inviteUrl.split('/convite/')[1]}/accept`)).status).toBe(200);
    expect((await viewer.get('/boletos/settings')).status).toBe(403);
    expect((await viewer.put('/boletos/settings', await settingsBody(owner))).status).toBe(403);

    // An editor has `finance` (reads) but not `office` (the owner's key): saving is refused.
    const ed = await editor(owner, 'editora@teste.com');
    expect((await ed.get('/boletos/settings')).status).toBe(200);
    expect((await ed.put('/boletos/settings', await settingsBody(ed))).status).toBe(403);
  });

  it('conta de outro escritório dá 404', async () => {
    const owner = await registerUser(app, 'Dona A');
    const other = await registerUser(app, 'Dona B');
    const foreign = await createAccount(other);
    const res = await owner.put('/boletos/settings', await settingsBody(owner, { accountId: foreign }));
    expect(res.status).toBe(404);
  });
});

describe('auditoria e contador', () => {
  it('grava billing_settings.updated com os nomes dos campos alterados, nunca os valores', async () => {
    const owner = await registerUser(app, 'Dona Auditoria');
    const body = await settingsBody(owner);
    expect((await owner.put('/boletos/settings', body)).status).toBe(200);
    expect((await owner.put('/boletos/settings', { ...body, fineBps: 150, agency: '4321' })).status).toBe(200);
    const rows = await executeRows<{ metadata: { fields: string[] } }>(
      admin(),
      sql`select metadata from audit_logs where action = 'billing_settings.updated' and user_id = ${owner.userId} order by created_at`,
    );
    expect(rows).toHaveLength(2);
    expect([...rows[1]!.metadata.fields].sort()).toEqual(['agency', 'fineBps']);
    expect(JSON.stringify(rows)).not.toMatch(/4321|6112620/);
  });

  it('o próximo nosso número não anda para trás: 422 se <= o maior já emitido', async () => {
    const owner = await registerUser(app, 'Dona Contador');
    const body = await settingsBody(owner);
    expect((await owner.put('/boletos/settings', body)).status).toBe(200);
    const me = await owner.get('/auth/me');
    await seedBoletos(owner, me.body.workspace.id);
    const low = await owner.put('/boletos/settings', { ...body, nextNossoNumero: 7 });
    expect(low.status).toBe(422);
    expect(low.body.message).toBe('O próximo nosso número deve ser maior que 7');
    expect((await owner.put('/boletos/settings', { ...body, nextNossoNumero: 8 })).status).toBe(200);
  });
});

/** One boleto (nosso número 7) with its file and item, inserted through the system connection. */
async function seedBoletos(owner: Client, ws: string) {
  const clientId = await createClient(owner);
  const [tx] = await executeRows<{ id: string }>(
    admin(),
    sql`insert into transactions (workspace_id, type, description, amount, date) values (${ws}, 'income', 'Honorários', 10000, '2026-12-10') returning id`,
  );
  const [file] = await executeRows<{ id: string }>(
    admin(),
    sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', 'CB.REM', 'x', 'abc') returning id`,
  );
  const [boleto] = await executeRows<{ id: string }>(
    admin(),
    sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
        values (${ws}, ${clientId}, 7, '2026-12-20', 10000, 'sent', ${file!.id}) returning id`,
  );
  await admin().execute(
    sql`insert into boleto_items (workspace_id, boleto_id, transaction_id, amount, description)
        values (${ws}, ${boleto!.id}, ${tx!.id}, 10000, 'Honorários')`,
  );
  return { txId: tx!.id };
}

describe('exclusão do escritório (FKs restrict)', () => {
  it('apagar a conta leva as quatro tabelas junto; apagar a transação de um item ativo é barrado', async () => {
    const owner = await registerUser(app, 'Dona Exclusão');
    const body = await settingsBody(owner);
    expect((await owner.put('/boletos/settings', body)).status).toBe(200);
    const ws = (await owner.get('/auth/me')).body.workspace.id as string;
    const { txId } = await seedBoletos(owner, ws);
    await expect(admin().execute(sql`delete from transactions where id = ${txId}`)).rejects.toThrow();

    expect((await owner.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    for (const table of TABLES) {
      const left = await executeRows(admin(), sql`select 1 from ${sql.identifier(table)} where workspace_id = ${ws}`);
      expect(left, table).toEqual([]);
    }
  });
});
