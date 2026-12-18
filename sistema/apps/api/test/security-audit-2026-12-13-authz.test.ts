// Auditoria de autorização e isolamento entre escritórios — 13/12/2026 (do zero).
// Dois escritórios (A e B) e os papéis Dono, Sócio, Administrador (editor) e Colaborador (viewer), com
// permissões ajustadas. Cada teste "OK:" prova uma defesa; "FALHA:" prova uma falha (fica falhando).
//
// Rodar (em sistema/apps/api):
//   PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_sec_authz \
//     npx vitest run test/security-audit-2026-12-13-authz.test.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { admin, clientFor, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client, type Res } from './helpers';
import { cnpj, member, PDF_BASE64, workspaceOf } from './task-helpers';

let app: App;
const MARK = 'ZXQA13';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Probe = [Method, string, unknown?];

function call(c: Client, [method, url, body]: Probe): Promise<Res<any>> {
  switch (method) {
    case 'GET':
      return c.get(url);
    case 'POST':
      return c.post(url, body);
    case 'PUT':
      return c.put(url, body);
    case 'PATCH':
      return c.patch(url, body);
    default:
      return c.del(url, body);
  }
}

const ok2xx = (s: number) => s >= 200 && s < 300;

function must(res: Res<any>, status: number, what: string) {
  expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBe(status);
  return res.body;
}

// ---------------------------------------------------------------------------------------------------
// Cenário: escritório A (Ana dona, Pedro sócio, Bruno administrador, Carla colaboradora) e B (Beto dono).
// ---------------------------------------------------------------------------------------------------

interface World {
  ana: Client;
  pedro: Client;
  bruno: Client;
  carla: Client;
  beto: Client;
  wsA: string;
  wsB: string;
  a: Record<string, string>;
  b: Record<string, string>;
}
let w: World;

async function seedA(ana: Client) {
  const ids: Record<string, string> = {};
  ids.account = must(await ana.post('/accounts', { name: `Conta ${MARK}`, type: 'checking', initialBalance: 100000 }), 201, 'conta').id;
  ids.account2 = must(await ana.post('/accounts', { name: `Reserva ${MARK}`, type: 'savings', initialBalance: 0 }), 201, 'conta2').id;
  ids.card = must(await ana.post('/credit-cards', { name: `Cartão ${MARK}`, bank: 'nubank', brand: 'visa', limit: 100000, closingDay: 3, dueDay: 10 }), 201, 'cartão').id;
  ids.goal = must(await ana.post('/goals', { name: `Meta ${MARK}`, targetAmount: 100000 }), 201, 'meta').id;
  ids.contribution = must(await ana.post(`/goals/${ids.goal}/contributions`, { amount: 1000, date: '2026-10-01' }), 201, 'aporte').id;
  ids.supplier = must(await ana.post('/contacts', { name: `Fornecedor ${MARK}`, notes: `nota-fornecedor-${MARK}` }), 201, 'fornecedor').id;
  ids.finCat = must(await ana.post('/categories', { name: `Receitas ${MARK}`, type: 'income' }), 201, 'categoria').id;
  ids.finSub = must(await ana.post('/categories', { name: `Sub ${MARK}`, type: 'income', parentId: ids.finCat }), 201, 'subcategoria').id;
  const client = must(
    await ana.post('/clients', {
      name: `Cliente ${MARK} Ltda`,
      tradeName: `Fantasia ${MARK}`,
      document: cnpj(41_000_013),
      taxRegime: 'simples_nacional',
      simplesAnnex: 'I',
      contractStartDate: '2025-01-10',
      email: 'financeiro@cliente-a.com.br',
      responsibleName: `Responsável ${MARK}`,
      responsiblePhone: '(19) 99685-9637',
      responsibleDocument: '529.982.247-25',
      notes: `observação-${MARK}`,
      accountantPassword: { action: 'set', value: `senha-${MARK}` },
      simplesAccessCode: { action: 'set', value: `codigo-${MARK}` },
      documents: [{ kind: 'digital_certificate', expiresAt: '2026-10-25', note: `A1 ${MARK}` }],
    }),
    201,
    'cliente',
  );
  ids.client = client.id;
  ids.doc = client.documents[0].id;
  ids.fee = must(await ana.post(`/clients/${ids.client}/fees`, { amount: 98_765, employeeFee: 1_234 }), 201, 'honorário').id;
  const tx = must(
    await ana.post('/transactions', { type: 'income', description: `Honorário ${MARK}`, amount: 98_765, date: '2026-10-10', accountId: ids.account, contactId: ids.client, categoryId: ids.finCat, paid: true, paidAt: '2026-10-10' }),
    201,
    'lançamento',
  );
  ids.tx = tx[0].id;
  ids.installment = must(
    await ana.post('/transactions', { type: 'expense', description: `Parcelado ${MARK}`, amount: 900, date: '2026-10-10', recurrenceKind: 'installment', installments: 3, creditCardId: ids.card }),
    201,
    'parcelado',
  )[0].id;
  ids.transfer = must(await ana.post('/transfers', { description: `Transf ${MARK}`, amount: 500, date: '2026-10-05', fromAccountId: ids.account, toAccountId: ids.account2 }), 201, 'transferência').id;

  // Tarefas
  ids.dept = must(await ana.post('/tasks/departments', { name: `Fiscal ${MARK}`, memberIds: [ana.userId] }), 201, 'departamento').id;
  ids.taskCat = must(await ana.post('/tasks/categories', { name: `Alteração ${MARK}` }), 201, 'categoria de tarefa').id;
  must(await ana.post(`/service-prices/${ids.taskCat}/periods`, { amount: 45_000, startDate: '2026-01-01' }), 200, 'preço');
  ids.pricePeriod = (await admin().execute(sql`select id from service_prices where category_id = ${ids.taskCat}`))[0]!.id as string;
  const task = must(
    await ana.post('/tasks', { title: `Tarefa ${MARK}`, description: `descrição ${MARK}`, clientId: ids.client, categoryId: ids.taskCat, departmentId: ids.dept, assigneeId: ana.userId, dueDate: '2026-10-30' }),
    201,
    'tarefa',
  );
  ids.task = task.id;
  ids.subtask = must(await ana.post(`/tasks/${ids.task}/subtasks`, { title: `Sub ${MARK}` }), 201, 'subtarefa').id;
  ids.comment = must(await ana.post(`/tasks/${ids.task}/comments`, { text: `Comentário ${MARK}` }), 201, 'comentário').id;
  ids.attachment = must(await ana.post(`/tasks/${ids.task}/attachments`, { fileName: `arquivo-${MARK}.pdf`, contentType: 'application/pdf', content: PDF_BASE64 }), 201, 'anexo').id;
  ids.delivery = must(await ana.post(`/tasks/${ids.task}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [ids.attachment] }), 201, 'entrega').delivery.id;
  ids.recurring = must(await ana.post('/tasks/recurring', { name: `DAS ${MARK}`, departmentId: ids.dept, assigneeId: ana.userId, dueDay: 20, clientIds: [ids.client] }), 201, 'recorrente').id;
  ids.flow = must(await ana.post('/tasks/flows', { title: `Processo ${MARK}`, clientId: ids.client, steps: [{ title: `Etapa ${MARK}`, relativeDays: 0 }] }), 201, 'processo').flow.id;
  ids.template = must(await ana.post('/tasks/flow-templates', { title: `Modelo ${MARK}`, steps: [{ title: `Etapa ${MARK}` }] }), 201, 'modelo').id;
  ids.note = must(await ana.post('/tasks/notes', { title: `Nota ${MARK}`, content: MARK }), 201, 'nota').id;
  ids.union = must(await ana.post('/unions', { name: `Sindicato ${MARK}`, document: cnpj(60_000_013), baseMonth: 3, clientIds: [ids.client] }), 201, 'sindicato').id;

  // Onboarding (parâmetros salvos) e link
  const { ONBOARDING_DEFAULT_PARAMS } = await import('@effinance/shared');
  must(await ana.put('/onboarding/template', { params: ONBOARDING_DEFAULT_PARAMS, texts: {}, hidden: [] }), 200, 'parâmetros do onboarding');
  ids.onboardingLink = must(await ana.post(`/clients/${ids.client}/onboarding/links`, { channel: 'email', contact: 'company' }), 201, 'link de onboarding').id;

  // Foto da Ana (lida só por quem divide o escritório)
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  must(await ana.put('/profile/photo', { photo: `data:image/png;base64,${PNG}` }), 200, 'foto');
  return ids;
}

async function seedB(beto: Client) {
  const ids: Record<string, string> = {};
  ids.account = must(await beto.post('/accounts', { name: 'Conta B', type: 'checking', initialBalance: 0 }), 201, 'conta B').id;
  ids.account2 = must(await beto.post('/accounts', { name: 'Conta B2', type: 'savings', initialBalance: 0 }), 201, 'conta B2').id;
  ids.card = must(await beto.post('/credit-cards', { name: 'Cartão B', bank: 'nubank', brand: 'visa', limit: 100000, closingDay: 3, dueDay: 10 }), 201, 'cartão B').id;
  ids.goal = must(await beto.post('/goals', { name: 'Meta B', targetAmount: 1000 }), 201, 'meta B').id;
  ids.client = must(
    await beto.post('/clients', { name: 'Cliente B Ltda', document: cnpj(42_000_013), taxRegime: 'presumed_profit', contractStartDate: '2025-01-10', email: 'b@cliente-b.com.br' }),
    201,
    'cliente B',
  ).id;
  ids.dept = must(await beto.post('/tasks/departments', { name: 'Geral B', memberIds: [beto.userId] }), 201, 'departamento B').id;
  ids.taskCat = must(await beto.post('/tasks/categories', { name: 'Categoria B' }), 201, 'categoria B').id;
  ids.task = must(await beto.post('/tasks', { title: 'Tarefa B', clientId: ids.client, departmentId: ids.dept, assigneeId: beto.userId }), 201, 'tarefa B').id;
  ids.template = must(await beto.post('/tasks/flow-templates', { title: 'Modelo B', steps: [{ title: 'e' }] }), 201, 'modelo B').id;
  must(await beto.post(`/service-prices/${ids.taskCat}/periods`, { amount: 1000 }), 200, 'preço B');
  return ids;
}

/** Tabelas com `workspace_id` (todas as de dados do escritório). */
async function tenantTables(): Promise<string[]> {
  const rows = await admin().execute(sql`
    select c.table_name from information_schema.columns c
    join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
    where c.table_schema = 'public' and c.column_name = 'workspace_id' and t.table_type = 'BASE TABLE'
    order by 1`);
  return rows.map((r) => r.table_name as string);
}

/** Impressão digital de tudo que o escritório guarda (linhas inteiras), por tabela. */
async function fingerprint(workspaceId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of await tenantTables()) {
    if (table === 'audit_logs' || table === 'email_log') continue;
    const [row] = await admin().execute(
      sql.raw(`select count(*)::text || ':' || coalesce(md5(string_agg(row_to_json(t)::text, '|' order by row_to_json(t)::text)), '') as fp from "${table}" t where workspace_id = '${workspaceId}'`),
    );
    out[table] = row!.fp as string;
  }
  return out;
}

/** Linhas do escritório `owner` que mencionam algum id de `foreign` (referência cruzada gravada). */
async function crossReferences(owner: string, foreignIds: string[]): Promise<string[]> {
  const hits: string[] = [];
  for (const table of await tenantTables()) {
    if (table === 'audit_logs' || table === 'email_log') continue;
    const rows = await admin().execute(sql.raw(`select row_to_json(t)::text as j from "${table}" t where workspace_id = '${owner}'`));
    for (const r of rows) {
      const j = r.j as string;
      const found = foreignIds.find((id) => j.includes(id));
      if (found) hits.push(`${table} → ${found}`);
    }
  }
  return hits;
}

beforeAll(async () => {
  app = await createTestApp();
  await resetDb(app);
  const ana = await registerUser(app, `Ana ${MARK}`);
  const pedro = await member(app, ana, 'partner', 'Pedro Sócio');
  const bruno = await member(app, ana, 'editor', 'Bruno Admin');
  const carla = await member(app, ana, 'viewer', 'Carla Colab');
  const beto = await registerUser(app, 'Beto Outro');
  w = { ana, pedro, bruno, carla, beto, wsA: await workspaceOf(ana), wsB: await workspaceOf(beto), a: await seedA(ana), b: await seedB(beto) };
}, 120_000);

afterAll(async () => {
  await app.close();
});

// ---------------------------------------------------------------------------------------------------
// 1. BOLA/IDOR: o dono de B usa ids de A no caminho e no corpo.
// ---------------------------------------------------------------------------------------------------

function bolaProbes(): Probe[] {
  const { a, b } = w;
  const client = { name: 'X Ltda', document: cnpj(43_000_013), taxRegime: 'presumed_profit', contractStartDate: '2025-01-10' };
  const card = { name: 'C', bank: 'nubank', brand: 'visa', limit: 1000, closingDay: 3, dueDay: 10 };
  return [
    // financeiro
    ['GET', `/accounts/${a.account}`],
    ['PUT', `/accounts/${a.account}`, { name: 'Invadida', type: 'checking', initialBalance: 0 }],
    ['DELETE', `/accounts/${a.account}`],
    ['PUT', `/credit-cards/${a.card}`, card],
    ['DELETE', `/credit-cards/${a.card}`],
    ['GET', `/credit-cards/${a.card}/invoices`],
    ['GET', `/credit-cards/${a.card}/invoices/2026-11`],
    ['POST', `/credit-cards/${a.card}/invoices/2026-11/pay`, { accountId: b.account, date: '2026-10-20' }],
    ['POST', `/credit-cards/${b.card}/invoices/2026-11/pay`, { accountId: a.account, date: '2026-10-20' }],
    ['PUT', `/goals/${a.goal}`, { name: 'Invadida', targetAmount: 1 }],
    ['DELETE', `/goals/${a.goal}`],
    ['GET', `/goals/${a.goal}/contributions`],
    ['POST', `/goals/${a.goal}/contributions`, { amount: 1, date: '2026-10-01' }],
    ['DELETE', `/goals/${a.goal}/contributions/${a.contribution}`],
    ['DELETE', `/goals/${b.goal}/contributions/${a.contribution}`],
    ['GET', `/contacts/${a.supplier}`],
    ['PUT', `/contacts/${a.supplier}`, { name: 'Invadido' }],
    ['DELETE', `/contacts/${a.supplier}`],
    ['PUT', `/categories/${a.finCat}`, { name: 'Invadida' }],
    ['DELETE', `/categories/${a.finCat}`],
    ['GET', `/clients/${a.client}`],
    ['PUT', `/clients/${a.client}`, client],
    ['DELETE', `/clients/${a.client}`],
    ['POST', `/clients/${a.client}/inactivate`, { date: '2026-10-20', reason: 'company_closure' }],
    ['POST', `/clients/${a.client}/reactivate`],
    ['GET', `/clients/${a.client}/fees`],
    ['POST', `/clients/${a.client}/fees`, { amount: 1 }],
    ['PUT', `/clients/${a.client}/fees/${a.fee}`, { amount: 1 }],
    ['PUT', `/clients/${b.client}/fees/${a.fee}`, { amount: 1 }],
    ['DELETE', `/clients/${a.client}/fees/${a.fee}`],
    ['DELETE', `/clients/${b.client}/fees/${a.fee}`],
    ['GET', `/clients/${a.client}/contract`],
    ['GET', `/transactions/${a.tx}`],
    ['PUT', `/transactions/${a.tx}`, { type: 'income', description: 'Invadido', amount: 1, date: '2026-10-10' }],
    ['PATCH', `/transactions/${a.tx}/paid`, { paid: false }],
    ['POST', `/transactions/${a.installment}/anticipate`, { count: 1 }],
    ['DELETE', `/transactions/${a.tx}`],
    ['DELETE', `/transactions/${a.installment}?scope=all`],
    ['PATCH', '/transactions/reconcile', { ids: [a.tx], reconciled: true }],
    ['POST', `/fee-charges/${a.tx}/employees`, { employees: 3 }],
    ['PUT', `/transfers/${a.transfer}`, { description: 'x', amount: 1, date: '2026-10-05', fromAccountId: b.account, toAccountId: b.account2 }],
    ['DELETE', `/transfers/${a.transfer}`],
    ['GET', `/reports/clients/${a.client}/rework`],
    ['GET', `/fee-adjustments/${a.client}/letters`],
    // Tabela de serviços (vigências)
    ['POST', `/service-prices/${a.taskCat}/periods`, { amount: 1 }],
    ['PATCH', `/service-prices/${a.taskCat}/periods/${a.pricePeriod}`, { amount: 1 }],
    ['PATCH', `/service-prices/${b.taskCat}/periods/${a.pricePeriod}`, { amount: 1 }],
    ['DELETE', `/service-prices/${a.taskCat}/periods/${a.pricePeriod}`],
    ['DELETE', `/service-prices/${b.taskCat}/periods/${a.pricePeriod}`],
    // cadastro do cliente, acessos, documentos, contrato
    ['POST', `/clients/${a.client}/credentials/reveal`, { field: 'accountantPassword' }],
    ['GET', `/clients/${a.client}/credentials/views`],
    ['PATCH', `/clients/${a.client}/registration`, { phone: '(11) 98765-4321' }],
    ['PUT', `/clients/${a.client}/documents`, { documents: [] }],
    ['POST', `/clients/${a.client}/documents`, { kind: 'cnd_federal', expiresAt: '2027-01-01' }],
    ['PUT', `/clients/${a.client}/documents/${a.doc}`, { kind: 'cnd_federal', expiresAt: '2027-01-01' }],
    ['PUT', `/clients/${b.client}/documents/${a.doc}`, { kind: 'cnd_federal', expiresAt: '2027-01-01' }],
    ['DELETE', `/clients/${a.client}/documents/${a.doc}`],
    ['DELETE', `/clients/${b.client}/documents/${a.doc}`],
    ['PUT', `/clients/${b.client}/documents`, { documents: [{ id: a.doc, kind: 'digital_certificate', expiresAt: '2027-01-01' }] }],
    ['POST', `/clients/${a.client}/contract/issues`],
    // onboarding
    ['GET', `/clients/${a.client}/onboarding`],
    ['GET', `/clients/${a.client}/onboarding/document`],
    ['GET', `/clients/${a.client}/onboarding/overrides`],
    ['PUT', `/clients/${a.client}/onboarding/overrides`, { texts: {}, hidden: [] }],
    ['POST', `/clients/${a.client}/onboarding/links`, { channel: 'email', contact: 'company' }],
    ['DELETE', `/clients/${a.client}/onboarding/links/${a.onboardingLink}`],
    ['DELETE', `/clients/${b.client}/onboarding/links/${a.onboardingLink}`],
    // tarefas
    ['GET', `/tasks/${a.task}`],
    ['PATCH', `/tasks/${a.task}`, { title: 'Invadida' }],
    ['PATCH', `/tasks/${a.task}/status`, { status: 'done' }],
    ['DELETE', `/tasks/${a.task}`],
    ['GET', `/tasks/${a.task}/history`],
    ['POST', `/tasks/${a.task}/subtasks`, { title: 'x' }],
    ['PATCH', `/tasks/${a.task}/subtasks/${a.subtask}`, { done: true }],
    ['PATCH', `/tasks/${b.task}/subtasks/${a.subtask}`, { done: true }],
    ['DELETE', `/tasks/${a.task}/subtasks/${a.subtask}`],
    ['DELETE', `/tasks/${b.task}/subtasks/${a.subtask}`],
    ['POST', `/tasks/${a.task}/comments`, { text: 'x' }],
    ['DELETE', `/tasks/${a.task}/comments/${a.comment}`],
    ['DELETE', `/tasks/${b.task}/comments/${a.comment}`],
    ['GET', `/tasks/${a.task}/attachments`],
    ['POST', `/tasks/${a.task}/attachments`, { fileName: 'x.pdf', contentType: 'application/pdf', content: PDF_BASE64 }],
    ['GET', `/tasks/${a.task}/attachments/${a.attachment}/download`],
    ['GET', `/tasks/${b.task}/attachments/${a.attachment}/download`],
    ['DELETE', `/tasks/${a.task}/attachments/${a.attachment}`],
    ['DELETE', `/tasks/${b.task}/attachments/${a.attachment}`],
    ['GET', `/tasks/${a.task}/deliveries`],
    ['POST', `/tasks/${a.task}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [a.attachment] }],
    ['POST', `/tasks/${b.task}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [a.attachment] }],
    ['DELETE', `/tasks/${a.task}/deliveries/${a.delivery}`],
    ['DELETE', `/tasks/${b.task}/deliveries/${a.delivery}`],
    ['PUT', `/tasks/departments/${a.dept}`, { name: 'Invadido' }],
    ['DELETE', `/tasks/departments/${a.dept}`],
    ['PUT', `/tasks/categories/${a.taskCat}`, { name: 'Invadida' }],
    ['DELETE', `/tasks/categories/${a.taskCat}`],
    ['PUT', `/tasks/members/${w.carla.userId}/department`, { departmentId: b.dept }],
    ['PUT', `/tasks/members/${w.beto.userId}/department`, { departmentId: a.dept }],
    ['GET', `/tasks/recurring/${a.recurring}`],
    ['PUT', `/tasks/recurring/${a.recurring}`, { name: 'Invadida', departmentId: b.dept, assigneeId: w.beto.userId, dueDay: 10, regimes: ['simples_nacional'] }],
    ['DELETE', `/tasks/recurring/${a.recurring}`],
    ['GET', `/tasks/recurring/${a.recurring}/occurrences/2026-10`],
    ['POST', '/tasks/regime-groups/simples_nacional/include', { recurringTaskId: a.recurring }],
    ['GET', `/tasks/flows/${a.flow}`],
    ['DELETE', `/tasks/flows/${a.flow}`],
    ['GET', `/tasks/flow-templates/${a.template}`],
    ['PUT', `/tasks/flow-templates/${a.template}`, { title: 'Invadido', steps: [{ title: 'x' }] }],
    ['DELETE', `/tasks/flow-templates/${a.template}`],
    ['POST', `/tasks/flow-templates/${a.template}/apply`, { clientId: b.client }],
    ['PUT', `/tasks/notes/${a.note}`, { title: 'Invadida', content: 'x' }],
    ['DELETE', `/tasks/notes/${a.note}`],
    // sindicatos
    ['GET', `/unions/${a.union}`],
    ['PUT', `/unions/${a.union}`, { name: 'Invadido', document: cnpj(60_000_099), baseMonth: 3, clientIds: [] }],
    ['PUT', `/unions/${a.union}/conventions`, { cycles: [] }],
    ['PATCH', `/unions/${a.union}/conventions/2026`, { published: true }],
    ['DELETE', `/unions/${a.union}`],
    // membros, convites, e-mails, foto
    ['PATCH', `/workspaces/current/members/${w.carla.userId}`, { role: 'editor' }],
    ['GET', `/workspaces/current/members/${w.carla.userId}/permissions`],
    ['PUT', `/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: { finance: true } }],
    ['PUT', `/workspaces/current/members/${w.carla.userId}/daily-digest`, { dailyDigest: false }],
    ['DELETE', `/workspaces/current/members/${w.carla.userId}/photo`],
    ['DELETE', `/workspaces/current/members/${w.carla.userId}`],
    ['GET', `/profile/photos/${w.ana.userId}`],
  ];
}

/** Troca os ids de A por ids aleatórios (mesma forma): a resposta precisa ser a mesma (sem oráculo). */
function randomized(p: Probe): Probe {
  const map = new Map<string, string>();
  const ids = [...Object.values(w.a), w.carla.userId, w.ana.userId];
  const swap = (s: string) => ids.reduce((acc, id) => acc.split(id).join(map.get(id) ?? (map.set(id, randomUUID()), map.get(id)!)), s);
  return [p[0], swap(p[1]), p[2] === undefined ? undefined : JSON.parse(swap(JSON.stringify(p[2])))];
}

describe('1. BOLA/IDOR entre escritórios (dono de B com ids de A)', () => {
  let before: Record<string, string>;
  const results: { probe: Probe; status: number; body: any; rStatus: number; rBody: any }[] = [];

  beforeAll(async () => {
    before = await fingerprint(w.wsA);
    for (const probe of bolaProbes()) {
      const res = await call(w.beto, probe);
      const r = await call(w.beto, randomized(probe));
      results.push({ probe, status: res.status, body: res.body, rStatus: r.status, rBody: r.body });
    }
  }, 120_000);

  it('OK: nenhuma rota com id de A responde 2xx com dado de A (status 4xx ou o mesmo de um id inexistente)', () => {
    const bad = results.filter((r) => (ok2xx(r.status) && !ok2xx(r.rStatus)) || JSON.stringify(r.body ?? '').includes(MARK));
    expect(bad.map((r) => `${r.probe[0]} ${r.probe[1]} → ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`)).toEqual([]);
  });

  it('OK: sem oráculo de existência — id de A e id inexistente dão o mesmo status e o mesmo erro', () => {
    const diff = results.filter((r) => r.status !== r.rStatus || r.body?.error !== r.rBody?.error || r.body?.message !== r.rBody?.message);
    expect(diff.map((r) => `${r.probe[0]} ${r.probe[1]}: A=${r.status} ${r.body?.message} | aleatório=${r.rStatus} ${r.rBody?.message}`)).toEqual([]);
  });

  it('OK: nada do escritório A mudou (todas as tabelas com workspace_id, linha a linha)', async () => {
    const after = await fingerprint(w.wsA);
    const changed = Object.keys(before).filter((t) => before[t] !== after[t]);
    expect(changed).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------
// 2. Referências cruzadas no corpo, em filtros e em listas.
// ---------------------------------------------------------------------------------------------------

describe('2. Referências cruzadas (ids de A no corpo de B) e filtros', () => {
  it('OK: B não grava nenhuma linha que aponte para um id de A (contactId, categoryId, accountId, taskId, clientId…)', async () => {
    const { a, b } = w;
    const base = { type: 'income', description: 'x', amount: 100, date: '2026-10-10' };
    const probes: Probe[] = [
      ['POST', '/transactions', { ...base, categoryId: a.finCat }],
      ['POST', '/transactions', { ...base, subcategoryId: a.finSub }],
      ['POST', '/transactions', { ...base, contactId: a.client }],
      ['POST', '/transactions', { ...base, contactId: a.supplier }],
      ['POST', '/transactions', { ...base, accountId: a.account }],
      ['POST', '/transactions', { ...base, type: 'expense', creditCardId: a.card }],
      ['POST', '/transactions', { ...base, splits: [{ categoryId: a.finCat, amount: 50 }, { categoryId: a.finCat, amount: 50 }] }],
      ['POST', '/transfers', { description: 'x', amount: 1, date: '2026-10-05', fromAccountId: b.account, toAccountId: a.account }],
      ['POST', '/categories', { name: 'Filha', type: 'income', parentId: a.finCat }],
      ['POST', '/credit-cards', { name: 'C2', bank: 'nubank', brand: 'visa', limit: 1000, closingDay: 3, dueDay: 10, defaultAccountId: a.account }],
      ['POST', '/goals', { name: 'M2', targetAmount: 1000, accountId: a.account }],
      ['POST', '/tasks', { title: 'x', clientId: a.client, departmentId: b.dept, assigneeId: w.beto.userId }],
      ['POST', '/tasks', { title: 'x', categoryId: a.taskCat, departmentId: b.dept, assigneeId: w.beto.userId }],
      ['POST', '/tasks', { title: 'x', departmentId: a.dept, assigneeId: w.beto.userId }],
      ['POST', '/tasks', { title: 'x', departmentId: b.dept, assigneeId: w.ana.userId }],
      ['PATCH', `/tasks/${b.task}`, { clientId: a.client }],
      ['PATCH', `/tasks/${b.task}`, { categoryId: a.taskCat }],
      ['PATCH', `/tasks/${b.task}`, { assigneeId: w.carla.userId }],
      ['POST', '/tasks/departments', { name: 'Dep X', memberIds: [w.carla.userId] }],
      ['POST', '/tasks/recurring', { name: 'R', departmentId: b.dept, assigneeId: w.beto.userId, dueDay: 10, clientIds: [a.client] }],
      ['POST', '/tasks/recurring', { name: 'R2', departmentId: a.dept, assigneeId: w.beto.userId, dueDay: 10 }],
      ['POST', '/tasks/flows', { title: 'P', clientId: a.client, steps: [{ title: 'e', relativeDays: 0 }] }],
      ['POST', '/tasks/flows', { title: 'P2', steps: [{ title: 'e', relativeDays: 0, departmentId: a.dept, assigneeId: w.ana.userId, categoryId: a.taskCat }] }],
      ['POST', `/tasks/flow-templates/${b.template}/apply`, { clientId: a.client }],
      ['POST', '/tasks/flow-templates', { title: 'T', steps: [{ title: 'e', departmentId: a.dept, categoryId: a.taskCat, assigneeId: w.ana.userId }] }],
      ['POST', '/unions', { name: 'S', document: cnpj(60_000_077), baseMonth: 3, clientIds: [a.client] }],
      ['POST', '/fee-adjustments', { month: '2026-10', igpmBps: 500, ipcaBps: 400, inpcBps: 400, cctBps: 0, clientIds: [a.client] }],
      ['PATCH', '/transactions/reconcile', { ids: [a.tx], reconciled: true }],
      ['POST', '/imports/preview', { fileName: 'x.csv', content: 'data,descricao,valor\n01/10/2026,x,10', target: { kind: 'account', accountId: a.account } }],
      ['POST', '/imports/preview', { fileName: 'x.csv', content: 'data,descricao,valor\n01/10/2026,x,10', target: { kind: 'credit_card', creditCardId: a.card } }],
      ['PUT', `/clients/${b.client}`, { name: 'Cliente B Ltda', document: cnpj(42_000_013), taxRegime: 'presumed_profit', contractStartDate: '2025-01-10', documents: [{ id: a.doc, kind: 'digital_certificate', expiresAt: '2027-01-01' }] }],
      ['POST', `/workspaces/current/email-log/${randomUUID()}/resend`],
    ];
    const answers: string[] = [];
    for (const p of probes) {
      const res = await call(w.beto, p);
      if (ok2xx(res.status) && JSON.stringify(res.body ?? '').includes(MARK)) answers.push(`${p[0]} ${p[1]} devolveu dado de A`);
    }
    const ids = Object.values(w.a).concat([w.ana.userId, w.carla.userId, w.pedro.userId, w.bruno.userId]);
    expect([...answers, ...(await crossReferences(w.wsB, ids))]).toEqual([]);
  }, 60_000);

  it('OK: filtros, listas, busca, painéis, relatórios e exportações de B não trazem nada de A', async () => {
    const { a } = w;
    const urls = [
      `/transactions?contactId=${a.client}`,
      `/transactions?accountId=${a.account}`,
      `/transactions?categoryId=${a.finCat}`,
      `/transactions?creditCardId=${a.card}`,
      `/statement?accountId=${a.account}`,
      '/transactions',
      '/accounts',
      '/credit-cards',
      '/goals',
      '/contacts',
      '/categories',
      '/clients?status=all',
      `/clients?search=${MARK}`,
      `/clients?search=${cnpj(41_000_013)}`,
      `/search?q=${MARK}`,
      `/search?q=${cnpj(41_000_013)}`,
      `/search?q=Respons%C3%A1vel%20${MARK}`,
      '/dashboard',
      '/reports/overview',
      '/reports/delinquency',
      '/reports/receipts',
      '/reports/evolution',
      '/service-prices',
      '/fee-adjustments',
      '/fee-adjustments/preview?month=2026-10&igpmBps=500&ipcaBps=0&inpcBps=0&cctBps=0',
      '/imports',
      `/tasks?clientId=${a.client}`,
      `/tasks?assigneeId=${w.ana.userId}`,
      `/tasks?departmentId=${a.dept}`,
      `/tasks?categoryId=${a.taskCat}`,
      '/tasks',
      '/tasks/home',
      '/tasks/dashboard',
      '/tasks/activity',
      '/tasks/registry-report',
      '/tasks/calendar?from=2026-10-01&to=2026-10-31',
      '/tasks/reports?from=2026-10-01&to=2026-10-31',
      `/tasks/reports/export.csv?from=2026-10-01&to=2026-10-31`,
      '/tasks/audit?competence=2026-10',
      '/tasks/recurring',
      '/tasks/flows',
      '/tasks/flow-templates',
      '/tasks/notes',
      '/tasks/members',
      '/tasks/clients',
      '/tasks/options',
      '/tasks/departments',
      '/tasks/categories',
      '/tasks/regime-groups',
      '/unions',
      '/deadlines',
      '/deadlines/summary',
      '/deadlines/clients',
      '/office',
      '/office/branding',
      '/onboarding/template',
      '/deliveries/templates',
      '/drive',
      '/open-finance/connections',
      '/workspaces/current/members',
      '/workspaces/current/invites',
      '/workspaces/current/email-log',
      '/workspaces/current/audit',
      '/workspaces/current/audit/retention',
    ];
    const leaks: string[] = [];
    const aIds = Object.values(a);
    for (const url of urls) {
      const res = await w.beto.get(url);
      const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '');
      if (text.includes(MARK) || aIds.some((id) => text.includes(id)) || text.includes(w.ana.email)) leaks.push(`${url} (${res.status})`);
    }
    expect(leaks).toEqual([]);
  }, 60_000);

  it('OK: importação do cadastro por CSV — B com o CNPJ de um cliente de A não acha nem altera o cliente de A', async () => {
    const before = await fingerprint(w.wsA);
    const csv = `CNPJ;Telefone;Inscrição municipal\n${cnpj(41_000_013)};(11) 91234-5678;999999\n`;
    const preview = await w.beto.post('/clients/import/preview', { content: csv });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.rows[0].client).toBeNull();
    expect(preview.body.summary.notFound + preview.body.summary.withErrors).toBe(1);
    const done = await w.beto.post('/clients/import', { content: csv });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.updated).toBe(0);
    expect(await fingerprint(w.wsA)).toEqual(before);
  });

  it('OK: painel de e-mails — B não vê, não conta e não reenvia e-mails de A (mesma resposta de id inexistente)', async () => {
    const [row] = await admin().execute(sql`select id from email_log where workspace_id = ${w.wsA} order by created_at limit 1`);
    expect(row, 'A precisa ter e-mails (convites)').toBeTruthy();
    await admin().execute(sql`update email_log set status = 'failed' where id = ${row!.id as string}`);
    const list = await w.beto.get('/workspaces/current/email-log');
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(row!.id);
    const mine = await w.beto.post(`/workspaces/current/email-log/${row!.id}/resend`);
    const none = await w.beto.post(`/workspaces/current/email-log/${randomUUID()}/resend`);
    expect([mine.status, mine.body.message]).toEqual([none.status, none.body.message]);
    expect(ok2xx(mine.status)).toBe(false);
    const [still] = await admin().execute(sql`select status from email_log where id = ${row!.id as string}`);
    expect(still!.status).toBe('failed');
  });

  it('OK: cabeçalho X-Workspace-Id com o escritório de A não abre os dados de A para B', async () => {
    // Leitura: o cabeçalho é ignorado e vale o escritório do token (B) — nada de A.
    const raw = await app.inject({ method: 'GET', url: '/api/clients', headers: { authorization: `Bearer ${w.beto.token}`, 'x-workspace-id': w.wsA } });
    expect(raw.body).not.toContain(MARK);
    for (const id of Object.values(w.a)) expect(raw.body).not.toContain(id);
    // Escrita: divergência do token = 409 (nada gravado em A).
    const before = await fingerprint(w.wsA);
    const put = await app.inject({ method: 'PUT', url: `/api/accounts/${w.a.account}`, headers: { authorization: `Bearer ${w.beto.token}`, 'x-workspace-id': w.wsA }, payload: { name: 'x', type: 'checking', initialBalance: 0 } });
    expect(put.statusCode).toBe(409);
    expect(await fingerprint(w.wsA)).toEqual(before);
  });

  it('OK: exportação LGPD de B (dono, com reautenticação) não traz nada de A', async () => {
    expect(ok2xx((await w.beto.post('/auth/reauthenticate', { password: TEST_PASSWORD })).status)).toBe(true);
    const res = await w.beto.get('/workspaces/current/export');
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(MARK);
    for (const id of Object.values(w.a)) expect(text).not.toContain(id);
  });

  it('OK: convite de A não é revogado nem lido por B', async () => {
    const invite = must(await w.ana.post('/workspaces/current/invites', { email: `conv-${randomUUID()}@teste.com`, role: 'viewer' }), 201, 'convite');
    const r = await w.beto.del(`/workspaces/current/invites/${invite.id}`);
    const n = await w.beto.del(`/workspaces/current/invites/${randomUUID()}`);
    expect([r.status, r.body?.message]).toEqual([n.status, n.body?.message]);
    expect((await w.ana.get('/workspaces/current/invites')).body.map((i: { id: string }) => i.id)).toContain(invite.id);
  });
});

// ---------------------------------------------------------------------------------------------------
// 3. BFLA: cada papel e cada ajuste só faz o que a chave permite.
// ---------------------------------------------------------------------------------------------------

async function statusOf(c: Client, probes: Probe[]) {
  const out: string[] = [];
  for (const p of probes) out.push(`${p[0]} ${p[1]} → ${(await call(c, p)).status}`);
  return out;
}

function financeProbes(): Probe[] {
  const { a } = w;
  return [
    ['GET', '/accounts'],
    ['GET', `/accounts/${a.account}`],
    ['GET', '/credit-cards'],
    ['GET', '/goals'],
    ['GET', '/contacts'],
    ['GET', `/contacts/${a.supplier}`],
    ['GET', '/categories'],
    ['GET', '/transactions'],
    ['GET', `/transactions/${a.tx}`],
    ['GET', '/transfers'],
    ['GET', '/statement'],
    ['GET', '/dashboard'],
    ['GET', '/reports/overview'],
    ['GET', '/reports/delinquency'],
    ['GET', `/reports/clients/${a.client}/rework`],
    ['GET', '/service-prices'],
    ['POST', `/service-prices/${a.taskCat}/periods`, { amount: 1 }],
    ['PATCH', `/service-prices/${a.taskCat}/periods/${a.pricePeriod}`, { amount: 1 }],
    ['DELETE', `/service-prices/${a.taskCat}/periods/${a.pricePeriod}`],
    ['POST', '/service-prices/adjust', { bps: 500, startDate: '2027-01-01', apply: true }],
    ['GET', '/fee-adjustments'],
    ['GET', '/fee-adjustments/preview?month=2026-10&igpmBps=500&ipcaBps=0&inpcBps=0&cctBps=0'],
    ['POST', '/fee-adjustments', { month: '2026-10', igpmBps: 500, ipcaBps: 0, inpcBps: 0, cctBps: 0, clientIds: [a.client] }],
    ['GET', '/imports'],
    ['POST', '/imports/preview', { fileName: 'x.csv', content: 'a', target: { kind: 'account', accountId: a.account } }],
    ['GET', '/open-finance/connections'],
    ['POST', '/fee-charges/generate', { competence: '2026-09', dryRun: true }],
    ['POST', `/fee-charges/${a.tx}/employees`, { employees: 1, dryRun: true }],
    ['GET', `/clients/${a.client}/fees`],
    ['POST', `/clients/${a.client}/fees`, { amount: 1 }],
    ['GET', `/clients/${a.client}/contract`],
    ['POST', `/clients/${a.client}/contract/issues`],
    ['POST', '/clients', { name: 'Y', document: cnpj(44_000_013), taxRegime: 'presumed_profit', contractStartDate: '2025-01-10' }],
    ['PUT', `/clients/${a.client}`, { name: 'Y', document: cnpj(41_000_013), taxRegime: 'presumed_profit', contractStartDate: '2025-01-10' }],
    ['POST', `/clients/${a.client}/inactivate`, { date: '2026-10-20', reason: 'company_closure' }],
    ['DELETE', `/clients/${a.client}`],
    ['POST', '/transactions', { type: 'income', description: 'x', amount: 1, date: '2026-10-10' }],
    ['PATCH', '/transactions/reconcile', { ids: [a.tx], reconciled: true }],
  ];
}

const officeProbes = (): Probe[] => [
  ['GET', '/office'],
  ['PUT', '/office', { name: 'x' }],
  ['DELETE', '/office/logo'],
  ['GET', '/office/contract-template'],
  ['POST', '/office/contract-template/reset'],
  ['PUT', '/onboarding/template', { params: {}, texts: {}, hidden: [] }],
  ['GET', `/clients/${w.a.client}/onboarding/overrides`],
  ['PUT', `/clients/${w.a.client}/onboarding/overrides`, { texts: {}, hidden: [] }],
  ['PUT', '/deliveries/templates', { emailSubject: 'x', emailBody: '{link}', whatsappText: '{link}', signature: 'x' }],
];

const memberProbes = (): Probe[] => [
  ['GET', '/workspaces/current/invites'],
  ['POST', '/workspaces/current/invites', { email: `x-${randomUUID()}@teste.com`, role: 'viewer' }],
  ['PATCH', `/workspaces/current/members/${w.carla.userId}`, { role: 'editor' }],
  ['GET', `/workspaces/current/members/${w.carla.userId}/permissions`],
  ['PUT', `/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: { finance: true } }],
  ['PUT', `/workspaces/current/members/${w.carla.userId}/daily-digest`, { dailyDigest: false }],
  ['DELETE', `/workspaces/current/members/${w.carla.userId}/photo`],
  ['GET', '/workspaces/current/email-log'],
  ['POST', `/workspaces/current/email-log/${randomUUID()}/resend`],
  ['GET', '/workspaces/current/audit'],
  ['GET', '/workspaces/current/audit/retention'],
  ['GET', '/workspaces/current/audit/export?from=2026-01-01&to=2026-12-31'],
  ['GET', '/workspaces/current/export'],
  ['PUT', '/workspaces/current', { name: 'x' }],
  ['GET', '/drive'],
  ['POST', '/drive/google/connect'],
  ['POST', '/drive/sync'],
  ['DELETE', '/drive'],
  ['PUT', `/tasks/members/${w.carla.userId}/department`, { departmentId: null }],
];

const registryProbes = (): Probe[] => [
  ['POST', '/tasks/departments', { name: `Dep ${randomUUID().slice(0, 6)}` }],
  ['PUT', `/tasks/departments/${w.a.dept}`, { name: `Fiscal ${MARK}`, memberIds: [w.ana.userId] }],
  ['POST', '/tasks/categories', { name: `Cat ${randomUUID().slice(0, 6)}` }],
  ['POST', '/tasks/recurring', { name: 'R', departmentId: w.a.dept, assigneeId: w.ana.userId, dueDay: 10 }],
  ['POST', '/tasks/recurring/generate', { competence: '2026-11' }],
  ['POST', '/tasks/flow-templates', { title: 'T', steps: [{ title: 'e' }] }],
  ['POST', '/unions', { name: 'S', document: cnpj(60_000_055), baseMonth: 3, clientIds: [] }],
  ['PATCH', `/unions/${w.a.union}/conventions/2026`, { published: true }],
];

const deleteRegistryProbes = (): Probe[] => [
  ['DELETE', `/tasks/departments/${randomUUID()}`],
  ['DELETE', `/tasks/categories/${randomUUID()}`],
  ['DELETE', `/tasks/recurring/${randomUUID()}`],
  ['DELETE', `/tasks/flow-templates/${randomUUID()}`],
  ['DELETE', `/unions/${randomUUID()}`],
];

const deleteTaskProbes = (): Probe[] => [
  ['DELETE', `/tasks/${randomUUID()}`],
  ['DELETE', `/tasks/flows/${randomUUID()}`],
  ['DELETE', `/tasks/${w.a.task}/comments/${w.a.comment}`],
];

const clientsProbes = (): Probe[] => [
  ['PATCH', `/clients/${w.a.client}/registration`, { municipalRegistration: '12345' }],
  ['PUT', `/clients/${w.a.client}/documents`, { documents: [] }],
  ['POST', `/clients/${w.a.client}/documents`, { kind: 'cnd_federal', expiresAt: '2027-01-01' }],
  ['DELETE', `/clients/${w.a.client}/documents/${w.a.doc}`],
  ['POST', '/clients/import/preview', { content: `CNPJ;Telefone\n${cnpj(41_000_013)};(11) 91234-5678\n` }],
  ['POST', '/clients/import', { content: `CNPJ;Telefone\n${cnpj(41_000_013)};(11) 91234-5678\n` }],
  ['POST', `/clients/${w.a.client}/onboarding/links`, { channel: 'email', contact: 'company' }],
  ['DELETE', `/clients/${w.a.client}/onboarding/links/${w.a.onboardingLink}`],
];

const all403 = (lines: string[]) => lines.filter((l) => !l.endsWith('→ 403'));

describe('3. BFLA: papéis e ajustes de permissão', () => {
  it('OK: Colaborador (viewer) recebe 403 em todo o financeiro (leituras incluídas), escritório, membros, cadastros e acessos', async () => {
    const before = await fingerprint(w.wsA);
    const probes = [
      ...financeProbes(),
      ...officeProbes(),
      ...memberProbes(),
      ...registryProbes(),
      ...deleteRegistryProbes(),
      ...deleteTaskProbes(),
      ['POST', `/clients/${w.a.client}/credentials/reveal`, { field: 'accountantPassword' }] as Probe,
      ['GET', `/clients/${w.a.client}/credentials/views`] as Probe,
    ];
    expect(all403(await statusOf(w.carla, probes))).toEqual([]);
    expect(await fingerprint(w.wsA)).toEqual(before);
  }, 60_000);

  it('OK: Sócio e Administrador não têm as chaves do dono (escritório, membros, excluir tarefas, Drive, exportação, auditoria)', async () => {
    for (const c of [w.pedro, w.bruno]) {
      const lines = await statusOf(c, [...officeProbes(), ...memberProbes(), ...deleteTaskProbes()]);
      expect(all403(lines), c === w.pedro ? 'sócio' : 'administrador').toEqual([]);
    }
  }, 60_000);

  it('OK: ninguém concede chave do dono (office/members/deleteTasks) por ajuste, convite ou papel', async () => {
    const put = await w.ana.put(`/workspaces/current/members/${w.bruno.userId}/permissions`, { overrides: { office: true, members: true, deleteTasks: true } });
    expect(put.status).toBe(200);
    expect(put.body.effective).toMatchObject({ office: false, members: false, deleteTasks: false });
    expect((await w.bruno.get('/office')).status).toBe(403);
    expect((await w.bruno.get('/workspaces/current/email-log')).status).toBe(403);
    expect((await w.ana.put(`/workspaces/current/members/${w.bruno.userId}/permissions`, { role: 'owner', overrides: {} })).status).toBe(400);
    expect((await w.ana.patch(`/workspaces/current/members/${w.bruno.userId}`, { role: 'owner' })).status).toBe(400);
    expect((await w.ana.post('/workspaces/current/invites', { email: `o-${randomUUID()}@teste.com`, role: 'owner' })).status).toBe(400);
    const inv = await w.ana.post('/workspaces/current/invites', { email: `o-${randomUUID()}@teste.com`, role: 'editor', overrides: { office: true, members: true } });
    expect(inv.status).toBe(201);
    const [row] = await admin().execute(sql`select permission_overrides as permissions from workspace_invites where id = ${inv.body.id}`);
    expect(JSON.stringify(row?.permissions ?? {})).not.toMatch(/office|members/);
    // O dono não se ajusta nem é ajustado.
    expect(ok2xx((await w.ana.put(`/workspaces/current/members/${w.ana.userId}/permissions`, { overrides: { finance: false } })).status)).toBe(false);
    await w.ana.put(`/workspaces/current/members/${w.bruno.userId}/permissions`, { overrides: {} });
  });

  it('OK: Administrador com finance desligado — financeiro 403 e cliente sem honorários, observações e CPF', async () => {
    const off = await w.ana.put(`/workspaces/current/members/${w.bruno.userId}/permissions`, { overrides: { finance: false } });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    try {
      expect(all403(await statusOf(w.bruno, financeProbes()))).toEqual([]);
      const c = (await w.bruno.get(`/clients/${w.a.client}`)).body;
      expect(c).toMatchObject({ currentFee: null, latestFee: null, feeDueDay: null, notes: null, responsibleDocument: null });
      const list = JSON.stringify((await w.bruno.get('/clients')).body);
      expect(list).not.toContain('98765');
      expect(list).not.toContain(`observação-${MARK}`);
      expect((await w.bruno.get('/tasks/dashboard')).body.fees).toBeNull();
      const search = (await w.bruno.get(`/search?q=${MARK}`)).body;
      expect(search.transactions).toEqual([]);
      expect(search.accounts).toEqual([]);
      expect(search.categories).toEqual([]);
      expect(search.contacts.every((x: { kind: string; notes: string | null }) => x.kind === 'client' && x.notes === null)).toBe(true);
    } finally {
      await w.ana.put(`/workspaces/current/members/${w.bruno.userId}/permissions`, { overrides: {} });
    }
  }, 60_000);

  it('OK: Colaborador com finance ligado entra no financeiro; com clients desligado perde cadastro, importação, documentos e links', async () => {
    expect((await w.ana.put(`/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: { finance: true, clients: false } })).status).toBe(200);
    try {
      expect((await w.carla.get('/accounts')).status).toBe(200);
      expect((await w.carla.get(`/clients/${w.a.client}`)).body.latestFee).not.toBeNull();
      expect(all403(await statusOf(w.carla, clientsProbes()))).toEqual([]);
    } finally {
      await w.ana.put(`/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: {} });
    }
  });

  it('OK: acessos cifrados — clientCredentials ligado ao Colaborador revela; desligado no Sócio dá 403; a ficha nunca traz o valor', async () => {
    expect((await w.ana.put(`/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: { clientCredentials: true } })).status).toBe(200);
    expect((await w.ana.put(`/workspaces/current/members/${w.pedro.userId}/permissions`, { overrides: { clientCredentials: false } })).status).toBe(200);
    try {
      const shown = await w.carla.post(`/clients/${w.a.client}/credentials/reveal`, { field: 'accountantPassword' });
      expect(shown.status).toBe(200);
      expect(shown.body.value).toBe(`senha-${MARK}`);
      expect((await w.pedro.post(`/clients/${w.a.client}/credentials/reveal`, { field: 'simplesAccessCode' })).status).toBe(403);
      for (const c of [w.ana, w.pedro, w.carla]) {
        const text = JSON.stringify([(await c.get(`/clients/${w.a.client}`)).body, (await c.get('/clients')).body, (await c.get(`/search?q=${MARK}`)).body]);
        expect(text).not.toContain(`senha-${MARK}`);
        expect(text).not.toContain(`codigo-${MARK}`);
      }
    } finally {
      await w.ana.put(`/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: {} });
      await w.ana.put(`/workspaces/current/members/${w.pedro.userId}/permissions`, { overrides: {} });
    }
  });

  it('OK: Colaborador com registry ligado cadastra; sem deleteRegistry não exclui', async () => {
    expect((await w.ana.put(`/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: { registry: true } })).status).toBe(200);
    try {
      expect((await w.carla.post('/tasks/categories', { name: `Cat Carla ${randomUUID().slice(0, 4)}` })).status).toBe(201);
      expect(all403(await statusOf(w.carla, deleteRegistryProbes()))).toEqual([]);
    } finally {
      await w.ana.put(`/workspaces/current/members/${w.carla.userId}/permissions`, { overrides: {} });
    }
  });

  it('OK: páginas checadas pela API (page.reports e page.audit) — 403 quando desligadas', async () => {
    expect((await w.ana.put(`/workspaces/current/members/${w.bruno.userId}/permissions`, { overrides: { 'page.reports': false, 'page.audit': false } })).status).toBe(200);
    try {
      expect(
        all403(
          await statusOf(w.bruno, [
            ['GET', '/tasks/reports?from=2026-10-01&to=2026-10-31'],
            ['GET', '/tasks/reports/export.csv?from=2026-10-01&to=2026-10-31'],
            ['GET', '/tasks/registry-report'],
            ['GET', '/tasks/audit?competence=2026-10'],
          ]),
        ),
      ).toEqual([]);
    } finally {
      await w.ana.put(`/workspaces/current/members/${w.bruno.userId}/permissions`, { overrides: {} });
    }
  });

  it('OK: tarefa de outra pessoa — Colaborador não edita, não cancela, não apaga anexo nem comentário alheio (concluir é livre desde 18/12/2026)', async () => {
    const t = w.a.task; // da Ana
    const probes: Probe[] = [
      ['PATCH', `/tasks/${t}`, { title: 'Mudada pela Carla' }],
      ['PATCH', `/tasks/${t}/status`, { status: 'canceled' }],
      ['DELETE', `/tasks/${t}/attachments/${w.a.attachment}`],
      ['DELETE', `/tasks/${t}/comments/${w.a.comment}`],
      ['DELETE', `/tasks/${t}`],
    ];
    expect(all403(await statusOf(w.carla, probes))).toEqual([]);
    // Concluir a tarefa alheia é permitido (fica registrado quem concluiu) e ela mesma desfaz.
    const done = await w.carla.patch(`/tasks/${t}/status`, { status: 'done' });
    expect(done.status).toBe(200);
    expect(done.body.task.completedBy.id).toBe(w.carla.userId);
    expect((await w.carla.patch(`/tasks/${t}/status`, { status: 'todo' })).status).toBe(200);
    // Nem o Sócio altera tarefa alheia (regra do dono).
    expect((await w.pedro.patch(`/tasks/${t}`, { title: 'Mudada pelo Pedro' })).status).toBe(403);
  });
});

describe('3b. Entregas ao cliente em tarefa de outra pessoa (achado AUTHZ-01)', () => {
  // Regra do dono (02/12/2026, modules/tasks/access.ts): "anyone else's task only the owner changes"; a doc
  // (docs/api.md → Entregas) diz "qualquer membro que trabalha na tarefa". O código não checa nem uma coisa
  // nem outra: createDelivery e revokeDelivery (modules/deliveries/service.ts) só checam o escritório.
  it('OK (corrigido 14/12/2026): Colaborador sem vínculo com a tarefa da dona não envia os arquivos dela ao cliente (403)', async () => {
    const res = await w.carla.post(`/tasks/${w.a.task}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [w.a.attachment] });
    // Prova do contrário: 201, a entrega existe em nome da Carla e o link vai para o cliente.
    expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(403);
  });

  it('OK (corrigido 14/12/2026): Colaborador não revoga o link de entrega que a dona enviou ao cliente (403, link ativo)', async () => {
    const res = await w.carla.del(`/tasks/${w.a.task}/deliveries/${w.a.delivery}`);
    const [row] = await admin().execute(sql`select revoked_at, revoked_by from task_deliveries where id = ${w.a.delivery}`);
    expect({ status: res.status, revokedBy: row!.revoked_by ?? null }).toEqual({ status: 403, revokedBy: null });
  });

  it('OK: a mesma ação concluindo a tarefa ("Concluir com envio") é recusada para tarefa alheia', async () => {
    const res = await w.carla.post(`/tasks/${w.a.task}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [w.a.attachment], conclude: true });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------------
// 4. Mass assignment / BOPLA: campos que o corpo não pode escrever e respostas além do papel.
// ---------------------------------------------------------------------------------------------------

describe('4. Mass assignment e propriedades além do papel', () => {
  it('OK: workspaceId, id, createdBy, transactionCount, completedBy etc. no corpo são ignorados ou recusados', async () => {
    const fixed = randomUUID();
    const extras = { workspaceId: w.wsB, id: fixed, createdAt: '2000-01-01T00:00:00Z', createdBy: w.beto.userId };
    const created: { table: string; id: string | undefined }[] = [];
    const c = await w.ana.post('/clients', {
      ...extras,
      name: 'Mass Ltda',
      document: cnpj(46_000_013),
      taxRegime: 'presumed_profit',
      contractStartDate: '2025-01-10',
      transactionCount: 99,
      status: 'inactive',
      currentFee: { amount: 1 },
    });
    created.push({ table: 'contacts', id: c.body?.id });
    const t = await w.ana.post('/transactions', { ...extras, type: 'income', description: 'mass', amount: 100, date: '2026-10-10', reconciledAt: '2026-10-10T00:00:00Z', reconciledBy: w.beto.userId, feeKind: 'fee', importBatchId: randomUUID() });
    created.push({ table: 'transactions', id: Array.isArray(t.body) ? t.body[0]?.id : t.body?.id });
    const k = await w.ana.post('/tasks', { ...extras, title: 'mass', departmentId: w.a.dept, assigneeId: w.ana.userId, completedBy: w.beto.userId, createdByName: 'Forjado', recurringTaskId: w.a.recurring });
    created.push({ table: 'tasks', id: k.body?.id });
    const s = await w.ana.post('/accounts', { ...extras, name: 'mass', type: 'checking', initialBalance: 0, balance: 999999 });
    created.push({ table: 'accounts', id: s.body?.id });
    for (const x of created) {
      if (!x.id) continue;
      expect(x.id).not.toBe(fixed);
      const [row] = await admin().execute(sql.raw(`select row_to_json(t)::text as j, workspace_id from "${x.table}" t where id = '${x.id}'`));
      expect(row!.workspace_id, x.table).toBe(w.wsA);
      expect(row!.j as string, x.table).not.toContain(w.beto.userId);
      expect(row!.j as string, x.table).not.toContain('2000-01-01');
      expect(row!.j as string, x.table).not.toContain('Forjado');
    }
    if (c.body?.id) expect(c.body.status).toBe('active');
    if (k.body?.id) expect(k.body.recurringTaskId ?? null).toBeNull();
  });

  it('OK: PATCH do cadastro recusa (400) honorários, observações, CPF do responsável, acessos e workspaceId', async () => {
    for (const body of [{ notes: 'x' }, { feeDueDay: 5 }, { responsibleDocument: '52998224725' }, { accountantPassword: { action: 'set', value: 'x' } }, { workspaceId: w.wsB }, { contractStartDate: '2020-01-01' }, { status: 'inactive' }]) {
      expect((await w.carla.patch(`/clients/${w.a.client}/registration`, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('OK: Colaborador — ficha, lista, cadastro alterado, importação e busca sem honorários, observações e CPF', async () => {
    const texts: string[] = [];
    texts.push(JSON.stringify((await w.carla.get(`/clients/${w.a.client}`)).body));
    texts.push(JSON.stringify((await w.carla.get('/clients')).body));
    texts.push(JSON.stringify((await w.carla.get(`/search?q=${MARK}`)).body));
    texts.push(JSON.stringify((await w.carla.patch(`/clients/${w.a.client}/registration`, { mainActivity: 'Contabilidade' })).body));
    texts.push(JSON.stringify((await w.carla.post('/clients/import/preview', { content: `CNPJ;Telefone\n${cnpj(41_000_013)};(11) 91234-5678\n` })).body));
    texts.push(JSON.stringify((await w.carla.get('/tasks/dashboard')).body));
    texts.push(JSON.stringify((await w.carla.get(`/clients/${w.a.client}/onboarding/document`)).body));
    texts.push(JSON.stringify((await w.carla.get(`/tasks/${w.a.task}`)).body));
    texts.push(JSON.stringify((await w.carla.get('/tasks/registry-report')).body));
    const all = texts.join('\n');
    for (const secret of ['98765', '1234,', `observação-${MARK}`, '52998224725', `senha-${MARK}`, `codigo-${MARK}`, 'nota-fornecedor', 'Fornecedor ZXQA13', '"amount":45000', '"amount":98765']) {
      expect(all, secret).not.toContain(secret);
    }
  });

  it('OK: tarefa concluída de categoria com preço — resposta ao Colaborador não traz o valor cobrado', async () => {
    const t = must(await w.carla.post('/tasks', { title: 'Cobrável', clientId: w.a.client, categoryId: w.a.taskCat, departmentId: w.a.dept, assigneeId: w.carla.userId }), 201, 'tarefa da Carla');
    const done = await w.carla.patch(`/tasks/${t.id}/status`, { status: 'done' });
    expect(done.status).toBe(200);
    expect(JSON.stringify(done.body)).not.toContain('45000');
    const [charge] = await admin().execute(sql`select amount from task_charges where task_id = ${t.id}`);
    expect(Number(charge?.amount)).toBe(45000);
  });
});

// ---------------------------------------------------------------------------------------------------
// 5. RLS como segunda barreira (banco).
// ---------------------------------------------------------------------------------------------------

describe('5. RLS e chaves estrangeiras por escritório', () => {
  it('OK: toda tabela com workspace_id que o papel da aplicação lê tem RLS forçado e política por escritório', async () => {
    const rows = await admin().execute(sql`
      select c.relname as t, c.relrowsecurity as rls, c.relforcerowsecurity as force,
        (select count(*) from pg_policies p where p.tablename = c.relname and p.schemaname = 'public')::int as policies,
        has_table_privilege('effinance_app', c.oid, 'select') as app_select
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and exists (select 1 from information_schema.columns k where k.table_schema = 'public' and k.table_name = c.relname and k.column_name = 'workspace_id')`);
    const weak = rows.filter((r) => r.app_select && (!r.rls || !r.force || Number(r.policies) === 0)).map((r) => r.t);
    expect(weak).toEqual([]);
  });

  it('OK: o banco recusa referência cruzada mesmo sem a checagem da API (FK composta workspace_id + id)', async () => {
    const attempts = [
      sql`insert into transactions (workspace_id, type, description, amount, date, paid, category_id) values (${w.wsB}, 'income', 'x', 1, '2026-10-10', false, ${w.a.finCat})`,
      sql`insert into tasks (workspace_id, title, status, priority, client_id, client_kind, assignee_id, department_id, created_by_name) values (${w.wsB}, 'x', 'todo', 'normal', ${w.a.client}, 'client', ${w.beto.userId}, ${w.b.dept}, 'x')`,
      sql`insert into service_prices (workspace_id, category_id, amount, start_date, end_date) values (${w.wsB}, ${w.a.taskCat}, 1, '2026-01-01', '2026-12-31')`,
      sql`insert into task_charges (workspace_id, task_id, amount) values (${w.wsB}, ${w.a.task}, 1)`,
      sql`insert into client_documents (workspace_id, client_id, kind) values (${w.wsB}, ${w.a.client}, 'cnd_federal')`,
    ];
    const accepted: number[] = [];
    for (const [i, q] of attempts.entries()) {
      try {
        await admin().execute(q);
        accepted.push(i);
      } catch {
        /* recusado */
      }
    }
    expect(accepted).toEqual([]);
  });
});
