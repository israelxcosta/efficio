import zlib from 'node:zlib';
// Boletos Bradesco em lote: o banco (0046) e a configuração de cobrança.

import { sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { addDays, isValidCPF, TASK_TIME_ZONE } from '@effinance/shared';
import { todayIn } from '../src/lib/clock';
import { executeRows } from '../src/lib/sql';
import { cnpj, createClient } from './task-helpers';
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

/** The drawn text of a pdf-lib PDF: every content stream inflated (text is written as WinAnsi hex strings). */
function pdfTextHex(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  let out = '';
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const start = m.index! + m[0].length;
    const end = raw.indexOf('endstream', start);
    try {
      out += zlib.inflateSync(pdf.subarray(start, end)).toString('latin1');
    } catch {
      // not a Flate stream (images, fonts)
    }
  }
  return out.toUpperCase();
}
// WinAnsi: the en dash is 0x96.
const hexOf = (text: string) => Buffer.from(text.replace(/\u2013/g, '\x96'), 'latin1').toString('hex').toUpperCase();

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

describe('exclusão do escritório e FKs', () => {
  it('apagar a conta leva as quatro tabelas junto; apagar a transação deixa o item sem lançamento (SET NULL só da coluna)', async () => {
    const owner = await registerUser(app, 'Dona Exclusão');
    const body = await settingsBody(owner);
    expect((await owner.put('/boletos/settings', body)).status).toBe(200);
    const ws = (await owner.get('/auth/me')).body.workspace.id as string;
    const { txId } = await seedBoletos(owner, ws);
    await admin().execute(sql`delete from transactions where id = ${txId}`);
    const [kept] = await executeRows<{ workspace_id: string | null; transaction_id: string | null }>(admin(), sql`select workspace_id, transaction_id from boleto_items where workspace_id = ${ws}`);
    expect(kept).toEqual({ workspace_id: ws, transaction_id: null });

    expect((await owner.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    for (const table of TABLES) {
      const left = await executeRows(admin(), sql`select 1 from ${sql.identifier(table)} where workspace_id = ${ws}`);
      expect(left, table).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Prévia e remessa (hoje fixo: 2026-10-20; honorário de 10/2026 vence em 10/11)
// ---------------------------------------------------------------------------

let docSeed = 31_000_000;
async function billedClient(c: Client, over: Record<string, unknown> = {}, fee = { amount: 100000, employeeFee: 5000, discountBps: 500 }) {
  docSeed += 7;
  const res = await c.post('/clients', {
    name: `Empresa ${docSeed} Ltda`,
    tradeName: `Empresa ${docSeed}`,
    document: cnpj(docSeed),
    taxRegime: 'simples_nacional',
    simplesAnnex: 'III',
    contractStartDate: '2026-03-01',
    zipCode: '01311902',
    street: 'Avenida Paulista',
    number: '1000',
    complement: 'Sala 4',
    district: 'Bela Vista',
    ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect((await c.post(`/clients/${res.body.id}/fees`, fee)).status).toBe(201);
  return { id: res.body.id as string, name: res.body.name as string };
}

async function seedBilling(c: Client) {
  const accountId = await createAccount(c);
  expect((await c.put('/boletos/settings', await settingsBody(c, { accountId }))).status).toBe(200);
  return accountId;
}

const PERIOD = { from: '2026-11-01', to: '2026-11-30' };
const q = (extra = '') => `/boletos/preview?from=${PERIOD.from}&to=${PERIOD.to}${extra}`;

/** Honorário 10/2026 (due 10/11, after today) + 3 empregados + a service entry the same day. */
async function chargeOctober(c: Client, accountId: string, client: { id: string; name: string }) {
  // Generating twice is harmless: what exists is skipped, so the fee is read from the list.
  expect((await c.post('/fee-charges/generate', { competence: '2026-10' })).status).toBeLessThan(300);
  const list = (await c.get('/transactions?type=income&pageSize=200')).body.items as any[];
  const found = list.find((t) => t.contactId === client.id && t.feeKind === 'fee');
  const fee = { transactionId: found.id as string, dueDate: found.date as string };
  expect((await c.post(`/fee-charges/${fee.transactionId}/employees`, { employees: 3 })).status).toBe(200);
  const svc = await c.post('/transactions', {
    type: 'income',
    description: `Certificado digital - ${client.name}`,
    amount: 20000,
    date: fee.dueDate,
    accountId,
    contactId: client.id,
  });
  expect(svc.status, JSON.stringify(svc.body)).toBe(201);
  return { feeId: fee.transactionId as string, dueDate: fee.dueDate as string };
}

describe('prévia', () => {
  it('agrupa por cliente e vencimento, descreve as linhas e calcula o desconto', async () => {
    const c = await registerUser(app, 'Dona Prévia');
    const accountId = await seedBilling(c);
    const client = await billedClient(c);
    const { dueDate } = await chargeOctober(c, accountId, client);
    expect((await c.post('/transactions', { type: 'income', description: 'Avulsa', amount: 7000, date: '2026-11-25', accountId, contactId: client.id })).status).toBe(201);

    const res = await c.get(q());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.items).toHaveLength(2);
    const group = res.body.items.find((i: any) => i.dueDate === dueDate);
    expect(group.key).toBe(`${client.id}:${dueDate}`);
    expect(group.lines.map((l: any) => l.description)).toEqual(['Honorário 10/2026', 'Empregados (3) 10/2026', `Certificado digital - ${client.name}`]);
    expect(group.amount).toBe(100000 + 15000 + 20000);
    expect(group.discount).toBe(5000);
    expect(group.problems).toEqual([]);
    expect(res.body.total).toBe(142000);
  });

  it('sem desconto na vigência o desconto é 0; clientIds filtra e ignora cliente de outro escritório', async () => {
    const c = await registerUser(app, 'Dona Filtro');
    const accountId = await seedBilling(c);
    const a = await billedClient(c, {}, { amount: 100000, employeeFee: 5000 } as any);
    const b = await billedClient(c);
    await chargeOctober(c, accountId, a);
    const other = await registerUser(app, 'Outra Dona');
    const foreign = await billedClient(other);

    const all = await c.get(q());
    expect(all.body.items.map((i: any) => i.client.id).sort()).toEqual([a.id, b.id].sort());
    expect(all.body.items.find((i: any) => i.client.id === a.id).discount).toBe(0);
    const only = await c.get(q(`&clientIds=${a.id}`));
    expect(only.body.items.map((i: any) => i.client.id)).toEqual([a.id]);
    const mixed = await c.get(q(`&clientIds=${a.id},${foreign.id}`));
    expect(mixed.body.items.map((i: any) => i.client.id)).toEqual([a.id]);
    const foreignOnly = await c.get(q(`&clientIds=${foreign.id}`));
    expect(foreignOnly.body.items).toEqual([]);
  });

  it('período maior que 400 dias dá 400', async () => {
    const c = await registerUser(app, 'Dona Período');
    expect((await c.get('/boletos/preview?from=2025-01-01&to=2026-12-31')).status).toBe(400);
  });
});

describe('remessa', () => {
  async function setup(name: string) {
    const c = await registerUser(app, name);
    const accountId = await seedBilling(c);
    return { c, accountId };
  }

  it('cliente sem CEP fica com problema e fora da remessa', async () => {
    const { c, accountId } = await setup('Dona CEP');
    const noZip = await billedClient(c, { zipCode: undefined });
    await chargeOctober(c, accountId, noZip);
    const prev = await c.get(q());
    expect(prev.body.items[0].problems).toEqual(['no_zip']);
    const gen = await c.post('/boletos/remessa', { ...PERIOD, keys: [prev.body.items[0].key] });
    expect(gen.status).toBe(422);
  });

  it('gera o arquivo, avança o nosso número, baixa e rejeita a repetição; outro escritório leva 404', async () => {
    const { c, accountId } = await setup('Dona Remessa');
    const one = await billedClient(c);
    const two = await billedClient(c);
    await chargeOctober(c, accountId, one);
    await chargeOctober(c, accountId, two);
    const prev = await c.get(q());
    const keys = prev.body.items.map((i: any) => i.key);
    expect(keys.length).toBeGreaterThanOrEqual(1);
    const gen = await c.post('/boletos/remessa', { ...PERIOD, keys });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    expect(gen.body.boletos).toBe(keys.length);
    expect(gen.body.name).toBe('CB201001.REM');

    const file = await c.get(`/boletos/files/${gen.body.fileId}/download`);
    expect(file.status).toBe(200);
    expect(file.raw.headers['content-type']).toBe('text/plain; charset=us-ascii');
    expect(file.raw.headers['content-disposition']).toBe('attachment; filename="CB201001.REM"');
    const lines = file.raw.body.split('\r\n').filter((l) => l !== '' && l !== '\x1A');
    expect(lines).toHaveLength(1 + keys.length * 2 + 1);
    expect(lines[0]!.startsWith('01REMESSA')).toBe(true);
    expect(lines.at(-1)![0]).toBe('9');

    const settings = await c.get('/boletos/settings');
    expect(settings.body).toMatchObject({ nextNossoNumero: 1 + keys.length, nextRemessaSeq: 2 });
    const again = await c.post('/boletos/remessa', { ...PERIOD, keys });
    expect(again.status).toBe(422);

    const other = await registerUser(app, 'Outra Dona Remessa');
    expect((await other.get(`/boletos/files/${gen.body.fileId}/download`)).status).toBe(404);
  });

  it('PDF do boleto: a fatura lista os valores vencidos do cliente fora deste boleto, por competência ("Boletos em aberto")', async () => {
    const { c, accountId } = await setup('Dona Pendências');
    const one = await billedClient(c);
    await chargeOctober(c, accountId, one);
    // Dois atrasados do cliente (agosto e setembro), não pagos e fora do boleto.
    for (const [date, amount] of [['2026-08-10', 25000], ['2026-09-10', 27500]] as const) {
      const t = await c.post('/transactions', { type: 'income', description: `Honorário ${date.slice(5, 7)}/2026`, amount, date, accountId, contactId: one.id });
      expect(t.status, JSON.stringify(t.body)).toBe(201);
    }
    const keys = (await c.get(q())).body.items.map((i: any) => i.key);
    expect((await c.post('/boletos/remessa', { ...PERIOD, keys })).status).toBe(201);
    const [boleto] = (await c.get('/boletos')).body.items;
    const pdf = await c.get(`/boletos/${boleto.id}/pdf`);
    expect(pdf.status).toBe(200);
    const text = pdfTextHex(Buffer.from(pdf.raw.rawPayload));
    expect(text).toContain(hexOf('Boletos em aberto'));
    expect(text).toContain(hexOf('08/2026 \u2013 R$ 250,00 | 09/2026 \u2013 R$ 275,00'));
  });

  it('PDF do boleto (empresa emite): um por boleto e o da remessa inteira; outro escritório 404; baixado não sai', async () => {
    const { c, accountId } = await setup('Dona PDF');
    const one = await billedClient(c);
    const two = await billedClient(c);
    await chargeOctober(c, accountId, one);
    await chargeOctober(c, accountId, two);
    const keys = (await c.get(q())).body.items.map((i: any) => i.key);
    const gen = await c.post('/boletos/remessa', { ...PERIOD, keys });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    const list = (await c.get('/boletos')).body.items;
    expect(list).toHaveLength(keys.length);

    const single = await c.get(`/boletos/${list[0].id}/pdf`);
    expect(single.status).toBe(200);
    expect(single.raw.headers['content-type']).toBe('application/pdf');
    // RAZAOSOCIAL-COMPETENCIA-VALOR-VENCIMENTO.pdf (owner, 18/12/2026).
    const first = list[0];
    const [dd, mm, yyyy] = [first.dueDate.slice(8, 10), first.dueDate.slice(5, 7), first.dueDate.slice(0, 4)];
    const value = `${Math.floor(first.amount / 100)},${String(first.amount % 100).padStart(2, '0')}`;
    expect(first.competence).toBe('2026-10');
    expect(single.raw.headers['content-disposition']).toBe(
      `attachment; filename="${first.client.name.toUpperCase()}-10.2026-${value}-${dd}.${mm}.${yyyy}.pdf"`,
    );
    expect((await PDFDocument.load(single.raw.rawPayload)).getPageCount()).toBe(1);

    // The remessa (owner, 18/12/2026): a ZIP with one PDF per boleto, each with the single download's name.
    const all = await c.get(`/boletos/files/${gen.body.fileId}/pdf`);
    expect(all.status).toBe(200);
    expect(all.raw.headers['content-type']).toBe('application/zip');
    expect(all.raw.headers['content-disposition']).toBe('attachment; filename="boletos-CB201001.zip"');
    const zip = Buffer.from(all.raw.rawPayload);
    const entries: { name: string; data: Buffer }[] = [];
    for (let at = 0; zip.readUInt32LE(at) === 0x04034b50; ) {
      const size = zip.readUInt32LE(at + 18);
      const nameLen = zip.readUInt16LE(at + 26);
      const extraLen = zip.readUInt16LE(at + 28);
      const start = at + 30 + nameLen + extraLen;
      entries.push({ name: zip.subarray(at + 30, at + 30 + nameLen).toString('utf8'), data: zip.subarray(start, start + size) });
      at = start + size;
    }
    expect(entries).toHaveLength(keys.length);
    expect(entries.map((e) => e.name)).toContain(`${first.client.name.toUpperCase()}-10.2026-${value}-${dd}.${mm}.${yyyy}.pdf`);
    for (const e of entries) {
      expect(e.name).toMatch(/^[^/\\]+-\d{2}\.\d{4}-\d+,\d{2}-\d{2}\.\d{2}\.\d{4}\.pdf$/);
      expect((await PDFDocument.load(e.data)).getPageCount()).toBe(1);
    }

    const stranger = await registerUser(app, 'Outra PDF');
    expect((await stranger.get(`/boletos/${list[0].id}/pdf`)).status).toBe(404);
    expect((await stranger.get(`/boletos/files/${gen.body.fileId}/pdf`)).status).toBe(404);

    await admin().execute(sql`update boletos set status = 'canceled' where id = ${list[0].id}`);
    expect((await c.get(`/boletos/${list[0].id}/pdf`)).status).toBe(422);
  });

  it('lançamento pago entre a prévia e o gerar não entra', async () => {
    const { c, accountId } = await setup('Dona Pago');
    const client = await billedClient(c);
    const { feeId } = await chargeOctober(c, accountId, client);
    const prev = await c.get(q());
    const group = prev.body.items[0];
    expect((await c.patch(`/transactions/${feeId}/paid`, { paid: true, paidAt: '2026-10-15' })).status).toBe(200);
    const gen = await c.post('/boletos/remessa', { ...PERIOD, keys: [group.key] });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    expect(gen.body.total).toBeLessThanOrEqual(group.amount - 100000);
    const items = await executeRows<{ n: number }>(admin(), sql`select count(*)::int as n from boleto_items where transaction_id = ${feeId}`);
    expect(items[0]!.n).toBe(0);
  });

  it('sem configuração dá 422', async () => {
    const c = await registerUser(app, 'Dona Sem Config');
    const res = await c.post('/boletos/remessa', { ...PERIOD, keys: ['x:2026-10-10'] });
    expect(res.status).toBe(422);
    expect(res.body.message).toBe('Configure a cobrança em Configurações › Cobrança');
  });
});

const lineLengths = (text: string) => text.replace('\x1A', '').split('\r\n').filter((l) => l !== '');

describe('remessa: regras de bloqueio e baixa', () => {
  async function setup(name: string) {
    const c = await registerUser(app, name);
    const accountId = await seedBilling(c);
    const ws = (await c.get('/auth/me')).body.workspace.id as string;
    return { c, accountId, ws };
  }

  /** A registered boleto of `client`, with its baixa requested and not yet sent. */
  async function pendingBaixa(ws: string, clientId: string, nosso: number) {
    const [file] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', ${`OLD${nosso}.REM`}, 'x', ${`h${nosso}`}) returning id`,
    );
    const [b] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id, cancel_requested_at)
          values (${ws}, ${clientId}, ${nosso}, '2026-11-10', 12345, 'cancel_requested', ${file!.id}, now()) returning id`,
    );
    return b!.id;
  }

  it('remessa só de baixa (keys vazio): cabeçalho, um detalhe 02 e trailer; não repete; pedido de novo é reenviado', async () => {
    const { c, ws } = await setup('Dona Baixa');
    const client = await billedClient(c);
    const id = await pendingBaixa(ws, client.id, 77);
    const first = await c.post('/boletos/remessa', { ...PERIOD, keys: [] });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ boletos: 0, total: 0 });
    const file = await c.get(`/boletos/files/${first.body.fileId}/download`);
    const lines = lineLengths(file.raw.body);
    expect(lines).toHaveLength(3);
    expect(lines[1]!.slice(108, 110)).toBe('02');
    expect(lines[1]!.slice(70, 81)).toBe('00000000077');
    expect((await c.get('/boletos/settings')).body.nextNossoNumero).toBe(1);

    expect((await c.post('/boletos/remessa', { ...PERIOD, keys: [] })).status).toBe(422);
    // The bank refused the baixa (back to registered) and the user asked again: the request clears the file.
    await admin().execute(sql`update boletos set cancel_sent_file_id = null, cancel_requested_at = now() where id = ${id}`);
    const again = await c.post('/boletos/remessa', { ...PERIOD, keys: [] });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body.name).toBe('CB201002.REM');
    expect(lineLengths((await c.get(`/boletos/files/${again.body.fileId}/download`)).raw.body)[1]!.slice(108, 110)).toBe('02');
  });

  it('vencimento anterior a hoje: past_due na prévia e fora da remessa', async () => {
    const { c, accountId } = await setup('Dona Vencido');
    const client = await billedClient(c);
    const post = (date: string) => c.post('/transactions', { type: 'income', description: `Serviço ${date}`, amount: 10000, date, accountId, contactId: client.id });
    expect((await post('2026-10-10')).status).toBe(201);
    expect((await post('2026-10-20')).status).toBe(201);
    expect((await post('2026-11-05')).status).toBe(201);
    const prev = await c.get('/boletos/preview?from=2026-10-01&to=2026-11-30');
    const by = Object.fromEntries(prev.body.items.map((i: any) => [i.dueDate, i.problems]));
    expect(by).toEqual({ '2026-10-10': ['past_due'], '2026-10-20': [], '2026-11-05': [] });
    const keys = prev.body.items.map((i: any) => i.key);
    const gen = await c.post('/boletos/remessa', { from: '2026-10-01', to: '2026-11-30', keys });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    expect(gen.body).toMatchObject({ boletos: 2, total: 20000 });
    const only = await c.post('/boletos/remessa', { from: '2026-10-01', to: '2026-11-30', keys: [`${client.id}:2026-10-10`] });
    expect(only.status).toBe(422);
  });

  it('cliente sem CPF/CNPJ: no_document e fora do arquivo; registros de 400 posições e razão social no cabeçalho', async () => {
    const { c, accountId, ws } = await setup('Dona Documento');
    await admin().execute(sql`insert into offices (workspace_id, legal_name) values (${ws}, 'Escritório Teste Ltda')`);
    const noDoc = await billedClient(c);
    // The registration form requires it, but older/imported clients may lack it.
    await admin().execute(sql`update contacts set document = null where id = ${noDoc.id}`);
    const ok = await billedClient(c);
    for (const client of [noDoc, ok]) {
      expect((await c.post('/transactions', { type: 'income', description: 'Serviço', amount: 10000, date: '2026-11-05', accountId, contactId: client.id })).status).toBe(201);
    }
    const prev = await c.get(q());
    const problems = Object.fromEntries(prev.body.items.map((i: any) => [i.client.id, i.problems]));
    expect(problems).toEqual({ [noDoc.id]: ['no_document'], [ok.id]: [] });
    const gen = await c.post('/boletos/remessa', { ...PERIOD, keys: prev.body.items.map((i: any) => i.key) });
    expect(gen.status).toBe(201);
    expect(gen.body.boletos).toBe(1);
    const lines = lineLengths((await c.get(`/boletos/files/${gen.body.fileId}/download`)).raw.body);
    expect(lines.every((l) => l.length === 400)).toBe(true);
    expect(lines[0]!.slice(46, 76)).toBe('ESCRITORIO TESTE LTDA'.padEnd(30, ' '));
    expect(lines.filter((l) => l[0] === '1')).toHaveLength(1);
  });
});

describe('lista, pedido de baixa e trava dos lançamentos', () => {
  async function setup(name: string) {
    const c = await registerUser(app, name);
    const accountId = await seedBilling(c);
    const ws = (await c.get('/auth/me')).body.workspace.id as string;
    return { c, accountId, ws };
  }

  /** A client's receivable inside a boleto (nosso número 123, DV 9 com carteira 09). */
  async function boletoWithTx(c: Client, ws: string, accountId: string, status = 'sent', nosso = 123) {
    const client = await billedClient(c);
    const created = await c.post('/transactions', {
      type: 'income', description: 'Serviço', amount: 10000, date: '2026-11-05', accountId, contactId: client.id,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const txIdOf = (Array.isArray(created.body) ? created.body[0] : created.body).id as string;
    const [file] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', ${`F${nosso}.REM`}, 'x', ${`s${nosso}`}) returning id`,
    );
    const [b] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
          values (${ws}, ${client.id}, ${nosso}, '2026-11-05', 10000, ${status}, ${file!.id}) returning id`,
    );
    await admin().execute(
      sql`insert into boleto_items (workspace_id, boleto_id, transaction_id, amount, description)
          values (${ws}, ${b!.id}, ${txIdOf}, 10000, 'Serviço')`,
    );
    return { client, txId: txIdOf, boletoId: b!.id };
  }

  it('lança 422 com o número do boleto ao editar valor, data ou cliente; categoria e observação seguem livres; pago à mão passa', async () => {
    const { c, ws, accountId } = await setup('Dona Trava');
    const { txId, boletoId } = await boletoWithTx(c, ws, accountId);
    const other = await billedClient(c);
    for (const patch of [{ amount: 12000 }, { date: '2026-11-06' }, { contactId: other.id }]) {
      const res = await c.put(`/transactions/${txId}`, patch);
      expect(res.status, JSON.stringify(patch)).toBe(422);
      expect(JSON.stringify(res.body)).toContain('boleto 00000000123-9');
    }
    expect((await c.put(`/transactions/${txId}`, { notes: 'combinado por e-mail' })).status).toBe(200);
    expect((await c.put(`/transactions/${txId}`, { amount: 10000 })).status).toBe(200);
    const del = await c.del(`/transactions/${txId}`);
    expect(del.status).toBe(422);
    expect(JSON.stringify(del.body)).toContain('boleto 00000000123-9');

    expect((await c.patch(`/transactions/${txId}/paid`, { paid: true })).status).toBeLessThan(300);
    const list = await c.get('/boletos');
    expect(list.body.items[0]).toMatchObject({ id: boletoId, status: 'sent' });

    // The bank took it down (retorno 09): editing and deleting are free again.
    await admin().execute(sql`update boletos set status = 'canceled' where id = ${boletoId}`);
    expect((await c.put(`/transactions/${txId}`, { amount: 12000 })).status).toBe(200);
  });

  /** Puts an existing receivable into a boleto of its own. */
  async function putInBoleto(ws: string, clientId: string, txId: string, amount: number, nosso: number, status = 'sent') {
    const [file] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', ${`P${nosso}.REM`}, 'x', ${`p${nosso}`}) returning id`,
    );
    const [b] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
          values (${ws}, ${clientId}, ${nosso}, '2026-12-05', ${amount}, ${status}, ${file!.id}) returning id`,
    );
    await admin().execute(
      sql`insert into boleto_items (workspace_id, boleto_id, transaction_id, amount, description)
          values (${ws}, ${b!.id}, ${txId}, ${amount}, 'Parcela')`,
    );
    return b!.id;
  }
  const seeNumber = (res: { status: number; body: unknown }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(JSON.stringify(res.body)).toContain('boleto 000000');
  };

  it('série parcelada com uma parcela futura no boleto: editar/excluir com escopo future/all dá 422; só categoria passa', async () => {
    const { c, ws, accountId } = await setup('Dona Série');
    const client = await billedClient(c);
    const res = await c.post('/transactions', {
      type: 'income', description: 'Parcelado', amount: 30000, date: '2026-12-05', accountId, contactId: client.id,
      recurrenceKind: 'installment', installments: 3,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const [first, , third] = res.body as any[];
    await putInBoleto(ws, client.id, third.id, 10000, 140);
    for (const scope of ['future', 'all']) {
      seeNumber(await c.put(`/transactions/${first.id}?scope=${scope}`, { amount: 20000 }));
      seeNumber(await c.del(`/transactions/${first.id}?scope=${scope}`));
    }
    // Only this occurrence ("one") does not touch the boleto's.
    expect((await c.put(`/transactions/${first.id}?scope=one`, { amount: 10001 })).status).toBe(200);
    const cats = (await c.get('/categories')).body as any[];
    const cat = cats.find((x) => x.type === 'income');
    expect((await c.put(`/transactions/${first.id}?scope=all`, { categoryId: cat.id })).status).toBe(200);
    // Anticipating moves the later unpaid installments' dates.
    seeNumber(await c.post(`/transactions/${first.id}/anticipate`, { date: '2026-11-20' }));
  });

  it('honorário: cobrança de empregados no boleto trava o honorário e o "+ Empregados"; categoria passa', async () => {
    const { c, ws, accountId } = await setup('Dona Honorário');
    const client = await billedClient(c);
    const { feeId } = await chargeOctober(c, accountId, client);
    const [emp] = await executeRows<{ id: string }>(admin(), sql`select id from transactions where fee_of = ${feeId}`);
    await putInBoleto(ws, client.id, emp!.id, 15000, 150);
    seeNumber(await c.put(`/transactions/${feeId}`, { amount: 120000 }));
    seeNumber(await c.put(`/transactions/${feeId}`, { date: '2026-11-12' }));
    seeNumber(await c.post(`/fee-charges/${feeId}/employees`, { employees: 4 }));
    seeNumber(await c.post(`/fee-charges/${feeId}/employees`, { employees: 0 }));
    const cat = ((await c.get('/categories')).body as any[]).find((x) => x.type === 'income');
    expect((await c.put(`/transactions/${feeId}`, { categoryId: cat.id })).status).toBe(200);
    // Same headcount while it is in the boleto is still a rewrite of the charge: also blocked.
    seeNumber(await c.post(`/fee-charges/${feeId}/employees`, { employees: 3 }));
  });

  it('antecipar pagamento: o restante baixa o valor do boleto, então 422', async () => {
    const { c, ws, accountId } = await setup('Dona Antecipa');
    const client = await billedClient(c);
    const res = await c.post('/transactions', { type: 'income', description: 'Honorários', amount: 100000, date: '2026-12-05', accountId, contactId: client.id });
    const id = (Array.isArray(res.body) ? res.body[0] : res.body).id as string;
    await putInBoleto(ws, client.id, id, 100000, 160, 'registered');
    seeNumber(await c.post(`/transactions/${id}/partial-payment`, { amount: 40000, paidAt: '2026-11-20' }));
  });

  it('depois da baixa (canceled) o lançamento pode ser excluído: o item guarda descrição e valor, sem lançamento', async () => {
    const { c, ws, accountId } = await setup('Dona Excluir');
    const a = await boletoWithTx(c, ws, accountId, 'sent', 170);
    seeNumber(await c.del(`/transactions/${a.txId}`));
    await admin().execute(sql`update boletos set status = 'canceled' where id = ${a.boletoId}`);
    expect((await c.del(`/transactions/${a.txId}`)).status).toBe(204);
    const [item] = await executeRows<{ transaction_id: string | null; description: string; amount: string }>(
      admin(), sql`select transaction_id, description, amount from boleto_items where boleto_id = ${a.boletoId}`,
    );
    expect(item).toMatchObject({ transaction_id: null, description: 'Serviço' });
    expect(Number(item!.amount)).toBe(10000);
    const list = await c.get('/boletos?status=canceled');
    expect(list.body.items[0].lines).toEqual([{ transactionId: null, description: 'Serviço', amount: 10000 }]);
  });

  it('cancelar a tarefa cuja cobrança está num boleto ativo dá 422; liberada a baixa, cancela e leva a cobrança', async () => {
    const { c, ws } = await setup('Dona Tarefa');
    const expires = addDays(todayIn(TASK_TIME_ZONE), 7);
    const res = await c.post('/clients', {
      name: 'Jorvic do Brasil Ltda', document: '11.222.333/0001-81', taxRegime: 'presumed_profit', contractStartDate: '2025-01-01',
      openedAt: '2020-01-01', zipCode: '01311902', street: 'Avenida Paulista', number: '1000', district: 'Bela Vista',
      documents: [{ kind: 'digital_certificate', expiresAt: expires, customName: null, note: 'A1' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const clientId = res.body.id as string;
    await c.post(`/clients/${clientId}/fees`, { amount: 100_000, dueDay: 10 });
    const cert = ((await c.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === 'Certificado digital');
    await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000 });
    const [task] = await executeRows<{ id: string }>(admin(), sql`select id from tasks where client_id = ${clientId}`);
    expect((await c.patch(`/tasks/${task!.id}/status`, { status: 'done' })).status).toBe(200);
    const [charge] = await executeRows<{ id: string }>(admin(), sql`select id from transactions where contact_id = ${clientId} and type = 'income'`);
    const boletoId = await putInBoleto(ws, clientId, charge!.id, 25000, 180);

    const blocked = await c.patch(`/tasks/${task!.id}/status`, { status: 'canceled', reason: 'Cliente desistiu' });
    seeNumber(blocked);
    await admin().execute(sql`update boletos set status = 'canceled' where id = ${boletoId}`);
    const ok = await c.patch(`/tasks/${task!.id}/status`, { status: 'canceled', reason: 'Cliente desistiu' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await executeRows(admin(), sql`select 1 from transactions where id = ${charge!.id}`)).toEqual([]);
  });

  it('GET /boletos: filtros, número com DV, linhas e isolamento entre escritórios', async () => {
    const { c, ws, accountId } = await setup('Dona Lista');
    const a = await boletoWithTx(c, ws, accountId, 'sent', 123);
    await boletoWithTx(c, ws, accountId, 'paid', 124);
    const all = await c.get('/boletos');
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(2);
    expect(all.body.items.map((i: any) => i.nossoNumero)).toEqual(['00000000124-7', '00000000123-9']);
    const sent = await c.get(`/boletos?status=sent&from=2026-11-01&to=2026-11-30&clientId=${a.client.id}`);
    expect(sent.body.total).toBe(1);
    expect(sent.body.items[0]).toMatchObject({
      id: a.boletoId, client: { id: a.client.id, name: a.client.name }, amount: 10000, discount: 0, reasons: [], paidAt: null, paidAmount: null,
      lines: [{ transactionId: a.txId, description: 'Serviço', amount: 10000 }],
    });
    expect((await c.get('/boletos?status=nope')).status).toBe(400);
    const stranger = await registerUser(app, 'Outra Lista');
    expect((await stranger.get('/boletos')).body).toEqual({ items: [], total: 0 });
  });

  it('pedir baixa: só boleto ativo; de outro escritório 404; a remessa seguinte leva a ocorrência 02, mesmo sem grupos', async () => {
    const { c, ws, accountId } = await setup('Dona Pedido');
    const paid = await boletoWithTx(c, ws, accountId, 'paid', 130);
    expect((await c.post(`/boletos/${paid.boletoId}/cancel`)).status).toBe(422);
    const live = await boletoWithTx(c, ws, accountId, 'registered', 131);
    const stranger = await registerUser(app, 'Outra Baixa');
    expect((await stranger.post(`/boletos/${live.boletoId}/cancel`)).status).toBe(404);

    const res = await c.post(`/boletos/${live.boletoId}/cancel`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id: live.boletoId, status: 'cancel_requested' });
    const [row] = await executeRows<{ status: string; requested: boolean; sent: string | null }>(
      admin(),
      sql`select status, cancel_requested_at is not null as requested, cancel_sent_file_id as sent from boletos where id = ${live.boletoId}`,
    );
    expect(row).toEqual({ status: 'cancel_requested', requested: true, sent: null });
    // Still a locked transaction while the baixa is pending.
    expect((await c.del(`/transactions/${live.txId}`)).status).toBe(422);

    const gen = await c.post('/boletos/remessa', { ...PERIOD, keys: [] });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    const lines = lineLengths((await c.get(`/boletos/files/${gen.body.fileId}/download`)).raw.body);
    expect(lines[1]!.slice(108, 110)).toBe('02');
    expect(lines[1]!.slice(70, 81)).toBe('00000000131');

    // Asking again (e.g. the bank refused) clears the sent file so the next remessa carries it again.
    await admin().execute(sql`update boletos set status = 'registered' where id = ${live.boletoId}`);
    expect((await c.post(`/boletos/${live.boletoId}/cancel`)).status).toBe(200);
    const [again] = await executeRows<{ sent: string | null }>(admin(), sql`select cancel_sent_file_id as sent from boletos where id = ${live.boletoId}`);
    expect(again!.sent).toBeNull();
  });
});

describe('arquivos (GET /boletos/files)', () => {
  it('lista remessas e retornos, do mais novo ao mais antigo, sem o conteúdo e só do escritório', async () => {
    const c = await registerUser(app, 'Dona Arquivos');
    await seedBilling(c);
    const ws = (await c.get('/auth/me')).body.workspace.id as string;
    await admin().execute(
      sql`insert into boleto_files (workspace_id, kind, name, sequence, content, sha256, summary, created_by_name, created_at)
          values (${ws}, 'remessa', 'CB121201.REM', 1, 'SEGREDO-REM', 'h1', '{"boletos":2,"total":20000}'::jsonb, 'Dona Arquivos', '2026-12-12T10:00:00Z')`,
    );
    await admin().execute(
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256, summary, created_by_name, created_at)
          values (${ws}, 'retorno', 'CB131226.RET', 'SEGREDO-RET', 'h2', '{"paid":1}'::jsonb, 'Dona Arquivos', '2026-12-13T10:00:00Z')`,
    );
    const stranger = await registerUser(app, 'Outra Dona Arquivos');
    await seedBilling(stranger);
    const otherWs = (await stranger.get('/auth/me')).body.workspace.id as string;
    await admin().execute(
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${otherWs}, 'remessa', 'OUTRA.REM', 'x', 'h3')`,
    );

    const res = await c.get('/boletos/files');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.items.map((i: any) => [i.kind, i.name])).toEqual([['retorno', 'CB131226.RET'], ['remessa', 'CB121201.REM']]);
    expect(res.body.items[1]).toMatchObject({ sequence: 1, summary: { boletos: 2, total: 20000 }, createdByName: 'Dona Arquivos' });
    for (const item of res.body.items) expect(Object.keys(item)).not.toContain('content');
    expect(JSON.stringify(res.body)).not.toContain('SEGREDO');
    expect((await stranger.get('/boletos/files')).body.items.map((i: any) => i.name)).toEqual(['OUTRA.REM']);
  });
});

// ---------------------------------------------------------------------------
// Arquivo de teste (.TST): homologação no "Cobrança Teste" do Net Empresa (hoje fixo: 2026-10-20)
// ---------------------------------------------------------------------------

describe('POST /boletos/test-file', () => {
  const counts = (ws: string) =>
    executeRows<{ boletos: number; items: number; files: number; next_nosso: string; next_seq: number }>(
      admin(),
      sql`select (select count(*)::int from boletos where workspace_id = ${ws}) as boletos,
                 (select count(*)::int from boleto_items where workspace_id = ${ws}) as items,
                 (select count(*)::int from boleto_files where workspace_id = ${ws}) as files,
                 (select next_nosso_numero::text from billing_settings where workspace_id = ${ws}) as next_nosso,
                 (select next_remessa_seq from billing_settings where workspace_id = ${ws}) as next_seq`,
    );

  it('devolve CBDDMM01.TST com 10 pagadores fictícios, sem gravar nada nem andar o contador', async () => {
    const owner = await registerUser(app, 'Dona Teste TST');
    expect((await owner.put('/boletos/settings', await settingsBody(owner, { nextNossoNumero: 500 }))).status).toBe(200);
    const ws = (await owner.get('/auth/me')).body.workspace.id as string;
    const before = await counts(ws);

    const res = await owner.post('/boletos/test-file');
    expect(res.status, String(res.raw.body)).toBe(200);
    const today = todayIn(TASK_TIME_ZONE);
    const [, m = '', d = ''] = today.split('-');
    expect(res.raw.headers['content-type']).toContain('text/plain');
    expect(res.raw.headers['content-disposition']).toBe(`attachment; filename="CB${d}${m}01.TST"`);

    // Ends with the trailer + CR LF, no 0x1A (the Net Empresa refused it, 18/12/2026).
    expect(res.raw.body.endsWith('\r\n')).toBe(true);
    expect(res.raw.body.includes('\x1A')).toBe(false);
    const lines = res.raw.body.split('\r\n');
    expect(lines.at(-1)).toBe('');
    const records = lines.slice(0, -1);
    expect(records.every((r) => r.length === 400)).toBe(true);
    expect(records[0]!.slice(0, 11)).toBe('01REMESSA01');
    expect(records.at(-1)!.startsWith('9')).toBe(true);
    const details = records.filter((r) => r.startsWith('1'));
    expect(details).toHaveLength(10);
    records.forEach((r, i) => expect(r.slice(394)).toBe(String(i + 1).padStart(6, '0')));
    records.forEach((r, i) => {
      if (r.startsWith('1')) expect(records[i + 1]!.startsWith('2')).toBe(true);
    });
    expect(details[0]).toContain('PAGADOR TESTE 1');
    expect(details[0]!.slice(120, 126)).toBe(`${addDays(today, 10).slice(8, 10)}${addDays(today, 10).slice(5, 7)}${addDays(today, 10).slice(2, 4)}`);
    for (const r of details) expect(isValidCPF(r.slice(220, 234).slice(3))).toBe(true);
    // The real counter (500) is not used nor advanced.
    expect(details.map((r) => Number(r.slice(70, 81)))).not.toContain(500);

    expect(await counts(ws)).toEqual(before);
  });

  it('sem configuração salva dá 422', async () => {
    const owner = await registerUser(app, 'Dona Sem Config TST');
    const res = await owner.post('/boletos/test-file');
    expect(res.status).toBe(422);
    expect(res.body.message).toContain('Configurações › Cobrança');
  });
});

describe('POST /boletos/files/:id/reject (remessa recusada pelo banco)', () => {
  async function setup(name: string) {
    const c = await registerUser(app, name);
    const accountId = await seedBilling(c);
    const ws = (await c.get('/auth/me')).body.workspace.id as string;
    const one = await billedClient(c);
    const two = await billedClient(c);
    const feeOne = await chargeOctober(c, accountId, one);
    await chargeOctober(c, accountId, two);
    const prev = await c.get(q());
    const gen = await c.post('/boletos/remessa', { ...PERIOD, keys: prev.body.items.map((i: any) => i.key) });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    return { c, ws, fileId: gen.body.fileId as string, feeOne, count: gen.body.boletos as number };
  }
  const statuses = (ws: string) =>
    executeRows<{ status: string; active: boolean }>(
      admin(),
      sql`select b.status, bool_and(i.active) as active from boletos b join boleto_items i on i.boleto_id = b.id
          where b.workspace_id = ${ws} group by b.id, b.nosso_numero order by b.nosso_numero`,
    );

  it('marca os boletos enviados como rejeitados, libera os lançamentos e audita; registrado e pago ficam como estão', async () => {
    const { c, ws, fileId, feeOne, count } = await setup('Dona Recusa');
    expect(count).toBe(2);
    expect((await c.put(`/transactions/${feeOne.feeId}`, { amount: 90000 })).status).toBe(422);
    const [first] = await executeRows<{ id: string }>(admin(), sql`select id from boletos where workspace_id = ${ws} order by nosso_numero limit 1`);
    await admin().execute(sql`update boletos set status = 'registered' where id = ${first!.id}`);

    const res = await c.post(`/boletos/files/${fileId}/reject`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ rejected: 1 });
    expect(await statuses(ws)).toEqual([{ status: 'registered', active: true }, { status: 'rejected', active: false }]);
    const [audit] = await executeRows<{ entity_id: string; metadata: any }>(
      admin(),
      sql`select entity_id, metadata from audit_logs where action = 'boletos.remessa_rejected' and user_id = ${c.userId}`,
    );
    expect(audit!.entity_id).toBe(fileId);
    expect(audit!.metadata).toMatchObject({ boletos: 1 });
    // Again: nothing left in `sent`.
    expect((await c.post(`/boletos/files/${fileId}/reject`)).body).toEqual({ rejected: 0 });
  });

  it('o lançamento volta a ser editável quando todos os boletos da remessa são recusados', async () => {
    const { c, ws, fileId, feeOne } = await setup('Dona Recusa 2');
    expect((await c.post(`/boletos/files/${fileId}/reject`)).body).toEqual({ rejected: 2 });
    expect((await statuses(ws)).every((r) => r.status === 'rejected' && !r.active)).toBe(true);
    expect((await c.put(`/transactions/${feeOne.feeId}`, { amount: 90000 })).status).toBe(200);
  });

  it('boleto pago do arquivo fica intacto; retorno não é remessa (422); outro escritório 404; sem finance 403', async () => {
    const { c, ws, fileId } = await setup('Dona Recusa 3');
    await admin().execute(sql`update boletos set status = 'paid' where workspace_id = ${ws} and nosso_numero = 1`);
    expect((await c.post(`/boletos/files/${fileId}/reject`)).body).toEqual({ rejected: 1 });
    expect((await statuses(ws)).map((r) => r.status)).toEqual(['paid', 'rejected']);

    const [ret] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'retorno', 'R.RET', 'x', 'r1') returning id`,
    );
    expect((await c.post(`/boletos/files/${ret!.id}/reject`)).status).toBe(422);

    const other = await registerUser(app, 'Outra Recusa');
    expect((await other.post(`/boletos/files/${fileId}/reject`)).status).toBe(404);

    const guest = await editor(c, 'recusa-editor@example.com');
    expect((await c.put(`/workspaces/current/members/${guest.userId}/permissions`, { overrides: { finance: false } })).status).toBe(200);
    expect((await guest.post(`/boletos/files/${fileId}/reject`)).status).toBe(403);
  });
});
