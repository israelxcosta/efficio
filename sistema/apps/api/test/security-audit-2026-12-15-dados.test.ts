// Auditoria 15/12/2026 — dados em repouso (PostgreSQL/RLS/papéis + privacidade LGPD), foco em dados bancários:
// billing_settings, boletos, boleto_items, boleto_files (0046), client_groups* (0045), offices.instagram (0047).
// "OK:" prova uma defesa (fica passando); "FALHA:" prova um achado (fica falhando de propósito).
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { executeRows } from '../src/lib/sql';
import { admin, createAccount, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';
import { cnpj, member } from './task-helpers';
import { API_ROLE } from './db-roles';

const API_ROOT = path.resolve(__dirname, '..');
const MIGRATIONS = path.join(API_ROOT, 'drizzle');
const BOLETOS_SRC = path.join(API_ROOT, 'src/modules/boletos');

type Row = Record<string, any>;
const rows = <T = Row>(q: ReturnType<typeof sql>) => executeRows<T>(admin(), q);
/** A mensagem do Postgres (o Drizzle embrulha o erro em "Failed query"). */
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string; constraint_name?: string } };
    return `${err.cause?.message ?? err.message} ${err.cause?.constraint_name ?? ''}`;
  }
  return 'sem erro';
}

/** Tabelas novas desde a auditoria de 13/12 (0045, 0046). */
const NEW_TABLES = ['billing_settings', 'boletos', 'boleto_items', 'boleto_files', 'client_groups', 'client_group_members', 'recurring_task_groups'];
const ISO = `(workspace_id = (NULLIF(current_setting('app.workspace_id'::text, true), ''::text))::uuid)`;

// ------------------------------------------------------------------------------------------------
// Cenário: dois escritórios, cada um com cobrança configurada, cliente com endereço, remessa e retorno
// ------------------------------------------------------------------------------------------------

let app: App;
let ana: Client; // dona de A
let bia: Client; // dona de B
let edu: Client; // editor em A, gera uma remessa e depois exclui a conta
let wsA: string;
let wsB: string;

interface Office {
  ws: string;
  clientId: string;
  groupId: string;
  doc: string; // CNPJ do pagador (só dígitos)
  street: string;
  district: string;
  zip: string;
  bank: { agency: string; account: string; companyCode: string };
  remessaId: string;
}
const office: Record<'A' | 'B', Office> = {} as never;
let docSeed = 52_000_000;

async function seedOffice(c: Client, tag: string, bank: Office['bank']): Promise<Office> {
  const ws = (await c.get('/auth/me')).body.workspace.id as string;
  const accountId = await createAccount(c);
  const settings = {
    agency: bank.agency, agencyDv: '5', account: bank.account, accountDv: '7', carteira: '09', companyCode: bank.companyCode,
    issuer: 'company', accountId, nextNossoNumero: 1, fineBps: 200, interestMonthlyBps: 100,
  };
  const saved = await c.put('/boletos/settings', settings);
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  docSeed += 11;
  const doc = cnpj(docSeed);
  const street = `RUA ${tag}LOGRADOURO`;
  const district = `${tag}BAIRRO`;
  const zip = String(13_000_000 + docSeed % 99_999).padStart(8, '0');
  const cl = await c.post('/clients', {
    name: `${tag} Pagadora Ltda`, tradeName: `${tag} Pagadora`, document: doc, taxRegime: 'simples_nacional', simplesAnnex: 'III',
    contractStartDate: '2026-03-01', zipCode: zip, street, number: '77', district,
  });
  expect(cl.status, JSON.stringify(cl.body)).toBe(201);
  const clientId = cl.body.id as string;
  expect((await c.post(`/clients/${clientId}/fees`, { amount: 100000, employeeFee: 5000, discountBps: 500 })).status).toBe(201);
  expect((await c.post('/fee-charges/generate', { competence: '2026-10' })).status).toBeLessThan(300);
  const group = await c.post('/client-groups', { name: `${tag} Grupo`, clientIds: [clientId] });
  expect(group.status, JSON.stringify(group.body)).toBe(201);
  return { ws, clientId, groupId: group.body.id, doc, street, district, zip, bank, remessaId: '' };
}

async function remessa(c: Client): Promise<string> {
  const prev = await c.get('/boletos/preview?from=2026-11-01&to=2026-11-30');
  expect(prev.status, JSON.stringify(prev.body)).toBe(200);
  const gen = await c.post('/boletos/remessa', { from: '2026-11-01', to: '2026-11-30', keys: prev.body.items.map((i: any) => i.key) });
  expect(gen.status, JSON.stringify(gen.body)).toBe(201);
  return gen.body.fileId as string;
}

function retornoText(nosso: number, companyCode: string, occ = '02') {
  const header = ('02RETORNO01COBRANCA'.padEnd(26) + companyCode.padStart(20, '0')).padEnd(76) + '237BRADESCO'.padEnd(18) + '131226';
  const a = Array.from({ length: 400 }, () => ' ');
  const put = (pos: number, v: string) => [...v].forEach((ch, i) => (a[pos - 1 + i] = ch));
  put(1, '1');
  put(71, String(nosso).padStart(11, '0'));
  put(109, occ);
  put(111, '101126');
  return [header, a.join(''), '9'.padEnd(400), '\x1A'].join('\r\n');
}

/** Lê TODAS as linhas cruas de TODAS as tabelas (superusuário) e diz onde cada valor aparece em claro. */
async function plaintextHits(values: Record<string, string>): Promise<string[]> {
  const tables = (await rows<{ t: string }>(sql`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' order by 1`)).map((r) => r.t);
  const hits = new Set<string>();
  for (const table of tables) {
    for (const { j } of await rows<{ j: Record<string, unknown> }>(sql.raw(`select to_jsonb(x) as j from public."${table}" x`))) {
      for (const [col, val] of Object.entries(j)) {
        if (val === null) continue;
        const text = (typeof val === 'string' ? val : JSON.stringify(val)).toLowerCase();
        for (const [k, v] of Object.entries(values)) if (text.includes(v.toLowerCase())) hits.add(`${k}@${table}.${col}`);
      }
    }
  }
  return [...hits].sort();
}

beforeAll(async () => {
  app = await createTestApp();
  await resetDb(app);
  ana = await registerUser(app, 'Ana Zqa Dona', `ana.zqa-${Date.now()}@escritorio-a.com.br`);
  bia = await registerUser(app, 'Bia Zqb Dona', `bia.zqb-${Date.now()}@escritorio-b.com.br`);
  wsA = (await ana.get('/auth/me')).body.workspace.id;
  wsB = (await bia.get('/auth/me')).body.workspace.id;
  office.A = await seedOffice(ana, 'ZQA', { agency: '4321', account: '7654321', companyCode: '98765432101' });
  office.B = await seedOffice(bia, 'ZQB', { agency: '8765', account: '1239876', companyCode: '55544433322' });
  // A: a remessa é gerada pelo editor Edu (autor que depois exclui a conta); B: pela dona.
  edu = await member(app, ana, 'editor', 'Edu Zqautor Editor');
  office.A.remessaId = await remessa(edu);
  office.B.remessaId = await remessa(bia);
  for (const [c, o] of [[ana, office.A], [bia, office.B]] as const) {
    const res = await c.post('/boletos/retorno', { name: 'CB131226.RET', content: retornoText(1, o.bank.companyCode) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.registered).toBe(1);
  }
  // Instagram (0047) nos dois escritórios.
  expect((await ana.put('/office', { document: cnpj(61_000_001), legalName: 'ZQA Contabilidade Ltda', instagram: '@zqa.contabil' })).status).toBe(200);
  expect((await bia.put('/office', { document: cnpj(61_000_002), legalName: 'ZQB Contabilidade Ltda', instagram: 'https://www.instagram.com/zqb_contabil/?hl=pt' })).status).toBe(200);
}, 120_000);

afterAll(async () => {
  await app?.close();
});

// ------------------------------------------------------------------------------------------------
// D1 catálogo e papéis
// ------------------------------------------------------------------------------------------------

describe('D1 catálogo: RLS, políticas, grants e funções das tabelas novas', () => {
  it('OK: as 7 tabelas novas têm ENABLE + FORCE, só a política de isolamento (USING = WITH CHECK, fail-closed) e workspace_id NOT NULL', async () => {
    for (const t of NEW_TABLES) {
      const [c] = await rows<Row>(sql`select relrowsecurity as rls, relforcerowsecurity as force from pg_class where relname = ${t} and relnamespace = 'public'::regnamespace`);
      expect(c, t).toEqual({ rls: true, force: true });
      const pol = await rows<Row>(sql`select policyname, cmd, permissive, roles::text[] as roles, qual, with_check from pg_policies where schemaname='public' and tablename = ${t}`);
      expect(pol, t).toEqual([{ policyname: `${t}_tenant_isolation`, cmd: 'ALL', permissive: 'PERMISSIVE', roles: ['public'], qual: ISO, with_check: ISO }]);
      const [col] = await rows<Row>(sql`select is_nullable from information_schema.columns where table_schema='public' and table_name=${t} and column_name='workspace_id'`);
      expect(col, t).toEqual({ is_nullable: 'NO' });
    }
    // E o total de tabelas com RLS continua igual ao inventário (nenhuma tabela nova esquecida desde a 0046/0047).
    const [n] = await rows<{ n: number }>(sql`select count(*)::int as n from pg_class where relnamespace='public'::regnamespace and relkind='r'`);
    expect(n!.n).toBe(71);
  });

  it('OK: grants — effinance_app só SELECT/INSERT/UPDATE/DELETE nas tabelas novas; login da API e PUBLIC nada; dono das tabelas não é papel de runtime', async () => {
    for (const t of NEW_TABLES) {
      const g = await rows<{ who: string; p: string }>(sql`select grantee as who, privilege_type as p from information_schema.role_table_grants
        where table_schema='public' and table_name=${t} and grantee in ('effinance_app', ${API_ROLE}, 'PUBLIC')`);
      expect(g.filter((x) => x.who === 'effinance_app').map((x) => x.p).sort(), t).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      expect(g.filter((x) => x.who !== 'effinance_app'), t).toEqual([]);
      const [o] = await rows<{ owner: string }>(sql`select pg_get_userbyid(relowner) as owner from pg_class where relname=${t} and relnamespace='public'::regnamespace`);
      expect(['effinance_app', API_ROLE], t).not.toContain(o!.owner);
    }
  });

  it('OK: a função do gatilho boleto_files_forget_creator não é SECURITY DEFINER, tem search_path fixo e não é executável por PUBLIC', async () => {
    const [f] = await rows<Row>(sql`select prosecdef, proconfig, proacl::text as acl from pg_proc where proname = 'boleto_files_forget_creator'`);
    expect(f!.prosecdef).toBe(false);
    expect(f!.proconfig).toEqual(['search_path=pg_catalog, pg_temp']);
    expect(f!.acl ?? '').not.toMatch(/(^|[{,])=X/);
  });
});

// ------------------------------------------------------------------------------------------------
// D2 RLS em comportamento, com o login real da API
// ------------------------------------------------------------------------------------------------

describe('D2 RLS em comportamento (login da API, linhas reais dos dois escritórios)', () => {
  let api: ReturnType<typeof postgres>;
  beforeAll(() => {
    api = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await api.end({ timeout: 5 });
  });

  /** Uma transação como o withTenant: SET LOCAL ROLE effinance_app + app.workspace_id (ou nenhum). */
  const asTenant = <T>(ws: string | null, fn: (tx: postgres.TransactionSql) => Promise<T>) =>
    api.begin(async (tx) => {
      await tx`select set_config('role', 'effinance_app', true)`;
      if (ws) await tx`select set_config('app.workspace_id', ${ws}, true)`;
      return fn(tx);
    }) as Promise<T>;

  it('OK: fora do papel de tenant o login da API não lê nenhuma das tabelas novas (permission denied)', async () => {
    for (const t of NEW_TABLES) {
      await expect(api.unsafe(`select 1 from public."${t}" limit 1`), t).rejects.toThrow(/permission denied/);
    }
  });

  it('OK: sem app.workspace_id vê 0 linhas; com A vê só A; com B só B (as linhas existem nos dois)', async () => {
    for (const t of NEW_TABLES) {
      const [all] = await rows<Row>(sql.raw(`select count(*) filter (where workspace_id = '${wsA}')::int as a, count(*) filter (where workspace_id = '${wsB}')::int as b from public."${t}"`));
      if (t !== 'recurring_task_groups') expect(all!.a > 0 && all!.b > 0, t).toBe(true);
      expect(await asTenant(null, (tx) => tx.unsafe(`select count(*)::int as n from public."${t}"`)), t).toEqual([{ n: 0 }]);
      const seen = await asTenant(wsA, (tx) => tx.unsafe(`select distinct workspace_id::text as w from public."${t}"`));
      expect(seen.filter((r) => r.w !== wsA), t).toEqual([]);
    }
  });

  it('OK: WITH CHECK — dentro de A, mover linha para B ou inserir com workspace_id de B é recusado', async () => {
    for (const t of ['billing_settings', 'boletos', 'boleto_items', 'boleto_files', 'client_groups', 'client_group_members']) {
      await expect(asTenant(wsA, (tx) => tx.unsafe(`update public."${t}" set workspace_id = '${wsB}'`)), t).rejects.toThrow(/row-level security|violates/);
    }
    await expect(
      asTenant(wsA, (tx) => tx`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${wsB}, 'retorno', 'X.RET', 'x', 'forjado')`),
    ).rejects.toThrow(/row-level security/);
    // O contador de nosso número de B não é alcançável a partir de A (nenhuma linha atualizada).
    const n = await asTenant(wsA, (tx) => tx`update billing_settings set next_nosso_numero = 1 where workspace_id = ${wsB} returning 1`);
    expect(n.length).toBe(0);
  });

  it('OK: FKs compostas — em A não dá para ligar boleto ao cliente/arquivo de B, nem item ao lançamento de B (mesmo como superusuário)', async () => {
    const [txB] = await rows<{ id: string }>(sql`select id from transactions where workspace_id = ${wsB} limit 1`);
    expect(await pgError(rows(sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status) values (${wsA}, ${office.B.clientId}, 900, '2026-12-01', 100, 'sent')`))).toMatch(/foreign key/);
    expect(await pgError(rows(sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id) values (${wsA}, ${office.A.clientId}, 901, '2026-12-01', 100, 'sent', ${office.B.remessaId})`))).toMatch(/foreign key/);
    const [bA] = await rows<{ id: string }>(sql`select id from boletos where workspace_id = ${wsA} limit 1`);
    expect(await pgError(rows(sql`insert into boleto_items (workspace_id, boleto_id, transaction_id, amount, description) values (${wsA}, ${bA!.id}, ${txB!.id}, 1, 'x')`))).toMatch(/foreign key/);
    expect(await pgError(rows(sql`insert into client_group_members (workspace_id, group_id, client_id) values (${wsA}, ${office.A.groupId}, ${office.B.clientId})`))).toMatch(/foreign key/);
  });
});

// ------------------------------------------------------------------------------------------------
// D3 o que fica em claro no banco
// ------------------------------------------------------------------------------------------------

describe('D3 dados pessoais e bancários em repouso', () => {
  it('OK (controle): no cadastro do cliente, CNPJ, CEP, logradouro e bairro do pagador estão cifrados (v1.)', async () => {
    const [c] = await rows<Row>(sql`select document, zip_code, street, district from contacts where id = ${office.A.clientId}`);
    for (const v of Object.values(c!)) expect(v).toMatch(/^v1\./);
  });

  it('CORRIGIDO (Alta, DADOS15-1): boleto_files.content (remessa e retorno) fica cifrado: nenhum CNPJ, CEP ou endereço de pagador em claro no banco', async () => {
    const needles: Record<string, string> = {};
    for (const k of ['A', 'B'] as const) {
      const o = office[k];
      Object.assign(needles, { [`${k}.doc`]: o.doc, [`${k}.zip`]: o.zip, [`${k}.street`]: o.street, [`${k}.district`]: o.district });
    }
    const hits = await plaintextHits(needles);
    expect(hits).toEqual([]);
    const files = await rows<{ content: string }>(sql`select content from boleto_files where workspace_id in (${wsA}, ${wsB})`);
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) expect(f.content).toMatch(/^v1\./);
    // O download devolve o arquivo em claro (só para quem tem Financeiro no escritório).
    const down = await ana.get(`/boletos/files/${office.A.remessaId}/download`);
    expect(String(down.raw.payload)).toContain(office.A.doc);
  });

  it('CORRIGIDO (Média, DADOS15-2): billing_settings guarda agência, conta, DVs e código da empresa (convênio) cifrados (AES-GCM: integridade)', async () => {
    const [o] = await rows<Row>(sql`select pix_key from offices where workspace_id = ${wsA}`);
    expect(o).toBeDefined();
    const [s] = await rows<Row>(sql`select agency, agency_dv, account, account_dv, company_code from billing_settings where workspace_id = ${wsA}`);
    for (const v of Object.values(s!)) expect(v).toMatch(/^v1\./);
    // Cifrado de B colado em A não decifra (AAD por escritório): a tela mostra vazio, nada é usado.
    const [sb] = await rows<Row>(sql`select agency from billing_settings where workspace_id = ${wsB}`);
    await admin().execute(sql`update billing_settings set agency = ${sb!.agency} where workspace_id = ${wsA}`);
    try {
      expect((await ana.get('/boletos/settings')).body.agency).toBeNull();
      expect((await ana.post('/boletos/test-file')).status).toBe(409);
    } finally {
      await admin().execute(sql`update billing_settings set agency = ${s!.agency} where workspace_id = ${wsA}`);
    }
    expect((await ana.get('/boletos/settings')).body.agency).toBe(office.A.bank.agency);
  });

  it('CORRIGIDO (Baixa, DADOS15-3): o retorno com linha que não é registro CNAB é recusado (422) e nada é gravado; só os registros ficam guardados', async () => {
    const junk = 'X'.repeat(10) + ' anotacao livre CPF 123.456.789-09 Fulano de Tal';
    const text = retornoText(1, office.A.bank.companyCode).replace('\r\n9', `\r\n${junk}\r\n9`);
    const res = await ana.post('/boletos/retorno', { name: 'CB141226.RET', content: text });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(await rows(sql`select id from boleto_files where workspace_id = ${wsA} and name = 'CB141226.RET'`)).toEqual([]);
    // Um registro longo demais (texto colado no fim) também não passa.
    const long = retornoText(1, office.A.bank.companyCode).replace('\r\n9', `${' Fulano de Tal'}\r\n9`);
    expect((await ana.post('/boletos/retorno', { name: 'CB141227.RET', content: long })).status).toBe(422);
    // O que fica guardado são os registros CNAB (400 posições), sem linhas vazias nem lixo do envio.
    const ok = await ana.post('/boletos/retorno', { name: 'CB141228.RET', content: `\r\n\r\n${retornoText(99, office.A.bank.companyCode, '02')}\r\n\r\n` });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [f] = await rows<{ id: string }>(sql`select id from boleto_files where workspace_id = ${wsA} and name = 'CB141228.RET'`);
    const stored = String((await ana.get(`/boletos/files/${f!.id}/download`)).raw.payload);
    expect(stored.split('\r\n').filter(Boolean).map((l) => l.length)).toEqual([400, 400, 400]);
  });

  it('OK: a lista de arquivos (GET /boletos/files) e a exportação não levam o conteúdo CNAB', async () => {
    const list = await ana.get('/boletos/files');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(office.A.doc);
    expect(list.body.items[0]).not.toHaveProperty('content');
  });
});

// ------------------------------------------------------------------------------------------------
// D4 trilha de auditoria
// ------------------------------------------------------------------------------------------------

describe('D4 audit_logs sem valores bancários nem do pagador', () => {
  it('OK: billing_settings.updated grava só os NOMES dos campos alterados; nenhum valor de agência/conta/convênio/pagador na trilha', async () => {
    const accountId = (await ana.get('/boletos/settings')).body.accountId;
    const body = { agency: '1111', agencyDv: null, account: '2222222', accountDv: '3', carteira: '09', companyCode: '98765432101', issuer: 'company', accountId, nextNossoNumero: 50, fineBps: 200, interestMonthlyBps: 100 };
    expect((await ana.put('/boletos/settings', body)).status).toBe(200);
    const logs = await rows<Row>(sql`select action, metadata from audit_logs where workspace_id = ${wsA} and action = 'billing_settings.updated' order by created_at desc`);
    expect(logs[0]!.metadata).toEqual({ fields: expect.arrayContaining(['agency', 'agencyDv', 'account', 'accountDv', 'nextNossoNumero']) });
    expect(Object.keys(logs[0]!.metadata)).toEqual(['fields']);
    const all = JSON.stringify(await rows(sql`select to_jsonb(a) as j from audit_logs a`));
    for (const v of ['4321', '7654321', '1111', '2222222', '98765432101', office.A.doc, office.B.doc, office.A.street, office.A.zip]) {
      expect(all.includes(`"${v}"`) || all.includes(v.toLowerCase()), v).toBe(false);
    }
  });
});

// ------------------------------------------------------------------------------------------------
// D5 LGPD: portabilidade, autoria, exclusão
// ------------------------------------------------------------------------------------------------

function findKey(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  if (key in (obj as Row)) return (obj as Row)[key];
  for (const v of Object.values(obj as Row)) {
    const f = findKey(v, key);
    if (f !== undefined) return f;
  }
  return undefined;
}

describe('D5 LGPD', () => {
  it('OK: exportação da dona de A traz cobrança, boletos, itens, arquivos (sem content), grupos e instagram — e nada de B', async () => {
    expect((await ana.post('/auth/reauthenticate', { password: TEST_PASSWORD })).status).toBeLessThan(300);
    const res = await ana.get('/workspaces/current/export');
    expect(res.status).toBe(200);
    const e = res.body;
    for (const k of ['billingSettings', 'boletos', 'boletoItems', 'boletoFiles', 'clientGroups', 'clientGroupMembers']) {
      const list = findKey(e, k) as Row[];
      expect(Array.isArray(list) && list.length > 0, k).toBe(true);
      if (k !== 'boletoFiles') for (const r of list) expect(r.workspaceId, k).toBe(wsA);
    }
    const fileIds = (findKey(e, 'boletoFiles') as Row[]).map((f) => f.id);
    expect(fileIds).toContain(office.A.remessaId);
    expect(fileIds).not.toContain(office.B.remessaId);
    for (const f of findKey(e, 'boletoFiles') as Row[]) expect(f).not.toHaveProperty('content');
    const text = JSON.stringify(e);
    expect(text).toContain('zqa.contabil');
    for (const v of [wsB, office.B.clientId, office.B.groupId, 'zqb_contabil', office.B.bank.companyCode]) expect(text, v).not.toContain(v);
  });

  it('OK: 0047 — o Instagram fica sem "@" e sem URL; o CHECK do banco recusa o que a API não gravaria', async () => {
    const got = await rows<Row>(sql`select workspace_id::text as w, instagram from offices where workspace_id in (${wsA}, ${wsB}) order by instagram`);
    expect(got.map((r) => r.instagram)).toEqual(['zqa.contabil', 'zqb_contabil']);
    for (const bad of ['@zqa', 'a b', 'x'.repeat(31), '', 'zqa<script>']) {
      expect(await pgError(rows(sql`update offices set instagram = ${bad} where workspace_id = ${wsA}`)), bad).toMatch(/offices_instagram_chk/);
    }
    expect((await ana.put('/office', { document: cnpj(61_000_001), legalName: 'ZQA Contabilidade Ltda', instagram: 'javascript:alert(1)' })).status).toBe(400);
  });

  it('OK: excluir a conta do editor que gerou a remessa — created_by vira null e created_by_name "Usuário excluído" (gatilho da 0046)', async () => {
    expect((await edu.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    const [f] = await rows<Row>(sql`select created_by, created_by_name from boleto_files where id = ${office.A.remessaId}`);
    expect(f).toEqual({ created_by: null, created_by_name: 'Usuário excluído' });
    expect(await plaintextHits({ edu: 'Zqautor' })).toEqual([]);
  });

  it('FALHA (Baixa): excluir um cliente que só tem boleto baixado (sem lançamentos) dá 409 genérico de "registro alterado" (FK RESTRICT), sem dizer que é o boleto', async () => {
    docSeed += 11;
    const cl = await ana.post('/clients', { name: 'ZQA Excluivel Ltda', document: cnpj(docSeed), taxRegime: 'simples_nacional', simplesAnnex: 'III', contractStartDate: '2026-03-01' });
    expect(cl.status).toBe(201);
    await rows(sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
      values (${wsA}, ${cl.body.id}, 777, '2026-12-01', 1000, 'canceled', ${office.A.remessaId})`);
    const res = await ana.del(`/clients/${cl.body.id}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/boleto/i);
  });

  it('OK: excluir a conta da dona de A apaga TODAS as linhas de A nas tabelas novas (FKs RESTRICT entre elas não travam a cascata) e não toca em B', async () => {
    const before = await rows<Row>(sql.raw(NEW_TABLES.map((t) => `select '${t}' as t, count(*)::int as n from public."${t}" where workspace_id = '${wsB}'`).join(' union all ')));
    expect((await ana.del('/auth/me', { password: TEST_PASSWORD })).status).toBe(204);
    for (const t of NEW_TABLES) {
      expect(await rows(sql.raw(`select 1 from public."${t}" where workspace_id = '${wsA}'`)), t).toEqual([]);
    }
    const after = await rows<Row>(sql.raw(NEW_TABLES.map((t) => `select '${t}' as t, count(*)::int as n from public."${t}" where workspace_id = '${wsB}'`).join(' union all ')));
    expect(after).toEqual(before);
    expect(await plaintextHits({ doc: office.A.doc, street: office.A.street })).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// D6 SQL do módulo e migrações
// ------------------------------------------------------------------------------------------------

describe('D6 SQL de boletos e migrações 0045–0047', () => {
  it('OK: boletos/*.ts sem sql.raw/sql.identifier; todo SQL cru (sql`select|update|delete`) filtra workspace_id por parâmetro', () => {
    for (const f of readdirSync(BOLETOS_SRC).filter((n) => n.endsWith('.ts'))) {
      const text = readFileSync(path.join(BOLETOS_SRC, f), 'utf8');
      expect(text, f).not.toMatch(/sql\.(raw|identifier)\(/);
      for (const m of text.matchAll(/sql`\s*(select|update|delete)[\s\S]*?`/g)) {
        expect(m[0], f).toMatch(/workspace_id = \$\{(ctx\.)?workspaceId\}/);
        expect(m[0], f).not.toMatch(/'\$\{/); // nenhum valor interpolado entre aspas
      }
    }
  });

  it('OK: filtros da prévia/lista com injeção dão 400 (uuid/data validados) e não vazam B', async () => {
    const inj = encodeURIComponent(`${office.B.clientId}') or ('1'='1`);
    expect((await bia.get(`/boletos/preview?from=2026-11-01&to=2026-11-30&clientIds=${inj}`)).status).toBe(400);
    expect((await bia.get(`/boletos?status=${encodeURIComponent("sent' or 1=1--")}`)).status).toBe(400);
    expect((await bia.get(`/boletos?from=${encodeURIComponent("2026-01-01' or '1'='1")}`)).status).toBe(400);
  });

  it('OK: 0045, 0046 e 0047 rodam de novo sobre o banco com dados sem erro (re-executáveis) e sem perder linhas', async () => {
    const count = async () => rows<Row>(sql.raw(NEW_TABLES.map((t) => `select '${t}' as t, count(*)::int as n from public."${t}"`).join(' union all ')));
    const before = await count();
    const files = readdirSync(MIGRATIONS).filter((f) => /^004[567]_.*\.sql$/.test(f)).sort();
    expect(files).toHaveLength(3);
    const conn = postgres(process.env.ADMIN_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await conn.begin(async (tx) => {
        for (const f of files) {
          for (const stmt of readFileSync(path.join(MIGRATIONS, f), 'utf8').split('--> statement-breakpoint')) {
            if (stmt.trim()) await tx.unsafe(stmt);
          }
        }
      });
    } finally {
      await conn.end({ timeout: 5 });
    }
    expect(await count()).toEqual(before);
    const [c] = await rows<Row>(sql`select convalidated from pg_constraint where conname = 'offices_instagram_chk'`);
    expect(c!.convalidated).toBe(true);
  });
});
