// Auditoria de autorização e isolamento entre escritórios (security-authz-tenancy, 30/11/2026).
// Foco no que mudou depois de 19/11 — PATCH /transactions/reconcile, GET /reports/receipts, a
// sincronização das tarefas ao editar/inativar/reativar um cliente (tasks/client-sync.ts) e o campo
// `requestChannel` das tarefas — e depois uma varredura de todas as rotas com ids de outro escritório
// (BOLA), um membro sem as chaves (BFLA) e campos protegidos no corpo (BOPLA).
// Invariante central: nada que o escritório B faz muda uma linha do escritório A (fotografia de todas
// as tabelas com RLS antes/depois) nem devolve um dado de A (marcador nas respostas).
// Hoje é 2026-10-20 (vitest.config.ts).

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PERMISSION_KEYS } from '@effinance/shared';
import type { App } from '../src/app';
import * as schema from '../src/db/schema';
import * as accountsService from '../src/modules/accounts/service';
import * as categoriesService from '../src/modules/categories/service';
import * as clientsService from '../src/modules/clients/service';
import * as creditCardsService from '../src/modules/credit-cards/service';
import * as goalsService from '../src/modules/goals/service';
import * as transfersService from '../src/modules/transfers/service';
import { ADMIN_URL, TENANT_TABLES } from './db-roles';
import { admin, createAccount, createTestApp, registerUser, resetDb, saveOnboardingParams, type Client, type Res } from './helpers';
import { unscopedReferences, type Statement } from './scope-checker';
import { cnpj, createClient, member, myTask, office, ownDepartment, PDF_BASE64, workspaceOf } from './task-helpers';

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

/** Texto que só existe nos dados do escritório A: nunca pode aparecer numa resposta para B. */
const MARK = 'SEGREDOA';
const T = '2026-10-10';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Probe = [Method, string, unknown?];

function call(c: Client, [method, url, body]: Probe): Promise<Res<any>> {
  if (method === 'GET') return c.get(url);
  if (method === 'DELETE') return c.del(url, body);
  if (method === 'PUT') return c.put(url, body);
  if (method === 'PATCH') return c.patch(url, body);
  return c.post(url, body);
}

const ok = <T = any>(res: Res<T>, status = [200, 201]) => {
  expect(status, JSON.stringify(res.body)).toContain(res.status);
  return res.body as any;
};

/** Every row of every RLS table of a workspace (superuser read), to compare byte for byte. */
async function tenantSnapshot(workspaceId: string): Promise<Record<string, string[]>> {
  const tables = await admin().execute<{ table_name: string }>(
    sql`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id'`,
  );
  const withWorkspace = new Set([...tables].map((t) => t.table_name));
  const out: Record<string, string[]> = {};
  for (const table of [...TENANT_TABLES, 'onboarding_links', 'onboarding_client_overrides', 'onboarding_templates'].filter((t) => withWorkspace.has(t))) {
    const rows = await admin().execute<{ row: string }>(
      sql`select to_jsonb(t)::text as row from ${sql.identifier(table)} t where t.workspace_id = ${workspaceId} order by 1`,
    );
    out[table] = [...rows].map((r) => r.row);
  }
  return out;
}

/** Office A with one resource of every kind (names carry MARK) and office B with its own. */
async function twoOffices() {
  const a = await office(app); // Ana (dona), Bruno (editor), Carla (colaboradora); Fiscal e Pessoal
  const ana = a.ana;
  const aWs = await workspaceOf(ana);
  const aAccount = await createAccount(ana, { name: `Conta ${MARK}` });
  const aAccount2 = await createAccount(ana, { name: `Poupança ${MARK}` });
  const aCategory = ok(await ana.post('/categories', { name: `Cat ${MARK}`, type: 'expense' })).id as string;
  const aCard = ok(await ana.post('/credit-cards', { name: `Cartão ${MARK}`, bank: 'nubank', brand: 'visa', limit: 100000, closingDay: 3, dueDay: 10 })).id as string;
  const aGoal = ok(await ana.post('/goals', { name: `Meta ${MARK}`, targetAmount: 1000 })).id as string;
  const aContribution = ok(await ana.post(`/goals/${aGoal}/contributions`, { amount: 100, date: '2026-10-01' })).id as string;
  const aSupplier = ok(await ana.post('/contacts', { name: `Fornecedor ${MARK}` })).id as string;
  const aClient = await createClient(ana, { name: `Padaria ${MARK} Ltda`, tradeName: `Padaria ${MARK}`, contractStartDate: '2026-01-10' });
  const aFee = ok(await ana.post(`/clients/${aClient}/fees`, { amount: 120_000, employeeFee: 1_000 })).id as string;
  const aDocument = ok(await ana.post(`/clients/${aClient}/documents`, { kind: 'digital_certificate', expiresAt: '2027-01-01', note: MARK })).id as string;
  await saveOnboardingParams(ana);
  const aLink = ok(await ana.post(`/clients/${aClient}/onboarding/links`, { channel: 'email', to: 'cliente-a@teste.com' })).id as string;
  const aIncome = ok(
    await ana.post('/transactions', { type: 'income', description: `Receita ${MARK}`, amount: 50_000, date: T, accountId: aAccount, paid: true, paidAt: T, contactId: aClient }),
  )[0].id as string;
  const aIncome2 = ok(
    await ana.post('/transactions', { type: 'income', description: `Receita 2 ${MARK}`, amount: 7_000, date: T, accountId: aAccount, paid: true, paidAt: T }),
  )[0].id as string;
  expect(ok(await ana.patch('/transactions/reconcile', { ids: [aIncome2], reconciled: true })).updated).toBe(1);
  const aTransfer = ok(await ana.post('/transfers', { fromAccountId: aAccount, toAccountId: aAccount2, amount: 1_000, date: T, description: `Transf ${MARK}` })).id as string;
  const fees = ok(await ana.post('/fee-charges/generate', { competence: '2026-10' }));
  const aFeeCharge = fees.created[0].transactionId as string;
  const aTaskCategory = ok(await ana.post('/tasks/categories', { name: `Cat tarefa ${MARK}` })).id as string;
  const aTask = ok(await myTask(ana, { title: `Tarefa ${MARK}`, clientId: aClient, requestChannel: 'whatsapp' })).id as string;
  const aSubtask = ok(await ana.post(`/tasks/${aTask}/subtasks`, { title: `Sub ${MARK}` })).id as string;
  const aComment = ok(await ana.post(`/tasks/${aTask}/comments`, { text: `Comentário ${MARK}` })).id as string;
  const aAttachment = ok(await ana.post(`/tasks/${aTask}/attachments`, { fileName: `${MARK}.pdf`, contentType: 'application/pdf', content: PDF_BASE64 })).id as string;
  const aRecurring = ok(
    await ana.post('/tasks/recurring', { name: `DAS ${MARK}`, departmentId: a.fiscal, assigneeId: ana.userId, dueDay: 20, regimes: ['simples_nacional'] }),
  ).id as string;
  const aFlow = ok(await ana.post('/tasks/flows', { title: `Processo ${MARK}`, clientId: aClient, steps: [{ title: `Etapa ${MARK}`, relativeDays: 0 }] })).flow.id as string;
  const aTemplate = ok(await ana.post('/tasks/flow-templates', { title: `Modelo ${MARK}`, steps: [{ title: `Etapa ${MARK}` }] })).id as string;
  const aNote = ok(await ana.post('/tasks/notes', { title: `Nota ${MARK}`, content: MARK })).id as string;
  const aUnion = ok(await ana.post('/unions', { name: `Sindicato ${MARK}`, document: cnpj(60_000_011), baseMonth: 3, clientIds: [aClient] })).id as string;
  expect((await ana.put('/office', { document: '60.415.732/0001-74', legalName: `Escritório ${MARK}` })).status).toBe(200);

  const b = await registerUser(app, 'Dono B');
  const bDept = await ownDepartment(b);
  const bAccount = await createAccount(b, { name: 'Conta B' });
  const bAccount2 = await createAccount(b, { name: 'Poupança B' });
  const bClient = await createClient(b, { name: 'Cliente B Ltda', tradeName: 'Cliente B' });
  const bTask = ok(await myTask(b, { title: 'Tarefa B' })).id as string;
  const bIncome = ok(await b.post('/transactions', { type: 'income', description: 'Receita B', amount: 3_000, date: T, accountId: bAccount, paid: true, paidAt: T }))[0].id as string;

  return {
    ...a,
    aWs,
    ids: {
      aAccount, aAccount2, aCategory, aCard, aGoal, aContribution, aSupplier, aClient, aFee, aDocument, aLink, aIncome, aIncome2,
      aTransfer, aFeeCharge, aTaskCategory, aTask, aSubtask, aComment, aAttachment, aRecurring, aFlow, aTemplate, aNote, aUnion,
    },
    b,
    bWs: await workspaceOf(b),
    bDept,
    bAccount,
    bAccount2,
    bClient,
    bTask,
    bIncome,
  };
}

// ---------------------------------------------------------------------------------------------------
// 1. O que mudou desde 19/11
// ---------------------------------------------------------------------------------------------------

describe('PATCH /transactions/reconcile ("conferido com o extrato")', () => {
  it('ids de outro escritório (sozinhos ou misturados aos próprios) não marcam nem desmarcam nada lá', async () => {
    const o = await twoOffices();
    const before = await tenantSnapshot(o.aWs);
    expect(ok(await o.b.patch('/transactions/reconcile', { ids: [o.ids.aIncome], reconciled: true })).updated).toBe(0);
    expect(ok(await o.b.patch('/transactions/reconcile', { ids: [o.ids.aIncome2], reconciled: false })).updated).toBe(0);
    const mixed = ok(await o.b.patch('/transactions/reconcile', { ids: [o.bIncome, o.ids.aIncome, o.ids.aTransfer], reconciled: true }));
    expect(mixed.updated).toBe(1);
    expect(await tenantSnapshot(o.aWs)).toEqual(before);
    expect((await o.ana.get(`/transactions/${o.ids.aIncome}`)).body.reconciledAt).toBeNull();
    expect((await o.ana.get(`/transactions/${o.ids.aIncome2}`)).body.reconciledAt).not.toBeNull();
  });

  it('sem `finance` é 403 (colaboradora, ou editor com a chave desligada); o campo não é gravável pelo PUT', async () => {
    const o = await twoOffices();
    expect((await o.carla.patch('/transactions/reconcile', { ids: [o.ids.aIncome], reconciled: true })).status).toBe(403);
    ok(await o.ana.put(`/workspaces/current/members/${o.bruno.userId}/permissions`, { overrides: { finance: false } }));
    expect((await o.bruno.patch('/transactions/reconcile', { ids: [o.ids.aIncome], reconciled: true })).status).toBe(403);
    // BOPLA: reconciledAt/reconciledBy/workspaceId no corpo do PUT são descartados.
    const put = await o.ana.put(`/transactions/${o.ids.aIncome}`, {
      description: `Receita ${MARK}`,
      reconciledAt: '2026-10-01T00:00:00.000Z',
      reconciledBy: o.carla.userId,
      workspaceId: o.bWs,
    });
    ok(put);
    const [row] = await admin().execute<{ reconciled_at: string | null; reconciled_by: string | null; workspace_id: string }>(
      sql`select reconciled_at, reconciled_by, workspace_id from transactions where id = ${o.ids.aIncome}`,
    );
    expect(row).toMatchObject({ reconciled_at: null, reconciled_by: null, workspace_id: o.aWs });
  });
});

describe('GET /reports/receipts (Recebimentos)', () => {
  it('conta de outro escritório é 404; sem filtro não soma nada de A; sem `finance` é 403', async () => {
    const o = await twoOffices();
    const q = 'from=2026-10-01&to=2026-10-31';
    expect((await o.b.get(`/reports/receipts?${q}&accountId=${o.ids.aAccount}`)).status).toBe(404);
    const own = ok(await o.b.get(`/reports/receipts?${q}`));
    expect(own.total).toBe(3_000);
    expect(own.items.map((i: any) => i.id)).toEqual([o.bIncome]);
    expect(JSON.stringify(own)).not.toContain(MARK);
    expect((await o.carla.get(`/reports/receipts?${q}`)).status).toBe(403);
    const a = ok(await o.ana.get(`/reports/receipts?${q}`));
    expect(a.total).toBeGreaterThanOrEqual(57_000);
  });
});

describe('Sincronização das tarefas ao editar, inativar ou reativar um cliente', () => {
  it('B não edita/inativa/reativa o cliente de A (404) e as tarefas de A ficam como estavam', async () => {
    const o = await twoOffices();
    const before = await tenantSnapshot(o.aWs);
    const body = (await o.ana.get(`/clients/${o.ids.aClient}`)).body;
    const probes: Probe[] = [
      ['PUT', `/clients/${o.ids.aClient}`, { name: 'Tomada', document: body.document, taxRegime: 'presumed_profit', contractStartDate: '2026-01-10' }],
      ['POST', `/clients/${o.ids.aClient}/inactivate`, { date: '2026-10-20', reason: 'contract_end' }],
      ['POST', `/clients/${o.ids.aClient}/reactivate`],
      ['PATCH', `/clients/${o.ids.aClient}/registration`, { taxRegime: 'presumed_profit' }],
    ];
    for (const p of probes) expect((await call(o.b, p)).status, `${p[0]} ${p[1]}`).toBe(404);
    // B mexendo no próprio cliente (regime, inativação, reativação) também não toca em A.
    ok(await o.b.patch(`/clients/${o.bClient}/registration`, { taxRegime: 'presumed_profit' }));
    ok(await o.b.post(`/clients/${o.bClient}/inactivate`, { date: '2026-10-20', reason: 'contract_end' }));
    ok(await o.b.post(`/clients/${o.bClient}/reactivate`));
    expect(await tenantSnapshot(o.aWs)).toEqual(before);
  });

  it('BFLA/BOPLA: sem `finance` não edita, inativa nem reativa; sem `clients` não muda o regime; o cadastro recusa campos financeiros', async () => {
    const o = await twoOffices();
    const body = (await o.ana.get(`/clients/${o.ids.aClient}`)).body;
    const full = { name: body.name, document: body.document, taxRegime: 'presumed_profit', contractStartDate: '2026-01-10' };
    expect((await o.carla.put(`/clients/${o.ids.aClient}`, full)).status).toBe(403);
    expect((await o.carla.post(`/clients/${o.ids.aClient}/inactivate`, { date: '2026-10-20', reason: 'contract_end' })).status).toBe(403);
    expect((await o.carla.post(`/clients/${o.ids.aClient}/reactivate`)).status).toBe(403);
    for (const extra of [
      { contractStartDate: '2026-02-01' },
      { feeDueDay: 5 },
      { notes: 'x' },
      { status: 'inactive' },
      { inactivatedAt: '2026-10-01' },
      { responsibleDocument: '52998224725' },
      { accountantPassword: { action: 'set', value: 'x' } },
      { workspaceId: o.bWs },
      { kind: 'supplier' },
    ]) {
      expect((await o.carla.patch(`/clients/${o.ids.aClient}/registration`, extra)).status, JSON.stringify(extra)).toBe(400);
    }
    const before = await tenantSnapshot(o.aWs);
    ok(await o.ana.put(`/workspaces/current/members/${o.carla.userId}/permissions`, { overrides: { clients: false } }));
    expect((await o.carla.patch(`/clients/${o.ids.aClient}/registration`, { taxRegime: 'presumed_profit' })).status).toBe(403);
    expect(await tenantSnapshot(o.aWs)).toEqual(before);
  });
});

describe('Campo `requestChannel` ("Pedido por") das tarefas', () => {
  it('o filtro não lista pedidos de outro escritório', async () => {
    const o = await twoOffices();
    for (const ch of ['any', 'whatsapp']) {
      const res = ok(await o.b.get(`/tasks?requestChannel=${ch}&situation=all`));
      expect(JSON.stringify(res)).not.toContain(MARK);
    }
    expect(ok(await o.ana.get('/tasks?requestChannel=whatsapp&situation=all')).items.map((t: any) => t.id)).toContain(o.ids.aTask);
  });

  // CORRIGIDO 01/12 (era achado baixo): `portal` marca o pedido como vindo do cliente (docs/api.md: "os pedidos que vierem do
  // portal nascem com `portal`"), mas qualquer membro grava esse valor pela API — a origem pode ser forjada.
  it('`portal` é reservado ao portal do cliente: um membro do escritório não o grava', async () => {
    const o = await twoOffices();
    const created = await myTask(o.carla, { title: 'Pedido forjado', requestChannel: 'portal' });
    expect(created.status, 'POST /tasks com requestChannel=portal deveria ser recusado').toBe(400);
    const patched = await o.carla.patch(`/tasks/${o.ids.aTask}`, { requestChannel: 'portal' });
    expect(patched.status, 'PATCH /tasks/:id com requestChannel=portal deveria ser recusado').toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------------
// 2. Varredura: ids de A no caminho, no corpo e nos filtros de B
// ---------------------------------------------------------------------------------------------------

describe('BOLA: todas as rotas com id, com ids de outro escritório', () => {
  it('cada rota responde 404 (ou recusa), nada de A muda e nenhuma resposta traz dado de A', async () => {
    const o = await twoOffices();
    const i = o.ids;
    const before = await tenantSnapshot(o.aWs);
    const clientBody = { name: 'Tomada Ltda', document: cnpj(91_000_001), taxRegime: 'presumed_profit', contractStartDate: '2026-01-10' };
    const recurringBody = { name: 'Tomada', departmentId: o.bDept, assigneeId: o.b.userId, dueDay: 20, clientIds: [o.bClient] };

    // Caminho: o id é de A; o corpo é válido e só referencia B.
    const pathProbes: Probe[] = [
      ['GET', `/accounts/${i.aAccount}`],
      ['PUT', `/accounts/${i.aAccount}`, { name: 'Tomada', type: 'checking', initialBalance: 0 }],
      ['DELETE', `/accounts/${i.aAccount}`],
      ['PUT', `/categories/${i.aCategory}`, { name: 'Tomada' }],
      ['DELETE', `/categories/${i.aCategory}`],
      ['PUT', `/credit-cards/${i.aCard}`, { name: 'Tomado', bank: 'nubank', brand: 'visa', limit: 1, closingDay: 1, dueDay: 8 }],
      ['DELETE', `/credit-cards/${i.aCard}`],
      ['GET', `/credit-cards/${i.aCard}/invoices`],
      ['GET', `/credit-cards/${i.aCard}/invoices/2026-11`],
      ['POST', `/credit-cards/${i.aCard}/invoices/2026-11/pay`, { accountId: o.bAccount, date: '2026-11-05' }],
      ['GET', `/contacts/${i.aSupplier}`],
      ['PUT', `/contacts/${i.aSupplier}`, { name: 'Tomado' }],
      ['DELETE', `/contacts/${i.aSupplier}`],
      ['GET', `/clients/${i.aClient}`],
      ['PUT', `/clients/${i.aClient}`, clientBody],
      ['DELETE', `/clients/${i.aClient}`],
      ['POST', `/clients/${i.aClient}/inactivate`, { date: '2026-10-20', reason: 'contract_end' }],
      ['POST', `/clients/${i.aClient}/reactivate`],
      ['PATCH', `/clients/${i.aClient}/registration`, { name: 'Tomada Ltda' }],
      ['GET', `/clients/${i.aClient}/fees`],
      ['POST', `/clients/${i.aClient}/fees`, { amount: 1 }],
      ['PUT', `/clients/${i.aClient}/fees/${i.aFee}`, { amount: 1 }],
      ['DELETE', `/clients/${i.aClient}/fees/${i.aFee}`],
      ['PUT', `/clients/${o.bClient}/fees/${i.aFee}`, { amount: 1 }],
      ['DELETE', `/clients/${o.bClient}/fees/${i.aFee}`],
      ['GET', `/clients/${i.aClient}/contract`],
      ['POST', `/clients/${i.aClient}/contract/issues`],
      ['POST', `/clients/${i.aClient}/credentials/reveal`, { field: 'accountantPassword' }],
      ['GET', `/clients/${i.aClient}/credentials/views`],
      ['PUT', `/clients/${i.aClient}/documents`, { documents: [] }],
      ['PUT', `/clients/${o.bClient}/documents`, { documents: [{ id: i.aDocument, kind: 'digital_certificate' }] }],
      ['POST', `/clients/${i.aClient}/documents`, { kind: 'digital_certificate' }],
      ['PUT', `/clients/${i.aClient}/documents/${i.aDocument}`, { kind: 'cndt' }],
      ['PUT', `/clients/${o.bClient}/documents/${i.aDocument}`, { kind: 'cndt' }],
      ['DELETE', `/clients/${i.aClient}/documents/${i.aDocument}`],
      ['DELETE', `/clients/${o.bClient}/documents/${i.aDocument}`],
      ['GET', `/clients/${i.aClient}/onboarding`],
      ['GET', `/clients/${i.aClient}/onboarding/document`],
      ['GET', `/clients/${i.aClient}/onboarding/overrides`],
      ['PUT', `/clients/${i.aClient}/onboarding/overrides`, { employees: 9 }],
      ['POST', `/clients/${i.aClient}/onboarding/links`, { channel: 'email', to: 'x@teste.com' }],
      ['DELETE', `/clients/${i.aClient}/onboarding/links/${i.aLink}`],
      ['DELETE', `/clients/${o.bClient}/onboarding/links/${i.aLink}`],
      ['PUT', `/goals/${i.aGoal}`, { name: 'Tomada', targetAmount: 10 }],
      ['DELETE', `/goals/${i.aGoal}`],
      ['GET', `/goals/${i.aGoal}/contributions`],
      ['POST', `/goals/${i.aGoal}/contributions`, { amount: 10, date: '2026-10-01' }],
      ['DELETE', `/goals/${i.aGoal}/contributions/${i.aContribution}`],
      ['GET', `/transactions/${i.aIncome}`],
      ['PUT', `/transactions/${i.aIncome}`, { description: 'Tomada' }],
      ['DELETE', `/transactions/${i.aIncome}`],
      ['PATCH', `/transactions/${i.aIncome}/paid`, { paid: false }],
      ['POST', `/transactions/${i.aIncome}/anticipate`, {}],
      ['PUT', `/transfers/${i.aTransfer}`, { fromAccountId: o.bAccount, toAccountId: o.bAccount2, amount: 1, date: T }],
      ['DELETE', `/transfers/${i.aTransfer}`],
      ['POST', `/fee-charges/${i.aFeeCharge}/employees`, { employees: 3 }],
      ['GET', `/fee-adjustments/${randomUUID()}/letters`],
      ['GET', `/reports/clients/${i.aClient}/rework`],
      ['PUT', `/tasks/categories/${i.aTaskCategory}`, { name: 'Tomada' }],
      ['DELETE', `/tasks/categories/${i.aTaskCategory}`],
      ['PUT', `/tasks/members/${o.ana.userId}/department`, { departmentId: o.bDept }],
      ['PUT', `/tasks/departments/${o.fiscal}`, { name: 'Tomado' }],
      ['DELETE', `/tasks/departments/${o.fiscal}`],
      ['POST', '/tasks/regime-groups/simples_nacional/include', { recurringTaskId: i.aRecurring }],
      ['POST', '/tasks/regime-groups/simples_nacional/exclude', { recurringTaskId: i.aRecurring }],
      ['GET', `/tasks/recurring/${i.aRecurring}`],
      ['PUT', `/tasks/recurring/${i.aRecurring}`, recurringBody],
      ['DELETE', `/tasks/recurring/${i.aRecurring}`],
      ['GET', `/tasks/recurring/${i.aRecurring}/occurrences/2026-10`],
      ['GET', `/tasks/flows/${i.aFlow}`],
      ['DELETE', `/tasks/flows/${i.aFlow}`],
      ['GET', `/tasks/flow-templates/${i.aTemplate}`],
      ['PUT', `/tasks/flow-templates/${i.aTemplate}`, { title: 'Tomado', steps: [{ title: 'Etapa' }] }],
      ['DELETE', `/tasks/flow-templates/${i.aTemplate}`],
      ['POST', `/tasks/flow-templates/${i.aTemplate}/apply`, { clientId: o.bClient }],
      ['PUT', `/tasks/notes/${i.aNote}`, { title: 'Tomada' }],
      ['DELETE', `/tasks/notes/${i.aNote}`],
      ['GET', `/tasks/${i.aTask}`],
      ['PATCH', `/tasks/${i.aTask}`, { title: 'Tomada' }],
      ['DELETE', `/tasks/${i.aTask}`],
      ['PATCH', `/tasks/${i.aTask}/status`, { status: 'done' }],
      ['GET', `/tasks/${i.aTask}/history`],
      ['POST', `/tasks/${i.aTask}/subtasks`, { title: 'Tomada' }],
      ['PATCH', `/tasks/${i.aTask}/subtasks/${i.aSubtask}`, { done: true }],
      ['PATCH', `/tasks/${o.bTask}/subtasks/${i.aSubtask}`, { done: true }],
      ['DELETE', `/tasks/${i.aTask}/subtasks/${i.aSubtask}`],
      ['POST', `/tasks/${i.aTask}/comments`, { text: 'Tomado' }],
      ['DELETE', `/tasks/${i.aTask}/comments/${i.aComment}`],
      ['DELETE', `/tasks/${o.bTask}/comments/${i.aComment}`],
      ['GET', `/tasks/${i.aTask}/attachments`],
      ['POST', `/tasks/${i.aTask}/attachments`, { fileName: 'x.pdf', contentType: 'application/pdf', content: PDF_BASE64 }],
      ['GET', `/tasks/${i.aTask}/attachments/${i.aAttachment}/download`],
      ['GET', `/tasks/${o.bTask}/attachments/${i.aAttachment}/download`],
      ['DELETE', `/tasks/${i.aTask}/attachments/${i.aAttachment}`],
      ['GET', `/unions/${i.aUnion}`],
      ['PUT', `/unions/${i.aUnion}`, { name: 'Tomado', document: cnpj(60_000_022), baseMonth: 3 }],
      ['DELETE', `/unions/${i.aUnion}`],
      ['PUT', `/unions/${i.aUnion}/conventions`, { cycles: [] }],
      ['PATCH', `/unions/${i.aUnion}/conventions/2026`, { published: true }],
      ['GET', `/profile/photos/${o.ana.userId}`],
    ];
    const notFound: string[] = [];
    const bodies: string[] = [];
    for (const p of pathProbes) {
      const res = await call(o.b, p);
      bodies.push(typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? ''));
      if (res.status !== 404) notFound.push(`${p[0]} ${p[1]} → ${res.status} ${JSON.stringify(res.body)}`);
    }
    expect(notFound, 'rotas com id de A que não responderam 404 para B').toEqual([]);

    // Corpo: recursos de B que referenciam ids de A (aninhados, em arrays).
    const nested: Probe[] = [
      ['POST', '/tasks', { title: 'x', assigneeId: o.b.userId, clientId: i.aClient }],
      ['POST', '/tasks', { title: 'x', assigneeId: o.b.userId, categoryId: i.aTaskCategory }],
      ['POST', '/tasks', { title: 'x', assigneeId: o.b.userId, departmentId: o.fiscal }],
      ['POST', '/tasks', { title: 'x', assigneeId: o.ana.userId }],
      ['PATCH', `/tasks/${o.bTask}`, { clientId: i.aClient }],
      ['PATCH', `/tasks/${o.bTask}`, { categoryId: i.aTaskCategory }],
      ['PATCH', `/tasks/${o.bTask}`, { departmentId: o.fiscal }],
      ['PATCH', `/tasks/${o.bTask}`, { assigneeId: o.ana.userId }],
      ['POST', '/tasks/flows', { title: 'x', clientId: i.aClient, steps: [{ title: 'e', relativeDays: 0 }] }],
      ['POST', '/tasks/flows', { title: 'x', steps: [{ title: 'e', relativeDays: 0, clientId: i.aClient }] }],
      ['POST', '/tasks/flows', { title: 'x', steps: [{ title: 'e', relativeDays: 0, departmentId: o.fiscal }] }],
      ['POST', '/tasks/flows', { title: 'x', steps: [{ title: 'e', relativeDays: 0, categoryId: i.aTaskCategory }] }],
      ['POST', '/tasks/flows', { title: 'x', steps: [{ title: 'e', relativeDays: 0, assigneeId: o.ana.userId }] }],
      ['POST', '/tasks/flow-templates', { title: 'x', steps: [{ title: 'e', departmentId: o.fiscal }] }],
      ['POST', '/tasks/flow-templates', { title: 'x', steps: [{ title: 'e', categoryId: i.aTaskCategory }] }],
      ['POST', '/tasks/flow-templates', { title: 'x', steps: [{ title: 'e', assigneeId: o.ana.userId }] }],
      ['POST', '/tasks/recurring', { ...recurringBody, clientIds: [i.aClient] }],
      ['POST', '/tasks/recurring', { ...recurringBody, excludedClientIds: [i.aClient], regimes: ['simples_nacional'], clientIds: [] }],
      ['POST', '/tasks/recurring', { ...recurringBody, categoryId: i.aTaskCategory }],
      ['POST', '/tasks/recurring', { ...recurringBody, departmentId: o.fiscal }],
      ['POST', '/tasks/recurring', { ...recurringBody, assigneeId: o.ana.userId }],
      ['POST', '/tasks/departments', { name: 'x', memberIds: [o.ana.userId] }],
      ['PUT', `/tasks/departments/${o.bDept}`, { name: 'x', memberIds: [o.b.userId, o.carla.userId] }],
      ['POST', '/tasks/regime-groups/simples_nacional/apply', { assigneeId: o.ana.userId }],
      ['POST', '/tasks/regime-groups/simples_nacional/apply', { departments: { fiscal: o.fiscal } }],
      ['POST', `/tasks/flow-templates/${(await o.b.post('/tasks/flow-templates', { title: 'Modelo B', steps: [{ title: 'e' }] })).body.id}/apply`, { clientId: i.aClient }],
      ['POST', '/unions', { name: 'x', document: cnpj(60_000_033), baseMonth: 3, clientIds: [o.bClient, i.aClient] }],
      ['POST', '/transactions', { type: 'income', description: 'x', amount: 1, date: T, accountId: o.bAccount, contactId: i.aClient }],
      ['POST', '/transactions', { type: 'expense', description: 'x', amount: 1, date: T, accountId: o.bAccount, categoryId: i.aCategory }],
      ['PATCH', `/transactions/${o.bIncome}/paid`, { paid: true, accountId: i.aAccount }],
      ['POST', '/imports', { format: 'ofx', target: { kind: 'account', accountId: i.aAccount }, rows: [] }],
    ];
    const accepted: string[] = [];
    for (const p of nested) {
      const res = await call(o.b, p);
      bodies.push(JSON.stringify(res.body ?? ''));
      if (res.status < 400 || res.status >= 500) accepted.push(`${p[0]} ${p[1]} ${JSON.stringify(p[2])} → ${res.status} ${JSON.stringify(res.body)}`);
    }
    expect(accepted, 'referências a ids de A aceitas (2xx) ou com erro 5xx').toEqual([]);
    // Reajuste em lote: o cliente de A sai como "não encontrado", sem nome nem valor.
    const adjustment = ok(await o.b.post('/fee-adjustments', { month: '2026-12', appliedBps: 500, clientIds: [i.aClient] }));
    expect(adjustment).toEqual({ adjustment: null, created: [], skipped: [{ clientId: i.aClient, name: null, reason: 'not_found' }] });

    // Filtros: toda listagem de B com ids de A na query.
    const routes = app
      .printRoutes({ commonPrefix: false })
      .split('\n')
      .filter((l) => l.includes('GET'));
    expect(routes.length).toBeGreaterThan(10);
    // Each list once with only the period and once per filter with an id of A (a single bad value
    // must not hide the others); 404 for a filter of A is the expected refusal.
    const period = 'from=2026-10-01&to=2026-10-31&month=2026-10&competence=2026-10';
    const own: Record<string, string> = {
      '/tasks': '&situation=all',
      '/search': '&q=Padaria',
      '/reports/comparison': '&aFrom=2026-09-01&aTo=2026-09-30&bFrom=2026-10-01&bTo=2026-10-31',
      '/unions': '&status=all',
    };
    const idFilters = [
      `accountId=${i.aAccount}`, `creditCardId=${i.aCard}`, `contactId=${i.aClient}`, `categoryId=${i.aCategory}`,
      `categoryId=${i.aTaskCategory}`, `clientId=${i.aClient}`, `assigneeId=${o.ana.userId}`, `departmentId=${o.fiscal}`,
      'requestChannel=any', `q=${MARK}`, `search=${MARK}`,
    ];
    const lists = [
      '/accounts', '/categories', '/credit-cards', '/goals', '/contacts', '/clients', '/transactions', '/transfers', '/statement',
      '/dashboard', '/reports/overview', '/reports/categories', '/reports/contacts', '/reports/comparison', '/reports/cashflow',
      '/reports/receipts', '/reports/delinquency', '/reports/evolution', '/search', '/imports', '/fee-adjustments',
      '/fee-adjustments/preview', '/tasks', '/tasks/options', '/tasks/clients', '/tasks/members', '/tasks/departments',
      '/tasks/categories', '/tasks/home', '/tasks/dashboard', '/tasks/activity', '/tasks/me/overview', '/tasks/calendar',
      '/tasks/reports', '/tasks/audit', '/tasks/regime-groups', '/tasks/recurring', '/tasks/flows', '/tasks/flow-templates',
      '/tasks/notes', '/unions', '/deadlines', '/deadlines/summary', '/deadlines/clients', '/office', '/office/branding',
      '/onboarding/template', '/workspaces/current/members', '/workspaces/current/invites', '/workspaces/current/audit',
    ];
    const leaks: string[] = [];
    const notOk: string[] = [];
    for (const url of lists) {
      for (const extra of ['', ...idFilters]) {
        const res = await o.b.get(`${url}?${period}${own[url] ?? ''}${extra ? `&${extra}` : ''}`);
        const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '');
        if (text.includes(MARK) || Object.values(i).some((id) => text.includes(id))) leaks.push(`GET ${url}?${extra} → ${res.status}`);
        if (!extra && res.status !== 200) notOk.push(`${url} ${res.status}`);
      }
    }
    expect(notOk, 'listas que nem responderam 200 só com o período').toEqual([]);
    for (const text of bodies) if (text.includes(MARK)) leaks.push(text.slice(0, 200));
    expect(leaks, 'respostas para B com dado de A').toEqual([]);

    expect(await tenantSnapshot(o.aWs)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------------
// 3. BFLA: um membro com todas as chaves desligadas
// ---------------------------------------------------------------------------------------------------

describe('BFLA: chaves de permissão em cada função', () => {
  it('um membro sem nenhuma chave recebe 403 em toda função que exige uma', async () => {
    const o = await twoOffices();
    const i = o.ids;
    const none = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, false]));
    ok(await o.ana.put(`/workspaces/current/members/${o.bruno.userId}/permissions`, { overrides: none }));
    const before = await tenantSnapshot(o.aWs);
    const guarded: [string, Probe][] = [
      ['finance', ['PATCH', '/transactions/reconcile', { ids: [i.aIncome], reconciled: true }]],
      ['finance', ['GET', '/reports/receipts?from=2026-10-01&to=2026-10-31']],
      ['finance', ['GET', `/clients/${i.aClient}/fees`]],
      ['finance', ['GET', `/clients/${i.aClient}/contract`]],
      ['finance', ['POST', `/clients/${i.aClient}/contract/issues`]],
      ['finance', ['POST', `/clients/${i.aClient}/inactivate`, { date: '2026-10-20', reason: 'contract_end' }]],
      ['finance', ['POST', `/clients/${i.aClient}/reactivate`]],
      ['finance', ['DELETE', `/clients/${i.aClient}`]],
      ['finance', ['GET', `/contacts/${i.aSupplier}`]],
      ['finance', ['GET', `/reports/clients/${i.aClient}/rework`]],
      ['finance', ['GET', '/fee-adjustments/preview?month=2026-12']],
      ['finance', ['POST', '/fee-charges/generate', { competence: '2026-11', dryRun: true }]],
      ['clients', ['PATCH', `/clients/${i.aClient}/registration`, { taxRegime: 'presumed_profit' }]],
      ['clients', ['POST', `/clients/${i.aClient}/documents`, { kind: 'cndt' }]],
      ['clients', ['PUT', `/clients/${i.aClient}/documents`, { documents: [] }]],
      ['clients', ['DELETE', `/clients/${i.aClient}/documents/${i.aDocument}`]],
      ['clients', ['POST', `/clients/${i.aClient}/onboarding/links`, { channel: 'email', to: 'x@teste.com' }]],
      ['clients', ['DELETE', `/clients/${i.aClient}/onboarding/links/${i.aLink}`]],
      ['clientCredentials', ['POST', `/clients/${i.aClient}/credentials/reveal`, { field: 'accountantPassword' }]],
      ['clientCredentials', ['GET', `/clients/${i.aClient}/credentials/views`]],
      ['office', ['GET', '/office']],
      ['office', ['PUT', '/office', { document: '60.415.732/0001-74', legalName: 'Tomado' }]],
      ['office', ['GET', '/office/contract-template']],
      ['office', ['PUT', '/onboarding/template', { params: {}, texts: {}, hidden: [] }]],
      ['office', ['GET', `/clients/${i.aClient}/onboarding/overrides`]],
      ['office', ['PUT', `/clients/${i.aClient}/onboarding/overrides`, { employees: 1 }]],
      ['registry', ['POST', '/unions', { name: 'x', document: cnpj(60_000_044), baseMonth: 3 }]],
      ['registry', ['PUT', `/unions/${i.aUnion}/conventions`, { cycles: [] }]],
      ['registry', ['POST', '/tasks/departments', { name: 'x' }]],
      ['registry', ['PUT', `/tasks/members/${o.carla.userId}/department`, { departmentId: o.pessoal }]],
      ['registry', ['POST', '/tasks/categories', { name: 'x' }]],
      ['registry', ['POST', '/tasks/recurring', { name: 'x', departmentId: o.fiscal, assigneeId: o.ana.userId, dueDay: 20, clientIds: [i.aClient] }]],
      ['registry', ['POST', '/tasks/recurring/generate', { competence: '2026-11' }]],
      ['registry', ['POST', '/tasks/regime-groups/simples_nacional/apply', {}]],
      ['registry', ['POST', '/tasks/flow-templates', { title: 'x', steps: [{ title: 'e' }] }]],
      ['registry', ['POST', '/tasks/flows', { title: 'x', saveAsTemplate: true, steps: [{ title: 'e', relativeDays: 0 }] }]],
      ['deleteRegistry', ['DELETE', `/unions/${i.aUnion}`]],
      ['deleteRegistry', ['DELETE', `/tasks/categories/${i.aTaskCategory}`]],
      ['deleteRegistry', ['DELETE', `/tasks/recurring/${i.aRecurring}`]],
      ['deleteRegistry', ['DELETE', `/tasks/flow-templates/${i.aTemplate}`]],
      ['deleteTasks', ['DELETE', `/tasks/${i.aTask}`]],
      ['deleteTasks', ['DELETE', `/tasks/flows/${i.aFlow}`]],
      ['deleteTasks', ['DELETE', `/tasks/${i.aTask}/comments/${i.aComment}`]],
      ['deleteTasks', ['DELETE', `/tasks/${i.aTask}/attachments/${i.aAttachment}`]],
      ['members', ['GET', '/workspaces/current/invites']],
      ['members', ['POST', '/workspaces/current/invites', { email: 'novo@teste.com', role: 'viewer' }]],
      ['members', ['GET', `/workspaces/current/members/${o.carla.userId}/permissions`]],
      ['members', ['PUT', `/workspaces/current/members/${o.carla.userId}/permissions`, { overrides: { finance: true } }]],
      ['members', ['PATCH', `/workspaces/current/members/${o.carla.userId}`, { role: 'editor' }]],
      ['page.reports', ['GET', '/tasks/reports?month=2026-10']],
      ['page.reports', ['GET', '/tasks/reports/export.csv?month=2026-10']],
      ['page.audit', ['GET', '/tasks/audit?month=2026-10']],
    ];
    const allowed: string[] = [];
    for (const [key, p] of guarded) {
      const res = await call(o.bruno, p);
      if (res.status !== 403) allowed.push(`[${key}] ${p[0]} ${p[1]} → ${res.status}`);
    }
    expect(allowed, 'funções acessíveis sem a chave').toEqual([]);
    expect(await tenantSnapshot(o.aWs)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------------
// 4. BOPLA: campos de dono, autoria e escritório no corpo das tarefas
// ---------------------------------------------------------------------------------------------------

describe('BOPLA: tarefas não aceitam campos protegidos', () => {
  it('workspaceId, autoria, conclusão e vínculos de série enviados no corpo são descartados', async () => {
    const o = await twoOffices();
    const forged = {
      workspaceId: o.bWs,
      createdBy: o.ana.userId,
      createdByName: 'Ana',
      completedBy: o.ana.userId,
      completedAt: '2026-01-01T00:00:00.000Z',
      recurringTaskId: o.ids.aRecurring,
      occurrenceOrigin: 'registry',
      competence: '2026-10',
      assigneeSource: 'manual',
    };
    const created = ok(await myTask(o.carla, { title: 'Minha', ...forged }));
    const patched = await o.carla.patch(`/tasks/${created.id}`, { title: 'Minha 2', status: 'done', ...forged });
    ok(patched);
    const [row] = await admin().execute<Record<string, unknown>>(
      sql`select workspace_id, created_by, completed_by, completed_at, recurring_task_id, occurrence_origin, competence, status from tasks where id = ${created.id}`,
    );
    expect(row).toMatchObject({
      workspace_id: o.aWs,
      created_by: o.carla.userId,
      completed_by: null,
      completed_at: null,
      recurring_task_id: null,
      occurrence_origin: null,
      competence: null,
      status: 'todo',
    });
  });
});

// ---------------------------------------------------------------------------------------------------
// 5. Defesa em profundidade: escritas dos serviços financeiros sem filtro de escritório
// ---------------------------------------------------------------------------------------------------

describe('Toda escrita filtra pelo escritório (CLAUDE.md; README de 19/11: "filtro de workspace em todo update/delete")', () => {
  // CORRIGIDO 01/12 (era achado baixo): com o RLS desligado (conexão de superusuário), estes UPDATE/DELETE dependem só do
  // RLS — o filtro por `workspace_id` falta no próprio comando (a checagem de dono é feita antes, num SELECT).
  it('os UPDATE/DELETE de contas, categorias, cartões, metas, clientes, honorários e transferências levam workspace_id', async () => {
    const o = await twoOffices();
    const i = o.ids;
    const ws = o.aWs;
    const statements: Statement[] = [];
    const client = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
    const traced = drizzle(client, { schema, casing: 'snake_case', logger: { logQuery: (q, p) => statements.push({ sql: q, params: p }) } });
    const attempt = async (fn: (db: never) => Promise<unknown>) => {
      try {
        await traced.transaction(async (tx) => {
          await fn(tx as never);
          throw new Error('rollback');
        });
      } catch {
        // rolled back on purpose: only the statements matter
      }
    };
    try {
      await attempt((db) => accountsService.updateAccount(db, ws, i.aAccount, { name: 'x', type: 'checking', initialBalance: 0 } as never));
      await attempt((db) => accountsService.deleteAccount(db, ws, i.aAccount2));
      await attempt((db) => categoriesService.updateCategory(db, ws, i.aCategory, { name: 'x' } as never));
      await attempt((db) => categoriesService.deleteCategory(db, ws, i.aCategory));
      await attempt((db) =>
        creditCardsService.updateCreditCard(db, ws, i.aCard, { name: 'x', bank: 'nubank', brand: 'visa', limit: 1, closingDay: 4, dueDay: 11, color: '#152B61', defaultAccountId: null, archived: false } as never),
      );
      await attempt((db) => creditCardsService.deleteCreditCard(db, ws, i.aCard));
      await attempt((db) => goalsService.updateGoal(db, ws, i.aGoal, { name: 'x', targetAmount: 1, deadline: null, icon: 'target', color: '#152B61', accountId: null, notes: null, archived: false } as never));
      await attempt((db) => clientsService.inactivateClient(db, ws, i.aClient, { date: '2026-10-20', reason: 'contract_end', notes: null } as never));
      await attempt((db) => clientsService.reactivateClient(db, ws, i.aClient));
      await attempt((db) => clientsService.updateFee(db, ws, i.aClient, i.aFee, { amount: 1, employeeFee: 0, discountBps: 0 } as never));
      await attempt((db) => clientsService.deleteFee(db, ws, i.aClient, i.aFee));
      await attempt((db) => transfersService.updateTransfer(db, ws, i.aTransfer, { fromAccountId: i.aAccount, toAccountId: i.aAccount2, amount: 2, date: T, paid: true } as never));
      await attempt((db) => transfersService.deleteTransfer(db, ws, i.aTransfer));
    } finally {
      await client.end({ timeout: 5 });
    }
    const writes = statements.filter((s) => /^\s*(update|delete)\b/i.test(s.sql));
    expect(writes.length).toBeGreaterThan(5);
    const unscoped = writes.filter((s) => unscopedReferences(s, ws).length > 0).map((s) => s.sql.replace(/\s+/g, ' ').slice(0, 110));
    expect([...new Set(unscoped)], 'UPDATE/DELETE sem workspace_id').toEqual([]);
  });
});
