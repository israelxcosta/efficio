// Auditoria 13/12/2026 — dados em repouso (SQL/PostgreSQL/Drizzle + privacidade LGPD), feita do zero.
// Tudo é provado no banco migrado (catálogo + linhas cruas lidas pelo superusuário) ou pela API.
// "OK:" prova uma defesa (fica passando); "FALHA:" prova um achado (fica falhando de propósito).
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_IMPORT_COLUMNS, ONBOARDING_DEFAULT_PARAMS } from '@effinance/shared';
import type { App } from '../src/app';
import { buildApp } from '../src/app';
import { FieldCipher } from '../src/lib/crypto/field-cipher';
import { keyProvider } from '../src/lib/crypto/keyring';
import { admin, createAccount, createTestApp, firstCategory, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';
import { cnpj, member, ownDepartment, PDF_BASE64 } from './task-helpers';
import { API_ROLE, IDENTITY_GRANTS } from './db-roles';

const API_ROOT = path.resolve(__dirname, '..');
const MIGRATIONS = path.join(API_ROOT, 'drizzle');
const DEPLOY = path.resolve(API_ROOT, '../../deploy');

type Row = Record<string, any>;
const rows = async <T = Row>(q: ReturnType<typeof sql>): Promise<T[]> => (await admin().execute(q)) as unknown as T[];

/** A valid CPF from 9 base digits. */
function cpf(seed: number): string {
  const base = String(seed).padStart(9, '0').slice(-9).split('').map(Number);
  const dv = (d: number[]) => {
    const sum = d.reduce((acc, n, i) => acc + n * (d.length + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d1 = dv(base);
  const d2 = dv([...base, d1]);
  return [...base, d1, d2].join('');
}

// ------------------------------------------------------------------------------------------------
// Catálogo
// ------------------------------------------------------------------------------------------------

/** Tabelas de identidade/plataforma (fora do RLS, lidas pelo login da API com filtro no código). */
const IDENTITY = new Set(Object.keys(IDENTITY_GRANTS));

async function publicTables(): Promise<string[]> {
  return (await rows<{ t: string }>(sql`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p') order by 1`)).map((r) => r.t);
}

async function tenantTables(): Promise<string[]> {
  return (await publicTables()).filter((t) => !IDENTITY.has(t));
}

describe('D1 catálogo: RLS, políticas e privilégios (banco migrado)', () => {
  it('OK: toda tabela do schema public é de identidade (lista fechada) ou tem RLS ENABLE + FORCE', async () => {
    const all = await rows<{ t: string; rls: boolean; force: boolean }>(sql`
      select c.relname as t, c.relrowsecurity as rls, c.relforcerowsecurity as force
      from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p')`);
    const unprotected = all.filter((r) => !(r.rls && r.force)).map((r) => r.t).sort();
    expect(unprotected).toEqual([...IDENTITY].sort());
    // E toda tabela com RLS tem workspace_id (a política depende dele).
    const ws = await rows<{ t: string }>(sql`select table_name as t from information_schema.columns where table_schema='public' and column_name='workspace_id'`);
    const withWs = new Set(ws.map((r) => r.t));
    for (const t of all.filter((r) => r.rls)) expect(withWs.has(t.t), t.t).toBe(true);
    expect(all.length).toBe(71); // + 3 de grupos de empresas (0045), + 4 de boletos (0046)
  });

  it('OK: cada tabela de escritório tem a política de isolamento (USING = WITH CHECK, sem valor = nenhuma linha) e nenhuma política extra além das 2 de link público (só SELECT, só effinance_app)', async () => {
    const pol = await rows<{ t: string; name: string; cmd: string; roles: string[]; permissive: string; qual: string; chk: string | null }>(sql`
      select tablename as t, policyname as name, cmd, roles::text[] as roles, permissive, qual, with_check as chk from pg_policies where schemaname='public'`);
    const ISO = `(workspace_id = (NULLIF(current_setting('app.workspace_id'::text, true), ''::text))::uuid)`;
    for (const t of await tenantTables()) {
      const mine = pol.filter((p) => p.t === t);
      const iso = mine.find((p) => p.name === `${t}_tenant_isolation`);
      expect(iso, t).toBeDefined();
      expect(iso!.cmd).toBe('ALL');
      expect(iso!.permissive).toBe('PERMISSIVE');
      expect(iso!.qual).toBe(ISO);
      expect(iso!.chk).toBe(ISO);
      for (const extra of mine.filter((p) => p !== iso)) {
        expect([`onboarding_links_public_token`, `task_deliveries_public_token`], `${t}.${extra.name}`).toContain(extra.name);
        expect(extra.cmd).toBe('SELECT');
        expect(extra.roles).toEqual(['effinance_app']);
        expect(extra.qual).toMatch(/token_hash = NULLIF\(current_setting\('app\.(onboarding|delivery)_token'::text, true\), ''::text\)\) AND \(revoked_at IS NULL\) AND \(expires_at > now\(\)\)/);
      }
    }
    // Nenhuma tabela de identidade tem política (e nenhuma RESTRICTIVE/tabela fora da lista).
    expect(pol.filter((p) => IDENTITY.has(p.t))).toEqual([]);
  });

  it('OK: papéis — effinance_app e o login da API sem SUPERUSER/BYPASSRLS, nenhum é dono de tabela; login NOINHERIT', async () => {
    const roles = await rows<Row>(sql`select rolname, rolsuper, rolbypassrls, rolcanlogin, rolinherit, rolcreaterole, rolcreatedb, rolreplication
      from pg_roles where rolname in ('effinance_app', ${API_ROLE})`);
    const app = roles.find((r) => r.rolname === 'effinance_app')!;
    const api = roles.find((r) => r.rolname === API_ROLE)!;
    expect(app).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcanlogin: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false });
    expect(api).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcanlogin: true, rolinherit: false, rolcreaterole: false, rolcreatedb: false });
    const owned = await rows(sql`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('public','drizzle') and pg_get_userbyid(c.relowner) in ('effinance_app', ${API_ROLE})`);
    expect(owned).toEqual([]);
  });

  it('OK: grants mínimos — effinance_app só DML nas tabelas de escritório (sem TRUNCATE/REFERENCES/TRIGGER) e nada nas de identidade; login da API só o combinado nas de identidade e nada nas de escritório', async () => {
    const g = await rows<{ t: string; who: string; p: string }>(sql`
      select table_name as t, grantee as who, privilege_type as p from information_schema.role_table_grants
      where table_schema = 'public' and grantee in ('effinance_app', ${API_ROLE}, 'PUBLIC')`);
    const of = (who: string, t: string) => g.filter((x) => x.who === who && x.t === t).map((x) => x.p.toLowerCase()).sort();
    for (const t of await tenantTables()) {
      expect(of('effinance_app', t), t).toEqual(['delete', 'insert', 'select', 'update']);
      expect(of(API_ROLE, t), t).toEqual([]);
    }
    for (const t of IDENTITY) {
      expect(of('effinance_app', t), t).toEqual([]);
      expect(of(API_ROLE, t), t).toEqual([...IDENTITY_GRANTS[t as keyof typeof IDENTITY_GRANTS]].sort());
    }
    expect(g.filter((x) => x.who === 'PUBLIC')).toEqual([]);
    // Sem grants por coluna escondidos.
    expect(await rows(sql`select * from information_schema.column_privileges where table_schema='public' and grantee in ('effinance_app', ${API_ROLE}, 'PUBLIC')
      and (table_name, grantee, privilege_type) not in (select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema='public')`)).toEqual([]);
  });

  it('OK: produção (deploy/sql/grants-api.sql) concede ao login da API exatamente as tabelas de identidade — nenhuma tabela de escritório', async () => {
    const file = readFileSync(path.join(DEPLOY, 'sql/grants-api.sql'), 'utf8').replace(/--.*$/gm, '');
    const granted = new Set<string>();
    for (const m of file.matchAll(/GRANT\s+(?:SELECT|INSERT|UPDATE|DELETE)(?:\s*,\s*(?:SELECT|INSERT|UPDATE|DELETE))*\s+ON\s+([\s\S]*?)\s+TO\s+efficio\s*;/g)) {
      for (const t of m[1]!.split(',').map((s) => s.trim()).filter(Boolean)) granted.add(t);
    }
    expect([...granted].sort()).toEqual([...IDENTITY].sort());
    expect(file).toMatch(/REVOKE ALL ON ALL TABLES IN SCHEMA public FROM efficio/);
    expect(file).not.toMatch(/BYPASSRLS|SUPERUSER|TRUNCATE ON|GRANT ALL/i);
    const init = readFileSync(path.join(DEPLOY, 'db-init/10-efficio.sh'), 'utf8');
    expect(init).toMatch(/CREATE ROLE effinance_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
    expect(init).toMatch(/CREATE ROLE efficio LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
    expect(init).toMatch(/GRANT effinance_app TO efficio WITH INHERIT FALSE, SET TRUE;/);
  });

  it('OK: funções — nenhuma SECURITY DEFINER, todas com search_path fixo e sem EXECUTE para PUBLIC; schema public sem CREATE para PUBLIC; banco sem TEMP para PUBLIC', async () => {
    const fns = await rows<{ proname: string; prosecdef: boolean; proconfig: string[] | null; acl: string | null }>(sql`
      select p.proname, p.prosecdef, p.proconfig, p.proacl::text as acl from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`);
    expect(fns.length).toBeGreaterThan(20);
    for (const f of fns) {
      expect(f.prosecdef, f.proname).toBe(false);
      expect(f.proconfig, f.proname).toEqual(['search_path=pg_catalog, pg_temp']);
      expect(f.acl ?? '', f.proname).not.toMatch(/(^|[{,])=X/);
    }
    const [schema] = await rows<{ acl: string }>(sql`select nspacl::text as acl from pg_namespace where nspname='public'`);
    expect(schema!.acl).not.toMatch(/(^|[{,])=U?C/);
    const [db] = await rows<{ acl: string }>(sql`select datacl::text as acl from pg_database where datname = current_database()`);
    expect(db!.acl).not.toMatch(/(^|[{,])=/);
    expect(db!.acl).toMatch(new RegExp(`${API_ROLE}=c/`));
    // A tabela de migrações (schema drizzle) não é visível ao login da API.
    const [has] = await rows<{ ok: boolean }>(sql`select has_schema_privilege(${API_ROLE}, 'drizzle', 'USAGE') as ok`);
    expect(has!.ok).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------
// Dados: dois escritórios com todos os campos pessoais preenchidos por marcadores únicos
// ------------------------------------------------------------------------------------------------

let app: App;
let ana: Client; // dona do escritório A
let bia: Client; // dona do escritório B
let bruno: Client; // editor em A (para a exclusão de conta)
let wsA: string;
let wsB: string;
const seeds: Record<'A' | 'B', Seed> = {} as never;

interface Seed {
  tag: string;
  clientId: string;
  importedClientId: string;
  taskId: string;
  renewalTaskId: string | null;
  /** Valores que DEVEM estar cifrados no banco (marcador → onde entrou). */
  secret: { [k: string]: string };
  /** Valores que o sistema guarda em claro por desenho (pesquisáveis/listados): só relatados. */
  clear: Record<string, string>;
}

let seedNo = 31_000_000;
async function seedOffice(owner: Client, tag: string): Promise<Seed> {
  const t = tag.toLowerCase();
  const n = (k: number) => String(10 ** 9 + seedNo + k).slice(-8); // 8 dígitos
  seedNo += 101;
  const secret: Record<string, string> = {
    clientEmail: `${t}.empresa@titular.com.br`,
    clientExtraEmail: `${t}.extra@titular.com.br`,
    clientPhone: `119${n(1)}`,
    responsibleName: `${tag}resp Pessoafisica`,
    responsibleEmail: `${t}.socio@titular.com.br`,
    responsiblePhone: `119${n(2)}`,
    responsibleCpf: cpf(seedNo + 3),
    whatsapp: `${tag}Grupo${n(4)}`,
    zip: n(5),
    street: `Rua ${tag}rua Marcador`,
    complement: `Sala ${tag}sala`,
    district: `Bairro ${tag}bairro`,
    clientNotes: `${tag}obs Sigilosa do cliente`,
    simplesCode: `${tag}CODSIMPLES`,
    portalPassword: `${tag}SENHAPORTAL`,
    documentNote: `${tag}notadoc certificado`,
    supplierCpf: cpf(seedNo + 6),
    supplierEmail: `${t}.fornecedor@titular.com.br`,
    supplierStreet: `Avenida ${tag}fornec`,
    txNotes: `${tag}notalanc observacao`,
    taskDescription: `${tag}descricao da tarefa`,
    taskComment: `${tag}comentario da tarefa`,
    noteTitle: `${tag}anotacaotitulo`,
    noteContent: `${tag}anotacaoconteudo`,
    attachmentName: `${t}arquivo-sigiloso`,
    attachmentContent: `${tag}CONTEUDOANEXO`,
    officeResponsibleCpf: cpf(seedNo + 7),
    officeResponsibleEmail: `${t}.contador@escritorio.com.br`,
    officeResponsiblePhone: `119${n(8)}`,
    pixKey: `${t}.pix@escritorio.com.br`,
    unionResponsible: `${tag}sindic Pessoa`,
    unionResponsibleEmail: `${t}.sindicalista@sindicato.org.br`,
    unionNotes: `${tag}notasindicato`,
    onboardingTo: `${t}.destino@titular.com.br`,
    confirmName: `${tag}confirmante Leitor`,
    confirmCpf: cpf(seedNo + 9),
    importEmail: `${t}.importado@titular.com.br`,
    importResponsible: `${tag}importresp Pessoa`,
    importPhone: `119${n(10)}`,
  };
  const clear: Record<string, string> = {
    clientName: `${tag}cliente Ltda`,
    officePhone: `113${n(11)}`.slice(0, 10),
    officeEmail: `${t}.recepcao@escritorio.com.br`,
    unionEmail: `${t}.geral@sindicato.org.br`,
    stateRegistration: `${n(12)}`,
    inviteEmail: `${t}.convidado@escritorio.com.br`,
  };

  await ownDepartment(owner);
  const client = await owner.post('/clients', {
    name: clear.clientName,
    tradeName: `${tag}fantasia`,
    document: cnpj(seedNo + 13),
    taxRegime: 'simples_nacional',
    simplesAnnex: 'I',
    contractStartDate: '2025-01-10',
    email: secret.clientEmail,
    extraEmails: [secret.clientExtraEmail],
    phone: secret.clientPhone,
    responsibleName: secret.responsibleName,
    responsibleEmail: secret.responsibleEmail,
    responsiblePhone: secret.responsiblePhone,
    responsibleDocument: secret.responsibleCpf,
    whatsappGroup: `https://chat.whatsapp.com/${secret.whatsapp}`,
    zipCode: secret.zip,
    street: secret.street,
    number: '987',
    complement: secret.complement,
    district: secret.district,
    city: 'Campinas',
    state: 'SP',
    notes: secret.clientNotes,
    stateRegistration: clear.stateRegistration,
    simplesAccessCode: { action: 'set', value: secret.simplesCode },
    accountantPassword: { action: 'set', value: secret.portalPassword },
    documents: [{ kind: 'digital_certificate', expiresAt: '2026-10-25', note: secret.documentNote }],
  });
  expect(client.status, JSON.stringify(client.body)).toBe(201);
  const clientId = client.body.id as string;

  const supplier = await owner.post('/contacts', {
    name: `${tag}fornecedor Pessoa`,
    document: secret.supplierCpf,
    email: secret.supplierEmail,
    phone: `119${n(14)}`,
    street: secret.supplierStreet,
    notes: `${tag}notafornecedor`,
  });
  expect(supplier.status, JSON.stringify(supplier.body)).toBe(201);
  secret.supplierNotes = `${tag}notafornecedor`;

  const accountId = await createAccount(owner);
  const cat = await firstCategory(owner, 'expense');
  const tx = await owner.post('/transactions', {
    type: 'expense',
    amount: 12_345,
    date: '2026-10-10',
    description: `${tag} despesa`,
    accountId,
    categoryId: cat.id,
    notes: secret.txNotes,
  });
  expect(tx.status, JSON.stringify(tx.body)).toBe(201);

  const task = await owner.post('/tasks', { title: `${tag} tarefa`, description: secret.taskDescription, assigneeId: owner.userId, clientId, dueDate: '2026-10-30' });
  expect(task.status, JSON.stringify(task.body)).toBe(201);
  const taskId = task.body.id as string;
  expect((await owner.post(`/tasks/${taskId}/comments`, { text: secret.taskComment })).status).toBe(201);
  expect((await owner.post('/tasks/notes', { title: secret.noteTitle, content: secret.noteContent })).status).toBe(201);
  const pdf = Buffer.from(`%PDF-1.4\n% ${secret.attachmentContent}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`).toString('base64');
  const file = await owner.post(`/tasks/${taskId}/attachments`, { fileName: `${secret.attachmentName}.pdf`, contentType: 'application/pdf', content: pdf });
  expect(file.status, JSON.stringify(file.body)).toBe(201);
  const delivery = await owner.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [file.body.id] });
  expect(delivery.status, JSON.stringify(delivery.body)).toBe(201);

  const office = await owner.put('/office', {
    document: cnpj(seedNo + 15),
    legalName: `${tag} Contabilidade Ltda`,
    phone: clear.officePhone,
    email: clear.officeEmail,
    responsibleName: `${tag}contador Nome`,
    responsibleDocument: secret.officeResponsibleCpf,
    responsibleEmail: secret.officeResponsibleEmail,
    responsiblePhone: secret.officeResponsiblePhone,
    pixKeyType: 'email',
    pixKey: secret.pixKey,
  });
  expect(office.status, JSON.stringify(office.body)).toBe(200);

  const union = await owner.post('/unions', {
    name: `${tag} Sindicato dos Comerciários`,
    document: cnpj(seedNo + 16),
    email: clear.unionEmail,
    responsibleName: secret.unionResponsible,
    responsibleEmail: secret.unionResponsibleEmail,
    responsiblePhone: `119${n(17)}`,
    notes: secret.unionNotes,
    clientIds: [clientId],
  });
  expect(union.status, JSON.stringify(union.body)).toBe(201);

  expect((await owner.put('/onboarding/template', { params: ONBOARDING_DEFAULT_PARAMS, texts: {}, hidden: [] })).status).toBe(200);
  const link = await owner.post(`/clients/${clientId}/onboarding/links`, { channel: 'email', to: secret.onboardingTo });
  expect(link.status, JSON.stringify(link.body)).toBe(201);
  const token = String(link.body.url ?? link.body.link?.url ?? '').split('/o/')[1];
  expect(token, JSON.stringify(link.body)).toBeTruthy();
  const opened = await app.inject({ method: 'GET', url: `/api/public/onboarding/${token}`, headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' }, remoteAddress: '189.6.12.77' });
  expect(opened.statusCode, opened.body).toBe(200);
  const confirmed = await app.inject({
    method: 'POST',
    url: `/api/public/onboarding/${token}/confirm`,
    payload: { name: secret.confirmName, cpf: secret.confirmCpf },
    headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' },
    remoteAddress: '189.6.12.77',
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);

  // Importação do cadastro por CSV (função nova): um segundo cliente recebe e-mail, sócio e telefone.
  const imported = await owner.post('/clients', {
    name: `${tag}importado Ltda`,
    document: cnpj(seedNo + 18),
    taxRegime: 'presumed_profit',
    contractStartDate: '2025-01-10',
  });
  expect(imported.status).toBe(201);
  const importedDoc = (await owner.get(`/clients/${imported.body.id}`)).body.document as string;
  const header = CLIENT_IMPORT_COLUMNS.map((c) => c.header);
  const line: Record<string, string> = { CNPJ: importedDoc, 'E-mail': secret.importEmail!, 'Sócio/responsável': secret.importResponsible!, 'Telefone do sócio': secret.importPhone! };
  const csv = '﻿' + [header, header.map((h) => line[h] ?? '')].map((r) => r.join(';')).join('\r\n');
  const imp = await owner.post('/clients/import', { content: csv });
  expect(imp.status, JSON.stringify(imp.body)).toBe(200);

  // Tabela de serviços com vigência, cobrança ao concluir e renovação de certificado (tabelas novas da 0042/0043).
  const prices = (await owner.get('/service-prices')).body.items as { categoryId: string; categoryName: string }[];
  const certCat = prices.find((p) => p.categoryName === 'Certificado digital');
  expect(certCat, JSON.stringify(prices)).toBeDefined();
  expect((await owner.post(`/service-prices/${certCat!.categoryId}/periods`, { amount: 18_000 })).status).toBe(200);
  expect((await owner.post(`/clients/${clientId}/fees`, { amount: 100_000, dueDay: 5 })).status).toBeLessThan(300);
  const [renewal] = await rows<{ id: string }>(sql`select task_id as id from certificate_renewals where client_id = ${clientId}`);
  if (renewal) expect((await owner.patch(`/tasks/${renewal.id}/status`, { status: 'done' })).status).toBe(200);
  const invite = await owner.post('/workspaces/current/invites', { email: clear.inviteEmail, role: 'editor', name: `${tag}convidado Nome` });
  expect(invite.status, JSON.stringify(invite.body)).toBe(201);

  return { tag, clientId, importedClientId: imported.body.id, taskId, renewalTaskId: renewal?.id ?? null, secret, clear };
}

/** Lê TODAS as linhas cruas de TODAS as tabelas (superusuário: sem RLS) e diz onde cada valor aparece em claro. */
async function plaintextHits(values: Record<string, string>): Promise<{ key: string; where: string }[]> {
  const needles = Object.entries(values).map(([key, v]) => ({ key, low: v.toLowerCase(), hex: Buffer.from(v).toString('hex') }));
  const hits: { key: string; where: string }[] = [];
  for (const table of await publicTables()) {
    const data = await rows<{ j: Record<string, unknown> }>(sql.raw(`select to_jsonb(x) as j from public."${table}" x`));
    for (const { j } of data) {
      for (const [col, val] of Object.entries(j)) {
        if (val === null) continue;
        const text = (typeof val === 'string' ? val : JSON.stringify(val)).toLowerCase();
        for (const nd of needles) {
          if (text.includes(nd.low) || text.includes(nd.hex)) hits.push({ key: nd.key, where: `${table}.${col}` });
        }
      }
    }
  }
  return [...new Map(hits.map((h) => [`${h.key}@${h.where}`, h])).values()];
}

/** Log lines written by the API (pino) while the scenario ran. */
const logLines: string[] = [];

beforeAll(async () => {
  app = await createTestApp();
  await resetDb(app);
  ana = await registerUser(app, 'Ana Zqa Dona', `ana.zqadona-${Date.now()}@escritorio-a.com.br`);
  bia = await registerUser(app, 'Bia Zqb Dona', `bia.zqbdona-${Date.now()}@escritorio-b.com.br`);
  wsA = (await ana.get('/auth/me')).body.workspace.id;
  wsB = (await bia.get('/auth/me')).body.workspace.id;
  bruno = await member(app, ana, 'editor', 'Bruno Zqexcluido Editor');
  seeds.A = await seedOffice(ana, 'ZQA');
  seeds.B = await seedOffice(bia, 'ZQB');
  // Bruno trabalha em A: comenta, é responsável por uma tarefa e recebe uma tarefa reatribuída.
  expect((await ana.post('/tasks/departments', { name: 'Equipe Bruno', memberIds: [bruno.userId] })).status).toBe(201);
  const t = await bruno.post('/tasks', { title: 'Tarefa do Bruno', assigneeId: bruno.userId, dueDate: '2026-10-30' });
  expect(t.status, JSON.stringify(t.body)).toBe(201);
  expect((await bruno.post(`/tasks/${seeds.A.taskId}/comments`, { text: 'Comentário do Bruno' })).status).toBe(201);
}, 120_000);

afterAll(async () => {
  await app?.close();
});

describe('D2 cifra por campo: prova na linha crua do banco', () => {
  it('OK: nenhum dado pessoal/sigiloso dos dois escritórios aparece em claro em nenhuma coluna de nenhuma tabela (CPF, e-mails, telefones, endereço, observações, acessos, documentos, anexos, Pix, onboarding, importação CSV)', async () => {
    const all = { ...prefix('A', seeds.A.secret), ...prefix('B', seeds.B.secret) };
    const hits = await plaintextHits(all);
    expect(hits).toEqual([]);
  });

  it('OK: as colunas cifradas guardam o formato v1.<iv>.<ct> com IV único (mesmo valor cifrado duas vezes ≠) e AAD por escritório/tabela/coluna (texto de A colado em B não decifra)', async () => {
    const [a] = await rows<Row>(sql`select email, responsible_document, accountant_password from contacts where id = ${seeds.A.clientId}`);
    expect(a!.email).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{23,}$/);
    expect(a!.responsible_document).toMatch(/^v1\./);
    expect(a!.accountant_password).toMatch(/^v1\./);
    // Dois e-mails iguais em escritórios diferentes não geram o mesmo texto cifrado.
    const ivs = await rows<{ iv: string }>(sql`select split_part(email, '.', 2) as iv from contacts where email like 'v1.%'`);
    expect(new Set(ivs.map((r) => r.iv)).size).toBe(ivs.length);
    // Ciphertext de A copiado para o cliente de B: a API de B não decifra (AAD com o workspace).
    const [b] = await rows<Row>(sql`select email from contacts where id = ${seeds.B.clientId}`);
    await admin().execute(sql`update contacts set email = ${a!.email} where id = ${seeds.B.clientId}`);
    const res = await bia.get(`/clients/${seeds.B.clientId}`);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(seeds.A.secret.clientEmail);
    await admin().execute(sql`update contacts set email = ${b!.email} where id = ${seeds.B.clientId}`);
    expect((await bia.get(`/clients/${seeds.B.clientId}`)).body.email).toBe(seeds.B.secret.clientEmail);
  });

  it('OK: índices cegos — CPF/CNPJ por HMAC com chave por escritório (o mesmo CNPJ em A e B tem hash diferente) e com domínio por campo', async () => {
    const doc = (await ana.get(`/clients/${seeds.A.clientId}`)).body.document as string;
    const other = await bia.post('/clients', { name: 'Mesmo CNPJ em B', document: doc, taxRegime: 'presumed_profit', contractStartDate: '2025-01-10' });
    expect(other.status).toBe(201);
    const hashes = await rows<{ h: string; w: string }>(sql`select document_hash as h, workspace_id as w from contacts where id in (${seeds.A.clientId}, ${other.body.id})`);
    expect(hashes).toHaveLength(2);
    expect(hashes[0]!.h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashes[0]!.h).not.toBe(hashes[1]!.h);
    // A busca exata por CNPJ funciona só dentro do próprio escritório.
    const found = await ana.get(`/search?q=${doc}`);
    expect(JSON.stringify(found.body)).toContain(seeds.A.clientId);
    expect(JSON.stringify(found.body)).not.toContain(other.body.id);
    await bia.del(`/clients/${other.body.id}`);
  });

  it('OK: a chave do escritório só existe embrulhada (wrapped_key + key_id) e o login de tenant não lê a tabela workspaces', async () => {
    const ws = await rows<Row>(sql`select wrapped_key, key_id from workspaces where id in (${wsA}, ${wsB})`);
    for (const w of ws) {
      expect(w.wrapped_key).toMatch(/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{40,}$/);
      expect(w.key_id).toMatch(/^(local|aws):/);
    }
    await failsWith(asTenant(wsA, sql`select wrapped_key from workspaces`), /permission denied/);
    await failsWith(asTenant(wsA, sql`select password_hash from users`), /permission denied/);
    await failsWith(asTenant(wsA, sql`select wrapped_key from platform_keys`), /permission denied/);
    await failsWith(asTenant(wsA, sql`select * from audit_logs`), /permission denied/);
    await failsWith(asTenant(wsA, sql`select * from email_log`), /permission denied/);
  });

  it('OK: login da API fora do papel de tenant não lê tabela de escritório (falha fechada)', async () => {
    const { createDb } = await import('../src/db/client');
    const conn = createDb(process.env.DATABASE_URL);
    try {
      await failsWith(conn.db.execute(sql`select count(*) from contacts`), /permission denied/);
      await failsWith(conn.db.execute(sql`select count(*) from service_prices`), /permission denied/);
      await failsWith(conn.db.execute(sql`select count(*) from task_charges`), /permission denied/);
      await failsWith(conn.db.execute(sql`truncate audit_logs`), /permission denied/);
      await failsWith(conn.db.execute(sql`delete from audit_logs`), /permission denied/);
      await failsWith(conn.db.execute(sql`create temp table x(i int)`), /permission denied/);
    } finally {
      await conn.client.end({ timeout: 5 });
    }
  });
});

/** Rejects with a message (or the Postgres cause, Drizzle wraps it) matching `re`. */
async function failsWith(p: Promise<unknown>, re: RegExp, label = ''): Promise<void> {
  let err: any = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err, `${label}: não falhou`).not.toBeNull();
  expect(`${err.message} ${err.cause?.message ?? ''}`, label).toMatch(re);
}

function prefix(p: string, o: Record<string, string>) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [`${p}.${k}`, v]));
}

/** Runs `q` as effinance_app with `app.workspace_id` = ws (null = no setting), like withTenant. */
async function asTenant<T = Row>(ws: string | null, q: ReturnType<typeof sql>, extra?: ReturnType<typeof sql>): Promise<T[]> {
  return admin().transaction(async (tx) => {
    await tx.execute(sql`select set_config('role', 'effinance_app', true), set_config('app.workspace_id', ${ws ?? ''}, true)`);
    if (extra) await tx.execute(extra);
    return (await tx.execute(q)) as unknown as T[];
  });
}

describe('D3 RLS em comportamento (linhas reais dos dois escritórios)', () => {
  it('OK: sem app.workspace_id o papel da aplicação vê 0 linhas em TODAS as tabelas de escritório; com A vê só A; com B só B', async () => {
    const empty: string[] = [];
    for (const t of await tenantTables()) {
      const [none] = await asTenant<{ n: number }>(null, sql.raw(`select count(*)::int as n from public."${t}"`));
      expect(none!.n, t).toBe(0);
      const [foreign] = await asTenant<{ n: number }>(wsA, sql.raw(`select count(*)::int as n from public."${t}" where workspace_id <> '${wsA}'`));
      expect(foreign!.n, t).toBe(0);
      const [total] = await rows<{ n: number }>(sql.raw(`select count(*)::int as n from public."${t}" where workspace_id = '${wsA}'`));
      const [seen] = await asTenant<{ n: number }>(wsA, sql.raw(`select count(*)::int as n from public."${t}"`));
      expect(seen!.n, t).toBe(total!.n);
      if (total!.n === 0) empty.push(t);
    }
    // Tabelas sem linha no cenário (a prova de USING acima é vazia nelas; o catálogo cobre a política).
    console.info('[D3] tabelas de escritório sem linhas no cenário:', empty.join(', '));
  });

  it('OK: WITH CHECK — dentro de A, mover qualquer linha para B (UPDATE workspace_id) é recusado em todas as tabelas com linhas', async () => {
    let checked = 0;
    for (const t of await tenantTables()) {
      const [total] = await rows<{ n: number }>(sql.raw(`select count(*)::int as n from public."${t}" where workspace_id = '${wsA}'`));
      if (total!.n === 0) continue;
      await failsWith(asTenant(wsA, sql.raw(`update public."${t}" set workspace_id = '${wsB}'`)), /row-level security|violates|foreign key/, t);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
    console.info(`[D3] WITH CHECK provado em ${checked} tabelas com linhas`);
  });

  it('OK: as políticas de link público só mostram a linha do hash exato, ativa, só para leitura', async () => {
    const [link] = await rows<{ token_hash: string; id: string }>(sql`select token_hash, id from onboarding_links where workspace_id = ${wsA} limit 1`);
    const viaToken = await asTenant<{ id: string }>(null, sql`select id from onboarding_links`, sql`select set_config('app.onboarding_token', ${link!.token_hash}, true)`);
    expect(viaToken.map((r) => r.id)).toEqual([link!.id]);
    const wrong = await asTenant(null, sql`select id from onboarding_links`, sql`select set_config('app.onboarding_token', ${'0'.repeat(64)}, true)`);
    expect(wrong).toEqual([]);
    // O token não abre as outras tabelas nem permite alterar o link.
    const upd = await asTenant<{ id: string }>(null, sql`update onboarding_links set revoked_at = now() returning id`, sql`select set_config('app.onboarding_token', ${link!.token_hash}, true)`);
    expect(upd).toEqual([]);
    const others = await asTenant<{ n: number }>(null, sql`select count(*)::int as n from contacts`, sql`select set_config('app.onboarding_token', ${link!.token_hash}, true)`);
    expect(others[0]!.n).toBe(0);
    const [d] = await rows<{ token_hash: string }>(sql`select token_hash from task_deliveries where workspace_id = ${wsB} limit 1`);
    const del = await asTenant<{ w: string }>(null, sql`select workspace_id as w from task_deliveries`, sql`select set_config('app.delivery_token', ${d!.token_hash}, true)`);
    expect(del.map((r) => r.w)).toEqual([wsB]);
  });

  it('OK: chaves estrangeiras compostas — em A não dá para apontar para o cliente/tarefa de B (nem com o id certo)', async () => {
    const [cat] = await asTenant<{ id: string }>(wsA, sql`select id from task_categories limit 1`);
    await failsWith(
      asTenant(wsA, sql`insert into service_prices (workspace_id, category_id, amount, start_date, end_date) values (${wsA}, ${(await rows<{ id: string }>(sql`select id from task_categories where workspace_id = ${wsB} limit 1`))[0]!.id}, 1, '2030-01-01', '2030-12-31')`),
      /foreign key|violates/,
    );
    await failsWith(
      asTenant(wsA, sql`insert into certificate_renewals (workspace_id, client_id, expires_at, task_id) values (${wsA}, ${seeds.B.clientId}, '2030-01-01', ${seeds.A.taskId})`),
      /foreign key|violates/,
    );
    await failsWith(
      asTenant(wsA, sql`insert into task_charges (workspace_id, task_id, transaction_id, amount) select ${wsA}, ${seeds.B.taskId}, id, 1 from transactions limit 1`),
      /foreign key|violates/,
    );
    expect(cat).toBeDefined();
  });
});

// ------------------------------------------------------------------------------------------------
// Migrações e SQL dinâmico (estático, sobre os arquivos de produção)
// ------------------------------------------------------------------------------------------------

describe('D4 migrações e injeção de SQL', () => {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();

  it('OK: nenhuma migração desliga RLS, concede BYPASSRLS/SUPERUSER, cria SECURITY DEFINER, concede a PUBLIC ou grava senha; todo DROP POLICY é recriado em seguida', () => {
    for (const f of files) {
      // Sem comentários e sem literais de texto (mensagens de RAISE citam "disable row level security").
      const text = readFileSync(path.join(MIGRATIONS, f), 'utf8').replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
      expect(text, f).not.toMatch(/DISABLE ROW LEVEL SECURITY|NO FORCE ROW LEVEL SECURITY|\bBYPASSRLS\b|\bSUPERUSER\b|SECURITY DEFINER|GRANT [^;]* TO PUBLIC|\bPASSWORD\b|row_security/i);
      for (const m of text.matchAll(/DROP POLICY IF EXISTS "([a-z_]+)" ON "([a-z_]+)";/g)) {
        expect(text.slice(m.index!), `${f}: ${m[1]}`).toMatch(new RegExp(`^DROP POLICY IF EXISTS "${m[1]}" ON "${m[2]}";\\s*(-->\\s*statement-breakpoint\\s*)?CREATE POLICY "${m[1]}" ON "${m[2]}"`));
      }
    }
  });

  it('OK: todo backfill (UPDATE/INSERT/DELETE em tabela de escritório) depois da 0003 roda por escritório com set_config(app.workspace_id) — FORCE RLS vale para o dono', async () => {
    const tenant = new Set(await tenantTables());
    const offenders: string[] = [];
    for (const f of files.filter((x) => x >= '0004')) {
      const text = readFileSync(path.join(MIGRATIONS, f), 'utf8').replace(/--.*$/gm, '');
      for (const stmt of text.split('--> statement-breakpoint')) {
        if (/CREATE (OR REPLACE )?FUNCTION/i.test(stmt)) continue; // corpo de gatilho: roda na requisição
        for (const m of stmt.matchAll(/\b(UPDATE|INSERT INTO|DELETE FROM)\s+(?:"public"\.)?"?([a-z_]+)"?/gi)) {
          if (!tenant.has(m[2]!)) continue;
          if (!/set_config\('app\.workspace_id', (ws|v_ws)::text, true\)/.test(stmt)) offenders.push(`${f}: ${m[1]} ${m[2]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('OK: sql.raw/sql.identifier em apps/api/src só com constantes do código (nenhum valor de entrada)', () => {
    const src = path.join(API_ROOT, 'src');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) {
          readFileSync(p, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (/sql\.raw\(|sql\.identifier\(|\.unsafe\(/.test(line)) found.push(`${path.relative(src, p)}:${i + 1}: ${line.trim()}`);
            });
        }
      }
    };
    walk(src);
    const allowed = [
      /sql\.raw\(`'\$\{ENCRYPTED_FIELD_PATTERN\}'`\)/,
      /sql\.raw\(`'\$\{ENCRYPTED_TEXT_PATTERN\}'`\)/,
      /sql\.raw\(String\((max|ENCRYPTED_TEXT_MAX)\)\)/,
      /sql\.raw\(MONTH_KEY_PATTERN\)/,
      /sql\.identifier\('fee'\)/,
      /sql\.raw\(`alter table \$\{row\.table\} validate constraint \$\{row\.constraint\}`\)/, // nomes do catálogo filtrados por DEFERRED_CHECKS
    ];
    const unexpected = found.filter((l) => !allowed.some((re) => re.test(l)));
    expect(unexpected).toEqual([]);
  });

  it('OK: busca com curingas e aspas não quebra nem amplia o filtro (LIKE escapado, parâmetros ligados)', async () => {
    for (const q of [`%`, `_`, `' or 1=1 --`, `\\`, `%${'_'.repeat(5)}%`]) {
      const res = await ana.get(`/search?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('ZQB');
    }
    const all = await ana.get(`/clients?search=${encodeURIComponent('%')}`);
    expect(all.status).toBe(200);
    expect(JSON.stringify(all.body)).not.toContain('ZQAcliente');
  });
});

// ------------------------------------------------------------------------------------------------
// Logs e trilha de auditoria
// ------------------------------------------------------------------------------------------------

describe('D5 o que vaza em audit_logs e nos logs da aplicação', () => {
  it('OK: audit_logs não tem nome, e-mail, CPF, telefone nem texto dos clientes; IP sempre truncado', async () => {
    const logs = await rows<Row>(sql`select action, ip, user_agent, metadata from audit_logs`);
    expect(logs.length).toBeGreaterThan(10);
    const text = JSON.stringify(logs.map((l) => l.metadata)).toLowerCase();
    for (const v of [...Object.values(seeds.A.secret), ...Object.values(seeds.B.secret), seeds.A.clear.clientName, seeds.A.clear.inviteEmail, 'ana.zqadona', 'bruno zqexcluido']) {
      expect(text, v).not.toContain(v!.toLowerCase());
    }
    for (const l of logs) if (l.ip) expect(l.ip).toMatch(/\.x$|:x$/);
  });

  it('OK: onboarding_accesses / task_delivery_events / sessions guardam IP truncado (/24)', async () => {
    for (const t of ['onboarding_accesses', 'task_delivery_events', 'sessions']) {
      const r = await rows<{ ip: string | null }>(sql.raw(`select ip from public."${t}" where ip is not null`));
      for (const { ip } of r) expect(ip, t).toMatch(/\.x$|:x$/);
    }
    const [c] = await rows<{ ip: string }>(sql`select confirmed_ip as ip from onboarding_links where confirmed_ip is not null limit 1`);
    expect(c!.ip).toBe('189.6.12.x');
  });

  it('OK: email_log — linhas de escritório com destinatário/assunto/conteúdo cifrados; sem escritório, e-mail mascarado', async () => {
    const r = await rows<Row>(sql`select workspace_id, kind, recipient, subject, payload from email_log`);
    expect(r.length).toBeGreaterThan(0);
    for (const e of r) {
      if (e.workspace_id) {
        expect(e.recipient).toMatch(/^v1\./);
        expect(e.subject).toMatch(/^v1\./);
      } else {
        expect(e.recipient).toMatch(/^.\*\*\*@/);
      }
    }
  });

});

// ------------------------------------------------------------------------------------------------
// Exportação LGPD, exclusão e retenção
// ------------------------------------------------------------------------------------------------

describe('D6 exportação LGPD (portabilidade)', () => {
  let exported: Row;
  beforeAll(async () => {
    expect((await ana.post('/auth/reauthenticate', { password: TEST_PASSWORD })).status).toBeLessThan(300);
    const res = await ana.get('/workspaces/current/export');
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    exported = res.body;
  });

  it('OK: traz os dados do próprio escritório decifrados (CPF, e-mails, acessos, observações, Pix, confirmação de leitura) e nada do outro escritório', () => {
    const text = JSON.stringify(exported).toLowerCase();
    for (const [k, v] of Object.entries(seeds.A.secret)) {
      if (k === 'attachmentContent') continue; // conteúdo dos anexos é baixado um a um (decisão documentada)
      if (k === 'noteTitle' || k === 'noteContent') continue; // anotações são pessoais: conferidas abaixo
      expect(text, `A.${k}`).toContain(v.toLowerCase());
    }
    expect(text).toContain(seeds.A.secret.noteTitle!.toLowerCase());
    for (const v of [...Object.values(seeds.B.secret), ...Object.values(seeds.B.clear), 'bia.zqbdona']) expect(text, v).not.toContain(v.toLowerCase());
  });

  it('OK: inclui as tabelas novas — service_prices com vigência (startDate/endDate), task_charges e certificate_renewals — só de A', async () => {
    expect(exported.servicePrices.length).toBeGreaterThan(0);
    for (const p of exported.servicePrices) {
      expect(p.workspaceId).toBe(wsA);
      expect(p.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p.endDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const [n] = await rows<{ p: number; c: number; r: number }>(sql`select
      (select count(*)::int from service_prices where workspace_id = ${wsA}) as p,
      (select count(*)::int from task_charges where workspace_id = ${wsA}) as c,
      (select count(*)::int from certificate_renewals where workspace_id = ${wsA}) as r`);
    expect(exported.servicePrices).toHaveLength(n!.p);
    expect(exported.taskCharges).toHaveLength(n!.c);
    expect(exported.certificateRenewals).toHaveLength(n!.r);
    expect(n!.r).toBeGreaterThan(0);
    for (const r of [...exported.taskCharges, ...exported.certificateRenewals]) expect(r.workspaceId).toBe(wsA);
  });

  it('OK: não leva segredos de infraestrutura (hash de token, chave embrulhada, hash de senha, refresh token do Drive, índice do documento)', () => {
    const text = JSON.stringify(exported);
    expect(text).not.toMatch(/tokenHash|wrappedKey|passwordHash|refreshToken|documentHash|mfaSecret/);
  });

  it('OK (corrigido 14/12/2026): a exportação não leva o índice cego do nome do responsável', () => {
    const c = (exported.contacts as Row[]).find((x) => x.id === seeds.A.clientId)!;
    expect(c).toBeDefined();
    expect(Object.keys(c)).not.toContain('responsibleNameHash');
  });

  it('OK: tabelas de escritório cobertas pela exportação (as ausentes são marcadores internos ou configuração sem dado pessoal)', async () => {
    const camel = (s: string) => s.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
    const keys = new Set(Object.keys(exported));
    // Contas aninhadas na conexão, itens no reajuste; office/driveConnection/onboardingTemplate no singular.
    const alias: Record<string, string> = {
      offices: 'office',
      bank_connection_accounts: 'bankConnections',
      fee_adjustment_items: 'feeAdjustments',
      drive_connections: 'driveConnection',
      onboarding_templates: 'onboardingTemplate',
    };
    const missing = (await tenantTables()).filter((t) => !keys.has(alias[t] ?? camel(t)));
    // Fora: FITIDs de importações desfeitas, itens removidos dos grupos padrão e marcadores de geração (sem dado pessoal).
    console.info('[D6] fora da exportação:', missing.join(', '));
    expect(missing.sort()).toEqual(['import_tombstones', 'regime_group_exclusions', 'task_generation_marks', 'task_generation_state']);
  });

  it('OK: só a dona exporta (editor recebe 403) e a exportação fica na trilha de auditoria', async () => {
    expect((await bruno.post('/auth/reauthenticate', { password: TEST_PASSWORD })).status).toBeLessThan(300);
    expect((await bruno.get('/workspaces/current/export')).status).toBe(403);
    const [a] = await rows<{ n: number }>(sql`select count(*)::int as n from audit_logs where action = 'data.exported' and workspace_id = ${wsA}`);
    expect(a!.n).toBeGreaterThan(0);
  });
});

describe('D7 exclusão, retenção e backups', () => {
  it('OK: excluir a conta de um membro apaga o nome e o e-mail dele de TODAS as tabelas (pseudonimização dos autores)', async () => {
    const name = 'Bruno Zqexcluido Editor';
    const email = bruno.email;
    const before = await plaintextHits({ name, email });
    expect(before.length).toBeGreaterThan(1);
    const res = await bruno.del('/auth/me', { password: TEST_PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    const after = await plaintextHits({ name, email, first: 'Zqexcluido' });
    expect(after).toEqual([]);
  });

  it('OK: excluir um escritório apaga todas as linhas dele em todas as tabelas (inclui service_prices, task_charges, certificate_renewals, email_log, audit_logs) e não toca no outro', async () => {
    // Bia cria um segundo escritório, recebe dados e o exclui.
    const created = await bia.post('/workspaces', { name: 'ZQC Escritório temporário', kind: 'business' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const wsC = created.body.id as string;
    expect((await bia.post('/auth/switch-workspace', { workspaceId: wsC })).status).toBe(200);
    const c = await seedOffice(bia, 'ZQC');
    const countsB = await perWorkspaceCounts(wsB);
    const countsC = await perWorkspaceCounts(wsC);
    expect(Object.values(countsC).reduce((a, b) => a + b, 0)).toBeGreaterThan(50);
    const del = await bia.del('/workspaces/current', { confirmName: 'ZQC Escritório temporário', password: TEST_PASSWORD });
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    const left = Object.entries(await perWorkspaceCounts(wsC)).filter(([, n]) => n > 0);
    expect(left).toEqual([]);
    // B intacto (a sessão nova da troca de escritório é a única diferença esperada).
    const { sessions: _s1, ...afterB } = await perWorkspaceCounts(wsB);
    const { sessions: _s0, ...beforeB } = countsB;
    expect(afterB).toEqual(beforeB);
    // E nenhum valor do escritório excluído sobra em claro em lugar nenhum (convite pendente incluído).
    expect(await plaintextHits({ ...c.secret, ...c.clear })).toEqual([]);
  });

  it('OK (documentado 14/12/2026): backups anteriores à exclusão continuam legíveis até saírem da guarda — o código e a doc não prometem mais o contrário', async () => {
    // Simula o backup: copia a linha do escritório (wrapped_key) e um campo cifrado antes de excluir.
    const created = await bia.post('/workspaces', { name: 'ZQD Escritório do backup', kind: 'business' });
    const wsD = created.body.id as string;
    expect((await bia.post('/auth/switch-workspace', { workspaceId: wsD })).status).toBe(200);
    const client = await bia.post('/clients', { name: 'ZQD Cliente', document: cnpj(seedNo + 999), taxRegime: 'presumed_profit', contractStartDate: '2025-01-10', email: 'zqd.backup@titular.com.br' });
    expect(client.status).toBe(201);
    const [backup] = await rows<Row>(sql`select w.wrapped_key, w.key_id, c.email from workspaces w join contacts c on c.workspace_id = w.id where w.id = ${wsD}`);
    expect((await bia.del('/workspaces/current', { confirmName: 'ZQD Escritório do backup', password: TEST_PASSWORD })).status).toBe(204);
    // Depois da exclusão, com a MESMA chave mestra do servidor (o restaurar.sh exige a mesma), o backup abre:
    const dek = await keyProvider().decryptDataKey(wsD, backup!.wrapped_key, backup!.key_id);
    const cipher = await FieldCipher.create(wsD, dek);
    const recovered = await cipher.decrypt('contacts', 'email', backup!.email);
    // Fato aceito e documentado: o backup antigo abre até sair do prazo de guarda.
    expect(recovered).toBe('zqd.backup@titular.com.br');
    expect(readFileSync(path.join(path.dirname(DEPLOY), 'apps/api/src/modules/workspaces/service.ts'), 'utf8')).not.toMatch(/can no longer be decrypted/);
  });

  it('OK: backups (deploy/scripts/backup.sh) — pg_dump direto no gpg AES256 simétrico, sem arquivo em claro no disco, umask 077, conferência do arquivo; restauração reaplica os grants mínimos', () => {
    const b = readFileSync(path.join(DEPLOY, 'scripts/backup.sh'), 'utf8');
    expect(b).toMatch(/pg_dump[^\n]*\\\n\s*\|\s*gpg "\$\{gpg_opts\[@\]\}" --symmetric --cipher-algo AES256/);
    expect(b).toMatch(/umask 077/);
    expect(b).toMatch(/chmod 700 "\$BACKUP_DIR"/);
    expect(b).toMatch(/--passphrase-file "\$PASS_FILE"/);
    expect(b).not.toMatch(/pg_dump[^|\n]*>\s*"?\$/); // nunca redireciona o dump para arquivo
    expect(b).toMatch(/rclone copy "\$final"/); // só o .gpg sai do servidor
    const r = readFileSync(path.join(DEPLOY, 'scripts/restaurar.sh'), 'utf8');
    expect(r).toMatch(/REASSIGN OWNED BY efficio TO efficio_owner/);
    expect(r).toMatch(/grants_api "\$novo"/);
  });

  it('OK: retenção — limpeza de sessões, links de senha, convites, eventos de webhook (30 d), email_log (90 d) e auditoria (mínimo 6 meses) pelo dono; o login da API não apaga a trilha', async () => {
    const { purgeExpiredSecurityRows, purgeExpiredAuditLogs } = await import('../src/db/retention');
    const { createDb } = await import('../src/db/client');
    await admin().execute(sql`insert into audit_logs (action, created_at) values ('zq.velho', now() - interval '10 years'), ('zq.recente', now() - interval '5 months')`);
    const conn = createDb(process.env.DATABASE_URL);
    try {
      await failsWith(purgeExpiredAuditLogs(conn.db, 24), /permission denied/);
    } finally {
      await conn.client.end({ timeout: 5 });
    }
    // Pedir 1 mês não apaga menos de 6 (mínimo): o registro de 5 meses fica.
    const owner = await purgeExpiredSecurityRows(admin(), new Date(), { auditLogRetentionMonths: 1 });
    expect(owner.auditLogs).toBeGreaterThan(0);
    const left = await rows<{ action: string }>(sql`select action from audit_logs where action like 'zq.%'`);
    expect(left.map((r) => r.action)).toEqual(['zq.recente']);
  });
});

describe('D7b retenção do cliente inativo', () => {
  it('OK: cliente inativo além do prazo fiscal perde acessos, CPF, e-mail e telefone do responsável (job diário, como effinance_app + RLS); o nome do responsável fica', async () => {
    const { purgeInactiveClientData } = await import('../src/modules/clients/service');
    const { withTenant } = await import('../src/lib/tenant');
    const id = seeds.B.clientId;
    await admin().execute(sql`update contacts set status = 'inactive', inactivated_at = '2010-01-01', inactivation_reason = 'contract_end' where id = ${id}`);
    // Rodando no escritório A nada muda no cliente de B (RLS + filtro).
    expect(await withTenant(admin(), wsA, (tx) => purgeInactiveClientData(tx, wsA, '2026-10-20'))).toBe(0);
    expect(await withTenant(admin(), wsB, (tx) => purgeInactiveClientData(tx, wsB, '2026-10-20'))).toBe(1);
    const [c] = await rows<Row>(sql`select simples_access_code, accountant_password, responsible_document, responsible_email, responsible_phone, responsible_name from contacts where id = ${id}`);
    expect(c).toMatchObject({ simples_access_code: null, accountant_password: null, responsible_document: null, responsible_email: null, responsible_phone: null });
    expect(c!.responsible_name).toMatch(/^v1\./);
  });
});

async function perWorkspaceCounts(ws: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const withWs = await rows<{ t: string }>(sql`select table_name as t from information_schema.columns where table_schema='public' and column_name='workspace_id' order by 1`);
  for (const { t } of withWs) {
    const [r] = await rows<{ n: number }>(sql.raw(`select count(*)::int as n from public."${t}" where workspace_id = '${ws}'`));
    out[t] = r!.n;
  }
  const [u] = await rows<{ n: number }>(sql.raw(`select count(*)::int as n from users where last_workspace_id = '${ws}'`));
  out['users.last_workspace_id'] = u!.n;
  return out;
}

// Por último: cada buildApp reconfigura o keyring global; um app fechado antes dos outros testes os quebraria.
describe('D8 logs da aplicação (pino)', () => {
  it('OK: logs da API (pino) — URL com CPF/e-mail na query, token no caminho e erro com valor não gravam o dado pessoal', async () => {
    const sink = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(String(chunk));
        cb();
      },
    });
    const logged = await buildApp({ logger: { level: 'info', stream: sink } as never, platform: {} });
    await logged.ready();
    try {
      const login = await logged.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ana.email, password: TEST_PASSWORD } });
      const token = login.json().token as string;
      const h = { authorization: `Bearer ${token}` };
      const cpfA = seeds.A.secret.responsibleCpf;
      await logged.inject({ method: 'GET', url: `/api/search?q=${cpfA}`, headers: h });
      await logged.inject({ method: 'GET', url: `/api/contacts?search=${encodeURIComponent(seeds.A.secret.supplierEmail!)}`, headers: h });
      await logged.inject({ method: 'GET', url: `/api/public/onboarding/abcdefabcdefabcdefabcdefabcdefabcdefabcdefab`, headers: {} });
      await logged.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'naoexiste.zqlog@titular.com.br', password: 'errada-123456' } });
    } finally {
      await logged.close();
    }
    const all = logLines.join('\n').toLowerCase();
    expect(logLines.length).toBeGreaterThan(5);
    for (const v of [seeds.A.secret.responsibleCpf, seeds.A.secret.supplierEmail, 'naoexiste.zqlog', ana.email.toLowerCase(), 'abcdefabcdefabcdefabcdefabcdefabcdefabcdefab']) {
      expect(all, v).not.toContain(v!.toLowerCase());
    }
    expect(all).not.toMatch(/authorization|cookie|bearer/);
  });

  it('OK (corrigido 14/12/2026): o CEP consultado em /cep/:cep não vai para o log de requisições', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const logged = await buildApp({ logger: { level: 'info', stream: sink } as never, platform: {} });
    await logged.ready();
    try {
      const login = await logged.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ana.email, password: TEST_PASSWORD } });
      const h = { authorization: `Bearer ${login.json().token}` };
      await logged.inject({ method: 'GET', url: `/api/cep/${seeds.A.secret.zip}`, headers: h });
    } finally {
      await logged.close();
    }
    // O CEP do endereço do cliente é cifrado no banco (contacts.zip_code), mas o log guarda o mesmo valor em claro.
    expect(lines.join('\n')).not.toContain(seeds.A.secret.zip);
  });
});
