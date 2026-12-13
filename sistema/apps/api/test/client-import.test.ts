// Importação do cadastro de clientes por CNPJ (dono, 13/12/2026): POST /clients/import/preview mostra o
// que muda em cada empresa; POST /clients/import aplica só as linhas sem erro, só as células preenchidas.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CLIENT_IMPORT_COLUMNS } from '@effinance/shared';
import type { App } from '../src/app';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { cnpj, createClient, member } from './task-helpers';

let app: App;
let ana: Client;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  ana = await registerUser(app, 'Ana Dona');
});

const header = CLIENT_IMPORT_COLUMNS.map((c) => c.header);
const sheet = (...rows: Record<string, string>[]) => '﻿' + [header, ...rows.map((r) => header.map((h) => r[h] ?? ''))].map((r) => r.join(';')).join('\r\n');
const documentOf = async (c: Client, id: string) => (await c.get(`/clients/${id}`)).body;

async function clientWithCnpj(c: Client, name: string) {
  const id = await createClient(c, { name, taxRegime: 'presumed_profit' });
  return { id, cnpj: (await documentOf(c, id)).document as string };
}

describe('importar cadastro por CNPJ', () => {
  it('prévia mostra o que muda (o exemplo do dono: data na coluna Certificado vira o vencimento) e não grava nada', async () => {
    const padaria = await clientWithCnpj(ana, 'Padaria Pão Dourado Ltda');
    const content = sheet({ CNPJ: padaria.cnpj, 'Certificado digital': '25/12/2026', 'E-mail': 'contato@padaria.com.br', 'Telefone do sócio': '(31) 99999-8888' });
    const res = await ana.post('/clients/import/preview', { content });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.summary).toEqual({ ready: 1, unchanged: 0, notFound: 0, withErrors: 0 });
    expect(res.body.rows[0]).toMatchObject({
      line: 2,
      cnpj: padaria.cnpj,
      client: { id: padaria.id, name: 'Padaria Pão Dourado Ltda' },
      errors: [],
      changes: [
        { column: 'E-mail', from: null, to: 'contato@padaria.com.br' },
        { column: 'Telefone do sócio', from: null, to: '(31) 99999-8888' },
        { column: 'Certificado digital', from: null, to: '25/12/2026' },
      ],
    });
    const after = await documentOf(ana, padaria.id);
    expect(after.email).toBeNull();
    expect(after.documents).toEqual([]);
  });

  it('importa só as células preenchidas; o vencimento atualiza o documento que já existe (mantém a observação)', async () => {
    const padaria = await clientWithCnpj(ana, 'Padaria Pão Dourado Ltda');
    expect((await ana.put(`/clients/${padaria.id}/documents`, { documents: [{ kind: 'digital_certificate', expiresAt: '2026-01-10', note: 'A1 Certisign' }] })).status).toBe(200);
    expect((await ana.patch(`/clients/${padaria.id}/registration`, { phone: '3133334444', city: 'Belo Horizonte' })).status).toBe(200);

    const content = sheet({ CNPJ: padaria.cnpj, 'Certificado digital': '25/12/2026', 'CND federal': '30/06/2027', 'E-mail do sócio': 'socio@padaria.com.br', 'Regime tributário': 'Simples Nacional', 'Anexo do Simples': 'III' });
    const res = await ana.post('/clients/import', { content });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ updated: 1, unchanged: 0, skipped: 0, failed: [] });

    const after = await documentOf(ana, padaria.id);
    expect(after).toMatchObject({ phone: '3133334444', city: 'Belo Horizonte', responsibleEmail: 'socio@padaria.com.br', taxRegime: 'simples_nacional', simplesAnnex: 'III' });
    const docs = Object.fromEntries(after.documents.map((d: any) => [d.kind, [d.expiresAt, d.note]]));
    expect(docs).toEqual({ digital_certificate: ['2026-12-25', 'A1 Certisign'], cnd_federal: ['2027-06-30', null] });
    const actions = (await admin().execute(sql`select action from audit_logs where entity_id = ${padaria.id} order by created_at`)) as unknown as { action: string }[];
    expect(actions.map((a) => a.action)).toEqual(expect.arrayContaining(['client.registration_updated', 'client.documents_replaced']));
  });

  it('linha com erro, CNPJ não cadastrado, sem mudança e CNPJ repetido não são aplicados; as demais sim', async () => {
    const a = await clientWithCnpj(ana, 'Alfa Comércio Ltda');
    const b = await clientWithCnpj(ana, 'Beta Serviços Ltda');
    const c = await clientWithCnpj(ana, 'Gama Indústria Ltda');
    const content = sheet(
      { CNPJ: a.cnpj, 'E-mail': 'nao-e-email' },
      { CNPJ: cnpj(99_999_001), 'E-mail': 'x@y.com' },
      { CNPJ: b.cnpj, 'Razão social': 'Beta Serviços Ltda' },
      { CNPJ: c.cnpj, 'Nome fantasia': 'Gama' },
      { CNPJ: c.cnpj, 'Nome fantasia': 'Gama 2' },
      { CNPJ: a.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'), 'Regime tributário': 'Simples Nacional' },
    );
    const preview = (await ana.post('/clients/import/preview', { content })).body;
    expect(preview.rows.map((r: any) => [r.line, r.errors])).toEqual([
      [2, ['E-mail: E-mail inválido']],
      [3, []],
      [4, []],
      [5, []],
      [6, ['CNPJ: repetido na linha 5']],
      [7, ['CNPJ: repetido na linha 2', 'Anexo do Simples: informe o anexo para o regime Simples Nacional']],
    ]);
    expect(preview.rows[1].client).toBeNull();
    expect(preview.rows[2].changes).toEqual([]);
    expect(preview.summary).toEqual({ ready: 1, unchanged: 1, notFound: 1, withErrors: 3 });

    const res = (await ana.post('/clients/import', { content })).body;
    expect(res).toEqual({ updated: 1, unchanged: 1, skipped: 4, failed: [] });
    expect((await documentOf(ana, c.id)).tradeName).toBe('Gama');
    expect((await documentOf(ana, a.id)).email).toBeNull();
  });

  it('CNPJ de cliente de outro escritório conta como não cadastrado; quem não tem a permissão de clientes recebe 403', async () => {
    const outro = await registerUser(app, 'Dono B');
    const deB = await clientWithCnpj(outro, 'Cliente de B Ltda');
    const preview = (await ana.post('/clients/import/preview', { content: sheet({ CNPJ: deB.cnpj, 'E-mail': 'a@a.com' }) })).body;
    expect(preview.rows[0].client).toBeNull();
    expect((await ana.post('/clients/import', { content: sheet({ CNPJ: deB.cnpj, 'E-mail': 'a@a.com' }) })).body.updated).toBe(0);
    expect((await documentOf(outro, deB.id)).email).toBeNull();

    const carla = await member(app, ana, 'viewer', 'Carla Souza');
    expect((await ana.put(`/workspaces/current/members/${carla.userId}/permissions`, { overrides: { clients: false } })).status).toBe(200);
    expect((await carla.post('/clients/import/preview', { content: sheet({ CNPJ: deB.cnpj }) })).status).toBe(403);
    expect((await carla.post('/clients/import', { content: sheet({ CNPJ: deB.cnpj }) })).status).toBe(403);
  });

  it('arquivo sem a coluna CNPJ ou grande demais → 422/400', async () => {
    expect((await ana.post('/clients/import/preview', { content: 'Nome;E-mail\r\nA;a@a.com' })).status).toBe(422);
    expect((await ana.post('/clients/import/preview', { content: 'x'.repeat(1_000_001) })).status).toBe(400);
  });
});
