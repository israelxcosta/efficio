// Boletos Bradesco em lote: o banco (0046) e a configuração de cobrança.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { admin, createAccount, createTestApp, registerUser, resetDb, type Client } from './helpers';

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
