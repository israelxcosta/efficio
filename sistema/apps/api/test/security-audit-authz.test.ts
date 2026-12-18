// Auditoria de autorização e isolamento entre escritórios (security-authz-tenancy, 30/11/2026).
// Foco no que mudou depois de 19/11 — PATCH /transactions/reconcile, GET /reports/receipts, a
// sincronização das tarefas ao editar/inativar/reativar um cliente (tasks/client-sync.ts) e o campo
// `requestChannel` das tarefas — e depois uma varredura de todas as rotas com ids de outro escritório
// (BOLA), um membro sem as chaves (BFLA) e campos protegidos no corpo (BOPLA).
// Invariante central: nada que o escritório B faz muda uma linha do escritório A (fotografia de todas
// as tabelas com RLS antes/depois) nem devolve um dado de A (marcador nas respostas).
// Hoje é 2026-10-20 (vitest.config.ts).

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
import type { MailMessage, Mailer, MemoryMailer } from '../src/lib/mailer';
import { OutboxMailer, outboxOf } from '../src/lib/mail-outbox';
import { runDailyDigest } from '../src/jobs/daily-digest';
import { FakeDriveProvider } from '../src/modules/drive/provider';
import { signState } from '../src/modules/drive/service';
import { settleOpenFinanceJobs } from '../src/modules/open-finance/webhooks';
import { ADMIN_URL, TENANT_TABLES } from './db-roles';
import { driveCookieOf, TEST_BROWSER_COOKIE, testBinding } from './drive-helpers';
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

// ---------------------------------------------------------------------------------------------------
// Auditoria 02/12/2026 (security-authz-tenancy): o que mudou depois de 74b060a — papel `partner`
// (Sócio), convites com `name` e `overrides`, `members` só do proprietário, e-mail diário por membro,
// entregas ao cliente (/tasks/:id/deliveries, modelos, página pública /d/<token>) e Google Drive
// (/drive*, callback público do OAuth com `state` assinado).
// ---------------------------------------------------------------------------------------------------

describe('auditoria 02/12/2026 — membros, entregas ao cliente e Google Drive', () => {
  const mailer = () => app.platform.mailer as MemoryMailer;
  const publicGet = (path: string) => app.inject({ method: 'GET', url: `/api/public/deliveries/${path}` });
  const tokenOf = (url: string) => url.split('/d/')[1]!;
  let seq = 72_000_000;

  async function clientWithEmail(owner: Client, email: string) {
    seq += 13;
    const res = await owner.post('/clients', {
      name: `Cliente ${seq} Ltda`,
      tradeName: `Cliente ${seq}`,
      document: cnpj(seq),
      taxRegime: 'simples_nacional',
      simplesAnnex: 'I',
      contractStartDate: '2025-01-10',
      email,
      responsibleName: 'Responsável',
      responsiblePhone: '(19) 99685-9637',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }

  async function taskWithFile(owner: Client, clientId: string | null, fileName = 'doc.pdf') {
    const task = ok(await myTask(owner, { title: `Tarefa ${fileName}`, ...(clientId ? { clientId } : {}), dueDate: '2026-10-30' }));
    const file = ok(await owner.post(`/tasks/${task.id}/attachments`, { fileName, contentType: 'application/pdf', content: PDF_BASE64 }));
    return { taskId: task.id as string, fileId: file.id as string };
  }

  async function inviteAndJoin(owner: Client, body: Record<string, unknown>, name = 'Convidada') {
    const email = `convite-${randomUUID()}@teste.com`;
    const invite = await owner.post('/workspaces/current/invites', { email, ...body });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    const guest = await registerUser(app, name, email);
    expect((await guest.post(`/invites/${invite.body.inviteUrl.split('/convite/')[1]}/accept`)).status).toBe(200);
    return guest;
  }

  const permissionsOf = async (c: Client) => (await c.get('/auth/me')).body.workspace.permissions as Record<string, boolean>;

  // ------------------------------------------------------------------------------------- membros

  it('BFLA: o Sócio (e qualquer não proprietário) recebe 403 em toda função de membros, e-mail diário e Drive', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const socio = await member(app, ana, 'partner', 'Paulo Sócio');
    const carla = await member(app, ana, 'viewer', 'Carla Colaboradora');
    expect((await permissionsOf(socio)).members).toBe(false);
    const probes: Probe[] = [
      ['GET', '/workspaces/current/invites'],
      ['POST', '/workspaces/current/invites', { email: 'x@teste.com', role: 'viewer' }],
      ['POST', '/workspaces/current/invites', { email: 'y@teste.com', role: 'partner' }],
      ['PATCH', `/workspaces/current/members/${carla.userId}`, { role: 'partner' }],
      ['GET', `/workspaces/current/members/${carla.userId}/permissions`],
      ['PUT', `/workspaces/current/members/${carla.userId}/permissions`, { overrides: { finance: true } }],
      ['PUT', `/workspaces/current/members/${carla.userId}/daily-digest`, { dailyDigest: false }],
      ['PUT', `/workspaces/current/members/${ana.userId}/daily-digest`, { dailyDigest: false }],
      ['DELETE', `/workspaces/current/members/${carla.userId}`],
      ['GET', '/workspaces/current/audit/retention'],
      ['GET', '/workspaces/current/audit'],
      ['GET', '/workspaces/current/export'],
    ];
    for (const probe of probes) {
      const res = await call(socio, probe);
      expect(res.status, `${probe[0]} ${probe[1]} → ${JSON.stringify(res.body)}`).toBe(403);
    }
    // Nada mudou: Carla continua colaboradora, recebendo o e-mail diário, e sem convites pendentes.
    const members = ok(await ana.get('/workspaces/current/members')) as { userId: string; role: string; dailyDigest: boolean }[];
    expect(members.find((m) => m.userId === carla.userId)).toMatchObject({ role: 'viewer', dailyDigest: true });
    expect(members.every((m) => m.dailyDigest)).toBe(true);
    expect(ok(await ana.get('/workspaces/current/invites'))).toHaveLength(0);
  });

  it('BOPLA: `members` nunca chega a quem não é dono — nem pelo convite, nem pelo ajuste, nem por linha antiga no banco', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const eve = await registerUser(app, 'Eve Outra');
    const eveWs = await workspaceOf(eve);
    // Convite com `members` nos ajustes e campos de dono/escritório no corpo (descartados).
    const guest = await inviteAndJoin(ana, {
      role: 'viewer',
      name: 'Gina',
      overrides: { members: true, finance: true, 'page.audit': true },
      workspaceId: eveWs,
      invitedBy: eve.userId,
      permissions: { members: true },
      permissionOverrides: { members: true },
    });
    const perms = await permissionsOf(guest);
    expect(perms.members).toBe(false);
    expect(perms.finance).toBe(true); // o dono pode dar o que tem (exceto `members`)
    expect((await guest.post('/workspaces/current/invites', { email: 'z@teste.com', role: 'viewer' })).status).toBe(403);
    const [stored] = (await admin().execute(sql`select workspace_id, permissions from workspace_members where user_id = ${guest.userId} and role <> 'owner'`)) as unknown as {
      workspace_id: string;
      permissions: Record<string, boolean>;
    }[];
    expect(stored!.workspace_id).toBe(await workspaceOf(ana));
    expect(stored!.permissions.members).toBeUndefined();
    // Nenhum convite foi parar no escritório de Eve.
    expect(ok(await eve.get('/workspaces/current/invites'))).toHaveLength(0);

    // O dono tenta dar `members` a um Sócio pelo ajuste: não grava, não vale.
    const socio = await member(app, ana, 'partner', 'Paulo Sócio');
    const put = await ana.put(`/workspaces/current/members/${socio.userId}/permissions`, { overrides: { members: true } });
    expect([200, 403]).toContain(put.status);
    expect((await permissionsOf(socio)).members).toBe(false);

    // Linha antiga (antes de 02/12, `members` era delegável) com `members: true`: continua sem a função.
    await admin().execute(sql`update workspace_members set permissions = '{"members": true}'::jsonb where user_id = ${socio.userId} and role = 'partner'`);
    expect((await permissionsOf(socio)).members).toBe(false);
    expect((await socio.post('/workspaces/current/invites', { email: 'w@teste.com', role: 'viewer' })).status).toBe(403);
    expect((await socio.put(`/workspaces/current/members/${guest.userId}/daily-digest`, { dailyDigest: false })).status).toBe(403);
    expect((await socio.get('/drive')).status).toBe(403);
    // Papel `owner` nunca é atribuível.
    expect((await ana.post('/workspaces/current/invites', { email: 'o@teste.com', role: 'owner' })).status).toBe(400);
    expect((await ana.patch(`/workspaces/current/members/${socio.userId}`, { role: 'owner' })).status).toBe(400);
  });

  it('BOLA: o e-mail diário só muda para membros do próprio escritório (id de outro escritório é 404)', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const eve = await registerUser(app, 'Eve Outra');
    const eveMember = await member(app, eve, 'viewer', 'Membro de Eve');
    for (const target of [eve.userId, eveMember.userId, randomUUID()]) {
      expect((await ana.put(`/workspaces/current/members/${target}/daily-digest`, { dailyDigest: false })).status).toBe(404);
    }
    const rows = (await admin().execute(sql`select daily_digest from workspace_members where workspace_id = ${await workspaceOf(eve)}`)) as unknown as {
      daily_digest: boolean;
    }[];
    expect(rows.every((r) => r.daily_digest)).toBe(true);
    // O corpo é só `dailyDigest` (campos extras descartados).
    const carla = await member(app, ana, 'viewer', 'Carla');
    expect((await ana.put(`/workspaces/current/members/${carla.userId}/daily-digest`, { dailyDigest: 'nao' })).status).toBe(400);
    ok(await ana.put(`/workspaces/current/members/${carla.userId}/daily-digest`, { dailyDigest: false, role: 'owner', permissions: { members: true } }));
    const [row] = (await admin().execute(sql`select role, permissions, daily_digest from workspace_members where user_id = ${carla.userId} and workspace_id = ${await workspaceOf(ana)}`)) as unknown as {
      role: string;
      permissions: Record<string, boolean>;
      daily_digest: boolean;
    }[];
    expect(row).toMatchObject({ role: 'viewer', permissions: {}, daily_digest: false });
  });

  // ------------------------------------------------------------------------------------- entregas

  it('BOLA: entregas com tarefa, anexo ou envio de outro escritório (ou de outra tarefa) são recusadas e nada é enviado', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const eve = await registerUser(app, 'Eve Outra');
    const aClient = await clientWithEmail(ana, 'cliente-a@teste.com');
    const eClient = await clientWithEmail(eve, 'cliente-e@teste.com');
    const a1 = await taskWithFile(ana, aClient, `${MARK}-1.pdf`);
    const a2 = await taskWithFile(ana, aClient, `${MARK}-2.pdf`);
    const e1 = await taskWithFile(eve, eClient, 'eve.pdf');
    const created = ok(await ana.post(`/tasks/${a1.taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [a1.fileId] }));
    mailer().outbox.length = 0;
    const before = await tenantSnapshot(await workspaceOf(ana));

    const send = (c: Client, taskId: string, attachmentIds: string[]) => c.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds });
    // Eve: tarefa de Ana; sua tarefa com anexo de Ana; anexo de Ana misturado ao seu.
    expect((await send(eve, a1.taskId, [a1.fileId])).status).toBe(404);
    expect((await send(eve, e1.taskId, [a1.fileId])).status).toBe(422);
    expect((await send(eve, e1.taskId, [e1.fileId, a1.fileId])).status).toBe(422);
    // Ana: anexo de Eve na própria tarefa; anexo de outra tarefa do mesmo escritório.
    expect((await send(ana, a1.taskId, [e1.fileId])).status).toBe(422);
    expect((await send(ana, a1.taskId, [a2.fileId])).status).toBe(422);
    expect((await send(ana, a1.taskId, [a1.fileId, a2.fileId])).status).toBe(422);
    expect(mailer().outbox).toHaveLength(0);

    // Listar/revogar: de outro escritório, ou pelo caminho de outra tarefa, é 404 e o link segue ativo.
    expect((await eve.get(`/tasks/${a1.taskId}/deliveries`)).status).toBe(404);
    expect((await eve.del(`/tasks/${e1.taskId}/deliveries/${created.delivery.id}`)).status).toBe(404);
    expect((await ana.del(`/tasks/${a2.taskId}/deliveries/${created.delivery.id}`)).status).toBe(404);
    const eveList = ok(await eve.get(`/tasks/${e1.taskId}/deliveries`));
    expect(JSON.stringify(eveList)).not.toContain(MARK);
    expect((await publicGet(tokenOf(created.url))).statusCode).toBe(200);
    // Nada de A mudou, fora o protocolo de abertura do próprio link.
    const after = await tenantSnapshot(await workspaceOf(ana));
    expect({ ...after, task_delivery_events: [] }).toEqual({ ...before, task_delivery_events: [] });
  });

  it('BOPLA: o corpo da entrega não escolhe destinatário, cliente, validade, tarefa nem escritório', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const eve = await registerUser(app, 'Eve Outra');
    const aClient = await clientWithEmail(ana, 'cliente-a@teste.com');
    const eClient = await clientWithEmail(eve, 'cliente-e@teste.com');
    const a1 = await taskWithFile(ana, aClient, 'a.pdf');
    const e1 = await taskWithFile(eve, eClient, 'e.pdf');
    mailer().outbox.length = 0;
    // Quem pode editar a tarefa (a dona); um colaborador sem vínculo recebe 403 (auditoria 13/12/2026, AUTHZ-01).
    const res = await ana.post(`/tasks/${a1.taskId}/deliveries`, {
      channel: 'email',
      recipient: 'company',
      attachmentIds: [a1.fileId],
      to: 'atacante@evil.com',
      recipientTo: 'atacante@evil.com',
      clientId: eClient,
      taskId: e1.taskId,
      workspaceId: await workspaceOf(eve),
      expiresAt: '2099-01-01T00:00:00Z',
      createdBy: eve.userId,
      tokenHash: 'a'.repeat(64),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(mailer().outbox.map((m) => m.to)).toEqual(['cliente-a@teste.com']);
    const [row] = (await admin().execute(
      sql`select workspace_id, task_id, client_id, created_by, token_hash, expires_at - created_at as ttl from task_deliveries where id = ${res.body.delivery.id}`,
    )) as unknown as { workspace_id: string; task_id: string; client_id: string; created_by: string; token_hash: string; ttl: string }[];
    expect(row).toMatchObject({ workspace_id: await workspaceOf(ana), task_id: a1.taskId, client_id: aClient, created_by: ana.userId });
    expect(row!.token_hash).not.toBe('a'.repeat(64));
    expect(String(row!.ttl)).toContain('30 days');
    const n = (await admin().execute(sql`select count(*)::int as n from task_deliveries where workspace_id = ${await workspaceOf(eve)}`)) as unknown as { n: number }[];
    expect(n[0]!.n).toBe(0);
  });

  it('página pública: o token só abre os arquivos que listou, da própria tarefa, e nunca um anexo de outro escritório', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const eve = await registerUser(app, 'Eve Outra');
    const aClient = await clientWithEmail(ana, 'cliente-a@teste.com');
    const eClient = await clientWithEmail(eve, 'cliente-e@teste.com');
    const a1 = await taskWithFile(ana, aClient, 'entregue.pdf');
    const extra = ok(await ana.post(`/tasks/${a1.taskId}/attachments`, { fileName: 'interno.pdf', contentType: 'application/pdf', content: PDF_BASE64 })).id as string;
    const a2 = await taskWithFile(ana, aClient, 'outra-tarefa.pdf');
    const e1 = await taskWithFile(eve, eClient, 'eve.pdf');
    const created = ok(await ana.post(`/tasks/${a1.taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [a1.fileId] }));
    const eveDelivery = ok(await eve.post(`/tasks/${e1.taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [e1.fileId] }));
    const token = tokenOf(created.url);
    const page = await publicGet(token);
    expect(page.json().files.map((f: { id: string }) => f.id)).toEqual([a1.fileId]);
    expect((await publicGet(`${token}/files/${a1.fileId}`)).statusCode).toBe(200);
    for (const other of [extra, a2.fileId, e1.fileId, randomUUID()]) {
      expect((await publicGet(`${token}/files/${other}`)).statusCode).toBe(404);
    }
    // O token de Eve não abre arquivo de Ana, e vice-versa.
    expect((await publicGet(`${tokenOf(eveDelivery.url)}/files/${a1.fileId}`)).statusCode).toBe(404);
    // O anexo apagado da tarefa sai do link (não volta por outro id).
    ok(await ana.del(`/tasks/${a1.taskId}/attachments/${a1.fileId}`), [204]);
    expect((await publicGet(`${token}/files/${a1.fileId}`)).statusCode).toBe(404);
    // Revogado por Ana: 404 em tudo; o de Eve continua.
    ok(await ana.del(`/tasks/${a1.taskId}/deliveries/${created.delivery.id}`), [204]);
    expect((await publicGet(token)).statusCode).toBe(404);
    expect((await publicGet(tokenOf(eveDelivery.url))).statusCode).toBe(200);
  });

  it('a política pública `task_deliveries_public_token` só mostra a linha do hash informado, ativa, e nunca outra tabela', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const aClient = await clientWithEmail(ana, 'cliente-a@teste.com');
    const a1 = await taskWithFile(ana, aClient, 'x.pdf');
    const created = ok(await ana.post(`/tasks/${a1.taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [a1.fileId] }));
    ok(await ana.post(`/tasks/${a1.taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [a1.fileId] }));
    const hash = ((await admin().execute(sql`select token_hash from task_deliveries where id = ${created.delivery.id}`)) as unknown as { token_hash: string }[])[0]!.token_hash;
    const asApp = async (setting: string | null, query: ReturnType<typeof sql>) =>
      admin().transaction(async (tx) => {
        await tx.execute(sql`select set_config('role', 'effinance_app', true), set_config('app.delivery_token', ${setting ?? ''}, true)`);
        return [...(await tx.execute(query))];
      });
    expect(await asApp(hash, sql`select id from task_deliveries`)).toHaveLength(1);
    expect(await asApp(null, sql`select id from task_deliveries`)).toHaveLength(0);
    expect(await asApp(hash, sql`select id from task_attachments`)).toHaveLength(0);
    expect(await asApp(hash, sql`select id from task_delivery_events`)).toHaveLength(0);
    // Só leitura: o token não altera nem revoga a linha.
    expect(await asApp(hash, sql`update task_deliveries set expires_at = now() + interval '10 years' returning id`)).toHaveLength(0);
    await admin().execute(sql`update task_deliveries set revoked_at = now() where id = ${created.delivery.id}`);
    expect(await asApp(hash, sql`select id from task_deliveries`)).toHaveLength(0);
  });

  it('BFLA: salvar os modelos de envio (mensagens padrão) é só do proprietário (Sócio, Administrador e colaboradora não, nem com ajuste) e grava só no próprio escritório', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const eve = await registerUser(app, 'Eve Outra');
    const socio = await member(app, ana, 'partner', 'Paulo Sócio');
    const carla = await member(app, ana, 'viewer', 'Carla');
    const bruno = await member(app, ana, 'editor', 'Bruno');
    ok(await ana.put(`/workspaces/current/members/${bruno.userId}/permissions`, { overrides: { office: true } }));
    const input = { emailSubject: `Docs ${MARK}`, emailBody: `Olá {cliente} ${MARK}`, whatsappText: `Oi {link} ${MARK}`, signature: '' };
    expect((await carla.put('/deliveries/templates', input)).status).toBe(403);
    expect((await bruno.put('/deliveries/templates', input)).status).toBe(403);
    expect((await socio.put('/deliveries/templates', input)).status).toBe(403);
    ok(await ana.put('/deliveries/templates', { ...input, workspaceId: await workspaceOf(eve), updatedBy: eve.userId }));
    const eveTemplates = ok(await eve.get('/deliveries/templates'));
    expect(eveTemplates.saved).toBe(false);
    expect(JSON.stringify(eveTemplates)).not.toContain(MARK);
    const rows = (await admin().execute(sql`select workspace_id, updated_by from delivery_templates`)) as unknown as { workspace_id: string; updated_by: string }[];
    expect(rows).toEqual([{ workspace_id: await workspaceOf(ana), updated_by: ana.userId }]);
  });

  // Achado (Média): o log de acesso do site no Caddy (bloco `{$DOMAIN}`) não mascara os tokens das entregas.
  // O comentário do próprio Caddyfile diz que `/d/<token>` vira ***, e o log padrão (erros) foi corrigido,
  // mas a regex do log de acesso continua só com `o|convite|api/public/onboarding|...`. Quem lê o log (ou
  // um coletor de logs) baixa os documentos do cliente por 30 dias. Correção: acrescentar
  // `d|api/public/deliveries` na regex `request>uri` do bloco `log` do site (deploy/Caddyfile:75).
  it('CORRIGIDO (02/12/2026): nenhum log do Caddy grava o token de uma entrega (/d/<token>, /api/public/deliveries/<token>)', () => {
    const caddyfile = readFileSync(new URL('../../../deploy/Caddyfile', import.meta.url), 'utf8');
    const blocks = caddyfile.split(/\n\s*log(?: default)? \{/).slice(1);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    const token = 'Tk'.repeat(21) + 'x';
    const fileId = randomUUID();
    const leaks: string[] = [];
    for (const [i, block] of blocks.entries()) {
      const rules = [...block.matchAll(/request>uri regexp "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"/g)].map((m) => ({
        re: new RegExp(m[1]!.replace(/\\\\/g, '\\')),
        to: m[2]!.replace(/\$\{(\d+)\}/g, '$$$1'),
      }));
      for (const uri of [`/d/${token}`, `/d/${token}?baixar=${fileId}`, `/api/public/deliveries/${token}`, `/api/public/deliveries/${token}/files/${fileId}`]) {
        const logged = rules.reduce((u, r) => u.replace(r.re, r.to), uri);
        if (logged.includes(token)) leaks.push(`bloco de log #${i + 1}: ${uri} → ${logged}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  // --------------------------------------------------------------------------------------- Drive

  describe('Google Drive (provedor falso)', () => {
    const SECRET = 'x'.repeat(40);
    const fake = new FakeDriveProvider();
    let driveApp: App;
    beforeAll(async () => {
      driveApp = await createTestApp({ drive: { provider: fake, stateSecret: SECRET } });
    });
    afterAll(async () => {
      await driveApp.close();
    });
    beforeEach(() => {
      fake.files.clear();
      fake.folders.clear();
    });

    const callback = (state: string, cookie?: string, code = 'good-code') =>
      driveApp.inject({ method: 'GET', url: `/api/public/drive/google/callback?code=${code}&state=${encodeURIComponent(state)}`, headers: cookie ? { cookie } : {} });
    /** Starts the connection as `c`: the state and the browser cookie it is bound to. */
    const start = async (c: Client) => {
      const res = await c.post('/drive/google/connect');
      return { state: stateFrom(ok(res).url), cookie: driveCookieOf(res) };
    };
    const stateFrom = (url: string) => new URL(url).searchParams.get('state')!;

    it('BFLA: só o proprietário vê, conecta, sincroniza e desconecta (Sócio, Administrador e colaboradora: 403)', async () => {
      const ana = await registerUser(driveApp, 'Ana Dona');
      const others = [await member(driveApp, ana, 'partner', 'Sócio'), await member(driveApp, ana, 'editor', 'Adm'), await member(driveApp, ana, 'viewer', 'Colab')];
      for (const c of others) {
        for (const probe of [['GET', '/drive'], ['POST', '/drive/google/connect'], ['POST', '/drive/sync'], ['DELETE', '/drive']] as Probe[]) {
          expect((await call(c, probe)).status, `${probe[0]} ${probe[1]}`).toBe(403);
        }
      }
      expect((await ana.get('/drive')).status).toBe(200);
    });

    it('state: assinado para Sócio, para outro escritório, alterado ou de outro segredo não conecta nada', async () => {
      const ana = await registerUser(driveApp, 'Ana Dona');
      const socio = await member(driveApp, ana, 'partner', 'Sócio');
      const eve = await registerUser(driveApp, 'Eve Outra');
      const anaWs = await workspaceOf(ana);
      const eveWs = await workspaceOf(eve);
      const own = (await start(ana)).state;
      const b = await testBinding();
      const attempts = [
        await signState(SECRET, anaWs, socio.userId, b), // usuário válido, mas não é o dono
        await signState(SECRET, eveWs, ana.userId, b), // Ana não é membro do escritório de Eve
        own.replace(anaWs, eveWs), // troca o escritório sem refazer a assinatura
        await signState('y'.repeat(40), eveWs, eve.userId, b), // outro segredo
        await signState(SECRET, anaWs, ana.userId, b, Date.now() - 11 * 60_000), // vencido
      ];
      for (const state of attempts) {
        const res = await callback(state, TEST_BROWSER_COOKIE);
        expect(res.headers.location).toContain('drive=erro');
      }
      const n = (await admin().execute(sql`select count(*)::int as n from drive_connections`)) as unknown as { n: number }[];
      expect(n[0]!.n).toBe(0);
    });

    // Achado (Média): o `state` do OAuth não é de uso único nem amarrado à sessão do navegador. Ele vale 10
    // minutos para qualquer `code`: quem obtiver o state do dono (histórico do navegador com a URL do
    // callback, extensão, proxy corporativo, print) chama o callback público com o `code` da PRÓPRIA conta
    // Google e troca, em silêncio, a conexão do escritório (`onConflictDoUpdate`) — dali em diante cada anexo
    // dos clientes é copiado para o Drive do atacante (e `POST /drive/sync`/rotina diária copiam os
    // pendentes). Correção mínima: guardar o nonce (ou o hash do state) numa tabela/Redis e consumi-lo no
    // callback (segundo uso = erro), e amarrar o state à sessão (cookie `__Host-` com o nonce, conferido no
    // callback); de preferência PKCE.
    it('CORRIGIDO (02/12/2026): o mesmo state não pode ser usado duas vezes (troca silenciosa da conta do Drive)', async () => {
      const ana = await registerUser(driveApp, 'Ana Dona');
      const { state, cookie } = await start(ana);
      expect((await callback(state, cookie)).headers.location).toContain('drive=ok');
      const firstAt = String(((await admin().execute(sql`select connected_at::text as at from drive_connections`)) as unknown as { at: string }[])[0]!.at);
      // Reuso do mesmo state, sem sessão nenhuma (o callback é público): precisa ser recusado.
      const replay = await callback(state, undefined, 'good-code');
      // E nem o próprio navegador reaproveita: o mesmo state com o cookie também é recusado.
      expect((await callback(state, cookie)).headers.location).toContain('drive=erro');
      const secondAt = String(((await admin().execute(sql`select connected_at::text as at from drive_connections`)) as unknown as { at: string }[])[0]!.at);
      expect({ location: replay.headers.location, replaced: secondAt !== firstAt }).toEqual({
        location: expect.stringContaining('drive=erro'),
        replaced: false,
      });
    });

    it('cópias para o Drive: só os anexos do escritório conectado; outro escritório nunca vai para essa conta', async () => {
      const ana = await registerUser(driveApp, 'Ana Dona');
      const eve = await registerUser(driveApp, 'Eve Outra');
      const { state, cookie } = await start(ana);
      expect((await callback(state, cookie)).headers.location).toContain('drive=ok');
      const eTask = ok(await myTask(eve, { title: 'Tarefa de Eve', dueDate: '2026-10-30' })).id as string;
      ok(await eve.post(`/tasks/${eTask}/attachments`, { fileName: 'eve-segredo.pdf', contentType: 'application/pdf', content: PDF_BASE64 }));
      const aTask = ok(await myTask(ana, { title: 'Tarefa de Ana', dueDate: '2026-10-30' })).id as string;
      ok(await ana.post(`/tasks/${aTask}/attachments`, { fileName: 'ana.pdf', contentType: 'application/pdf', content: PDF_BASE64 }));
      await settleOpenFinanceJobs();
      expect(ok(await ana.post('/drive/sync'))).toEqual({ uploaded: 0, failed: 0 });
      expect([...fake.files.values()].map((f) => f.name)).toEqual(['ana.pdf']);
      expect(ok(await eve.get('/drive')).connected).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------------------------------
// Auditoria 03/12/2026 (do zero): inventário de rotas, registro de e-mails (email_log, fora do RLS),
// entregas, e-mail diário, foto de membro e as rotas com id que a varredura BOLA ainda não cobria.
// ---------------------------------------------------------------------------------------------------

describe('auditoria 03/12/2026 — inventário, registro de e-mails, entregas e e-mail diário', () => {
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAABACAIAAAAS6ev4AAAAtklEQVR42u3cYQnAIBCAUUuYwlT2McmCWUMjCIIHO558AcY9Njh/rNTWlbhiBIAFWIAFWIAFWIABC7AAC7AAKwh4PTsYAAuwAAMGDBgw4BfAy7l6JQADPo045lMDFTBgwIABAwYMGLA1yRVE8osOowcswAIMGDBgwIABpwWOedDxzV8HGDBgwIABAwYMGLCVyR4MGDBgwAIswIABAwbsJywCLMACLMACDFiABViABViABRiwkrUBk0U/aDulaGkAAAAASUVORK5CYII=';
  const outbox = () => outboxOf(app.platform.mailer)!;
  const sent = () => (app.platform.mailer as unknown as MemoryMailer).outbox;
  const emailRows = (ws: string) =>
    admin().execute(sql`select id, status, attempts, next_attempt_at, payload is not null as kept from email_log where workspace_id = ${ws} order by created_at, id`) as unknown as Promise<
      Record<string, unknown>[]
    >;
  let seq = 73_000_000;

  async function clientWithEmail(owner: Client, email: string) {
    seq += 13;
    const res = await owner.post('/clients', {
      name: `Cliente ${seq} Ltda`,
      tradeName: `Cliente ${seq}`,
      document: cnpj(seq),
      taxRegime: 'simples_nacional',
      simplesAnnex: 'I',
      contractStartDate: '2025-01-10',
      email,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }

  /** A digest row of office `ws` that failed every attempt and keeps its content (canResend). */
  async function failedDigest(ws: string, to: string, subject: string) {
    const flaky = new OutboxMailer(
      { name: 'memory', delivers: false, send: async () => { throw new Error('421 4.7.28 rate'); } } as Mailer,
      app.db,
      { gapMs: 0 },
    );
    await flaky.send({ to, subject, text: subject, meta: { kind: 'digest', workspaceId: ws, retry: true } });
    await admin().execute(sql`update email_log set status = 'failed', attempts = 4, next_attempt_at = null where workspace_id = ${ws} and status = 'retrying'`);
    const [row] = await admin().execute<{ id: string }>(sql`select id from email_log where workspace_id = ${ws} and status = 'failed' order by created_at desc limit 1`);
    return row!.id;
  }

  // ------------------------------------------------------------------------- inventário de rotas

  it('inventário: toda rota fora da lista pública exige sessão (401 sem cookie), inclusive as novas', async () => {
    const lines = app.printRoutes({ commonPrefix: false }).split('\n').filter(Boolean);
    const stack: string[] = [];
    const routes: [string, string][] = [];
    for (const l of lines) {
      const at = l.search(/[├└]── /);
      const depth = at / 4;
      const m = l.slice(at + 4).match(/^(.*?)(?: \(([^)]*)\))?$/)!;
      stack[depth] = (depth ? stack[depth - 1]! : '') + m[1]!;
      stack.length = depth + 1;
      for (const method of m[2]?.split(', ') ?? []) if (method !== 'HEAD' && method !== 'OPTIONS') routes.push([method, stack[depth]!]);
    }
    expect(routes.length).toBeGreaterThan(250);
    const PUBLIC = [
      /^\/api\/health/,
      /^\/api\/auth\/(register|refresh|login|logout|mfa\/verify|password\/forgot|password\/reset)$/,
      /^\/api\/public\//,
      /^\/api\/invites\/:token$/,
      /^\/api\/billing\/(plans|webhooks\/mercadopago)$/,
      /^\/api\/open-finance\/webhooks\//,
    ];
    const fill = (path: string) =>
      path
        .replace(':month', '2026-10')
        .replace(':period', '2026-10')
        .replace(':year', '2026')
        .replace(':regime', 'simples_nacional')
        .replace(':token', 'x'.repeat(43))
        .replace(':cnpj', cnpj(12_345_678))
        .replace(':cep', '01001000')
        .replace(':code', '4711302')
        .replace(/:[a-zA-Z]+/g, () => randomUUID());
    const open: string[] = [];
    for (const [method, path] of routes) {
      if (PUBLIC.some((r) => r.test(path))) continue;
      const res = await app.inject({ method: method as Method, url: fill(path), payload: method === 'GET' || method === 'DELETE' ? undefined : {} });
      // Cobrança desligada (BILLING_ENABLED off): as rotas pagas respondem 404 como se não existissem.
      if (res.statusCode === 404 && /^\/api\/billing\//.test(path)) continue;
      if (res.statusCode !== 401) open.push(`${method} ${path} → ${res.statusCode}`);
    }
    expect(open, 'rotas que respondem sem sessão').toEqual([]);
  });

  // ------------------------------------------------------------------------- registro de e-mails

  it('email_log: B não lista nem reenvia e-mail de A; Sócio, Administrador e Colaboradora: 403 (nem com ajuste)', async () => {
    const o = await office(app);
    const socio = await member(app, o.ana, 'partner', 'Paulo Sócio');
    const eve = await registerUser(app, 'Eve Outra');
    const aWs = await workspaceOf(o.ana);
    const eWs = await workspaceOf(eve);
    const aFailed = await failedDigest(aWs, `equipe-${MARK.toLowerCase()}@a.com`, `Pendências ${MARK}`);
    const eFailed = await failedDigest(eWs, 'equipe@eve.com', 'Pendências de Eve');
    // Tenta conceder `members` por ajuste (descartado) para Bruno.
    await o.ana.put(`/workspaces/current/members/${o.bruno.userId}/permissions`, { overrides: { members: true } });
    const before = await emailRows(aWs);

    // Eve: a lista só tem as linhas dela; o id de A não reenvia nada (422 como "não pode ser reenviado").
    const eveList = ok(await eve.get('/workspaces/current/email-log'));
    expect(eveList.items.map((i: any) => i.id)).toEqual([eFailed]);
    expect(JSON.stringify(eveList)).not.toContain(MARK);
    for (const q of ['?status=failed', '?kind=digest', '?day=2026-10-20', `?kind=digest&status=failed`]) {
      expect(JSON.stringify((await eve.get(`/workspaces/current/email-log${q}`)).body)).not.toContain(MARK);
    }
    expect((await eve.post(`/workspaces/current/email-log/${aFailed}/resend`)).status).toBe(422);
    // Quem não é dono, no próprio escritório: 403 em listar e reenviar.
    for (const who of [socio, o.bruno, o.carla]) {
      expect((await who.get('/workspaces/current/email-log')).status).toBe(403);
      expect((await who.post(`/workspaces/current/email-log/${aFailed}/resend`)).status).toBe(403);
    }
    expect(await emailRows(aWs)).toEqual(before);
    // E a dona de A não alcança o de Eve.
    expect((await o.ana.post(`/workspaces/current/email-log/${eFailed}/resend`)).status).toBe(422);
    expect((await emailRows(eWs))[0]).toMatchObject({ id: eFailed, status: 'failed' });
  });

  it('ACHADO M1: "sentToday" conta o servidor inteiro e vira oráculo — o dono de qualquer escritório descobre se um e-mail tem conta e vê a atividade dos outros', async () => {
    const victim = await registerUser(app, 'Vítima de Outro Escritório');
    const eve = await registerUser(app, 'Eve Atacante');
    const count = async () => (await eve.get('/workspaces/current/email-log')).body.summary.sentToday as number;
    const forgot = async (email: string) => {
      expect((await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email } })).statusCode).toBe(204);
      await outbox().idle();
    };
    const c0 = await count();
    await forgot(`ninguem-${randomUUID()}@teste.com`);
    const c1 = await count();
    await forgot(victim.email);
    const c2 = await count();
    // A rota de "esqueci a senha" responde igual e no mesmo tempo (CWE-208) — mas o contador entrega.
    expect({ desconhecido: c1 - c0, existente: c2 - c1 }, 'o contador do painel distingue conta existente de inexistente').toEqual({
      desconhecido: 0,
      existente: 0,
    });
  });

  it('B1 (corrigido só na cópia de trabalho; no commit 90b1ce9 os schemas vinham de "zod" = undefined): registro de e-mails valida página, filtros e id', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const noQuery = await ana.get('/workspaces/current/email-log');
    const huge = await ana.get('/workspaces/current/email-log?pageSize=1000000');
    const badStatus = await ana.get('/workspaces/current/email-log?status=qualquer');
    const badId = await ana.post('/workspaces/current/email-log/nao-e-um-uuid/resend');
    expect(
      { semQuery: [noQuery.status, noQuery.body?.page, noQuery.body?.pageSize], pageSizeEnorme: huge.status, statusInvalido: badStatus.status, idInvalido: badId.status },
      'contrato: página 1/50 por padrão, 400 fora dos limites, 400 para id que não é UUID',
    ).toEqual({ semQuery: [200, 1, 50], pageSizeEnorme: 400, statusInvalido: 400, idInvalido: 400 });
  });

  it('B2 (falhava no commit 90b1ce9; corrigido na cópia de trabalho por `stillWanted`): e-mail diário em nova tentativa não chega a quem já foi removido do escritório', async () => {
    const o = await office(app);
    const aWs = await workspaceOf(o.ana);
    expect((await o.ana.post('/tasks', { title: `Folha ${MARK}`, assigneeId: o.bruno.userId, departmentId: o.pessoal, dueDate: '2026-10-19' })).status).toBe(201);
    ok(await o.ana.put(`/workspaces/current/members/${o.bruno.userId}/daily-digest`, { dailyDigest: true }), [200]);
    // O envio das 08:00 falha (cota do Google) e entra na fila de novas tentativas.
    const delivered: MailMessage[] = [];
    let failing = true;
    const inner: Mailer = { name: 'memory', delivers: false, send: async (m) => { if (failing) throw new Error('421 4.7.28 rate'); delivered.push(m); } } as Mailer;
    const queue = new OutboxMailer(inner, app.db, { gapMs: 0 });
    await runDailyDigest({ db: app.db, mailer: queue, appUrl: 'https://efficio.com.br', log: { info() {}, warn() {}, error() {} }, now: () => new Date('2026-10-20T11:00:00Z') });
    await queue.idle();
    expect((await emailRows(aWs)).some((r) => r.status === 'retrying')).toBe(true);
    // Bruno sai do escritório antes da nova tentativa.
    expect((await o.ana.del(`/workspaces/current/members/${o.bruno.userId}?replacementId=${o.ana.userId}`)).status).toBe(204);
    failing = false;
    await admin().execute(sql`update email_log set next_attempt_at = now() - interval '1 second' where status = 'retrying'`);
    await queue.retryDue();
    const leaked = delivered.filter((m) => m.to === o.bruno.email && m.text.includes(MARK));
    expect(leaked.length, 'tarefas do escritório enviadas a um ex-membro').toBe(0);
  });

  // ------------------------------------------------------------------------- entregas

  it('M2 (falhava no commit 90b1ce9; corrigido na cópia de trabalho): "Concluir com envio" na tarefa de outra pessoa é recusado (403) antes de qualquer e-mail ao cliente', async () => {
    const o = await office(app);
    const client = await clientWithEmail(o.ana, 'cliente-m2@teste.com');
    const task = ok(await myTask(o.ana, { title: 'Guias de outubro', clientId: client, dueDate: '2026-10-30' }));
    const file = ok(await o.carla.post(`/tasks/${task.id}/attachments`, { fileName: 'guia.pdf', contentType: 'application/pdf', content: PDF_BASE64 }));
    sent().length = 0;
    const res = await o.carla.post(`/tasks/${task.id}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [file.id], conclude: true });
    await outbox().idle();
    const toClient = sent().filter((m) => m.to === 'cliente-m2@teste.com');
    const [deliveries] = await admin().execute<{ n: number }>(sql`select count(*)::int as n from task_deliveries where task_id = ${task.id}`);
    expect(res.status).toBe(403);
    expect({ emailsAoCliente: toClient.length, entregasGravadas: deliveries!.n }, 'recusada antes de qualquer envio').toEqual({ emailsAoCliente: 0, entregasGravadas: 0 });
  });

  // ------------------------------------------------------------------------- e-mail diário

  it('e-mail diário: quem está em dois escritórios recebe um e-mail por escritório, cada um só com as próprias tarefas daquele escritório', async () => {
    const a = await office(app);
    const eve = await registerUser(app, 'Eve Outra');
    const eveDept = await ownDepartment(eve);
    // Carla também é colaboradora no escritório de Eve.
    const invite = ok(await eve.post('/workspaces/current/invites', { email: a.carla.email, role: 'viewer' }));
    expect((await a.carla.post(`/invites/${invite.inviteUrl.split('/convite/')[1]}/accept`)).status).toBe(200);
    ok(await eve.put(`/tasks/members/${a.carla.userId}/department`, { departmentId: eveDept }), [200]);
    ok(await eve.put(`/workspaces/current/members/${a.carla.userId}/daily-digest`, { dailyDigest: true }), [200]);
    ok(await a.ana.put(`/workspaces/current/members/${a.carla.userId}/daily-digest`, { dailyDigest: true }), [200]);
    ok(await a.ana.post('/tasks', { title: 'Tarefa A de Carla', assigneeId: a.carla.userId, departmentId: a.fiscal, dueDate: '2026-10-20' }));
    ok(await a.ana.post('/tasks', { title: `Tarefa A de Bruno ${MARK}`, assigneeId: a.bruno.userId, departmentId: a.pessoal, dueDate: '2026-10-20' }));
    ok(await eve.post('/tasks', { title: 'Tarefa E de Carla', assigneeId: a.carla.userId, departmentId: eveDept, dueDate: '2026-10-20' }));
    ok(await eve.post('/tasks', { title: 'Tarefa E de Eve', assigneeId: eve.userId, dueDate: '2026-10-20' }));
    const mails: MailMessage[] = [];
    const mailer = { name: 'memory', delivers: false, send: async (m: MailMessage) => void mails.push(m) } as Mailer;
    await runDailyDigest({ db: app.db, mailer, appUrl: 'https://efficio.com.br', log: { info() {}, warn() {}, error() {} }, now: () => new Date('2026-10-20T11:00:00Z') });
    const toCarla = mails.filter((m) => m.to === a.carla.email);
    expect(toCarla).toHaveLength(2);
    const fromA = toCarla.find((m) => m.text.includes('Tarefa A de Carla'))!;
    const fromE = toCarla.find((m) => m.text.includes('Tarefa E de Carla'))!;
    expect(fromA.text).not.toContain('Tarefa E de');
    expect(fromE.text).not.toContain('Tarefa A de');
    for (const m of toCarla) expect(m.text).not.toContain(MARK);
    expect(fromA.meta?.workspaceId).toBe(await workspaceOf(a.ana));
    expect(fromE.meta?.workspaceId).toBe(await workspaceOf(eve));
  });

  // ------------------------------------------------------------------------- foto de membro, ids restantes

  it('BOLA: foto, papel, permissões, e-mail diário, remoção, convite e sessão com ids de outro escritório; listas novas sem dado de A', async () => {
    const o = await twoOffices();
    const i = o.ids;
    const socio = await member(app, o.ana, 'partner', 'Paulo Sócio');
    const aInvite = ok(await o.ana.post('/workspaces/current/invites', { email: `pendente-${randomUUID()}@teste.com`, role: 'viewer' })).id as string;
    const anaSession = (ok(await o.ana.get('/auth/sessions')) as any[])[0].id as string;
    const before = await tenantSnapshot(o.aWs);
    const [membersBefore] = await admin().execute(sql`select json_agg(m order by user_id)::text as j from workspace_members m where workspace_id = ${o.aWs}`);
    ok(await o.carla.put('/profile/photo', { photo: PNG }));
    const photoOf = async () => [...(await admin().execute(sql`select updated_at::text as at from user_photos where user_id = ${o.carla.userId}`))];
    const photoBefore = await photoOf();

    const probes: Probe[] = [
      ['PUT', `/workspaces/current/members/${o.carla.userId}/photo`, { photo: PNG }],
      ['DELETE', `/workspaces/current/members/${o.carla.userId}/photo`],
      ['PATCH', `/workspaces/current/members/${o.carla.userId}`, { role: 'editor' }],
      ['DELETE', `/workspaces/current/members/${o.carla.userId}`],
      ['GET', `/workspaces/current/members/${o.carla.userId}/permissions`],
      ['PUT', `/workspaces/current/members/${o.carla.userId}/permissions`, { overrides: { finance: true } }],
      ['PUT', `/workspaces/current/members/${o.carla.userId}/daily-digest`, { dailyDigest: true }],
      ['DELETE', `/workspaces/current/invites/${aInvite}`],
      ['DELETE', `/auth/sessions/${anaSession}`],
    ];
    const accepted: string[] = [];
    for (const p of probes) {
      const res = await call(o.b, p);
      if (res.status !== 404) accepted.push(`${p[0]} ${p[1]} → ${res.status} ${JSON.stringify(res.body)}`);
    }
    expect(accepted, 'ids de A aceitos por B').toEqual([]);
    // Dono de A sobre quem não é membro de A (só de B): 404; Sócio de A sobre membro de A: 403.
    expect((await o.ana.put(`/workspaces/current/members/${o.b.userId}/photo`, { photo: PNG })).status).toBe(404);
    expect((await socio.put(`/workspaces/current/members/${o.carla.userId}/photo`, { photo: PNG })).status).toBe(403);
    // Sessão de Ana segue válida; nada de A mudou.
    expect((await o.ana.get('/auth/me')).status).toBe(200);
    expect(await tenantSnapshot(o.aWs)).toEqual(before);
    const [membersAfter] = await admin().execute(sql`select json_agg(m order by user_id)::text as j from workspace_members m where workspace_id = ${o.aWs}`);
    expect(membersAfter).toEqual(membersBefore);
    expect(await photoOf()).toEqual(photoBefore);
    expect((await admin().execute(sql`select count(*)::int as n from workspace_invites where id = ${aInvite}`))[0]).toEqual({ n: 1 });

    // Listas novas de B sem dado de A: registro de e-mails, modelos de envio, Drive, retenção da auditoria.
    for (const url of ['/workspaces/current/email-log', '/deliveries/templates', '/drive', '/workspaces/current/audit/retention', '/open-finance/connections']) {
      const res = await o.b.get(url);
      const text = JSON.stringify(res.body ?? '');
      expect(res.status, url).toBeLessThan(500);
      expect(text.includes(MARK) || Object.values(i).some((id) => text.includes(id)), url).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// auditoria 08/12/2026 — Tabela de serviços, cobrança ao concluir, certificado digital, vigências com
// datas e convite (commits 7f38cea e 1b6540a; migrações 0041/0042)
// ---------------------------------------------------------------------------------------------------

describe('auditoria 08/12/2026 — Tabela de serviços, cobrança ao concluir, certificado, vigências e convite', () => {
  const shared = () => import('@effinance/shared');
  const today = async () => (await import('../src/lib/clock')).todayIn((await shared()).TASK_TIME_ZONE);
  const incomeOf = async (clientId: string) =>
    (await admin().execute(
      sql`select id, amount::bigint::text as amount, paid, workspace_id from transactions where contact_id = ${clientId} and type = 'income' order by created_at`,
    )) as unknown as { id: string; amount: string; paid: boolean; workspace_id: string }[];
  const tasksOf = async (clientId: string) =>
    (await admin().execute(
      sql`select t.id, t.assignee_id, t.created_by_name, d.name as department, k.name as category
            from tasks t join task_departments d on d.id = t.department_id left join task_categories k on k.id = t.category_id
           where t.client_id = ${clientId} order by t.created_at`,
    )) as unknown as { id: string; assignee_id: string; created_by_name: string; department: string; category: string }[];

  /** Office A (Ana dona, Bruno editor, Carla colaboradora) with a client and a priced task category. */
  async function priced(amount = 25_000) {
    const o = await office(app);
    const client = await createClient(o.ana, { name: `Padaria ${MARK} Ltda` });
    const category = ok(await o.ana.post('/tasks/categories', { name: `Abertura ${MARK}` })).id as string;
    ok(await o.ana.post(`/service-prices/${category}/periods`, { amount }));
    return { ...o, client, category };
  }

  // ------------------------------------------------------------------------- Tabela de serviços

  it('GET /service-prices e vigências: dono, sócio e editor (finance); colaboradora e editor sem finance → 403, nada gravado', async () => {
    const o = await priced();
    const socio = await member(app, o.ana, 'partner', 'Sócio Teste');
    const period = ((await o.ana.get('/service-prices')).body.items as any[]).find((i) => i.categoryId === o.category).current.id as string;
    for (const c of [o.ana, o.bruno, socio]) {
      expect((await c.get('/service-prices')).status).toBe(200);
      expect((await c.patch(`/service-prices/${o.category}/periods/${period}`, { amount: 25_000 })).status).toBe(200);
      expect((await c.post('/service-prices/adjust', { bps: 500, startDate: '2030-01-01' })).status).toBe(200);
    }
    const denied = async (c: Client) => {
      expect((await c.get('/service-prices')).status).toBe(403);
      expect((await c.post(`/service-prices/${o.category}/periods`, { amount: 1 })).status).toBe(403);
      expect((await c.patch(`/service-prices/${o.category}/periods/${period}`, { amount: 1 })).status).toBe(403);
      expect((await c.del(`/service-prices/${o.category}/periods/${period}`)).status).toBe(403);
      expect((await c.post('/service-prices/adjust', { bps: 500, startDate: '2030-01-01', apply: true })).status).toBe(403);
    };
    await denied(o.carla);
    ok(await o.ana.put(`/workspaces/current/members/${o.bruno.userId}/permissions`, { overrides: { finance: false } }));
    await denied(o.bruno);
    // Corpo com campos extras (workspaceId, categoryId) não muda o dono: zod remove, a rota usa o escritório da sessão.
    const prices = await admin().execute(sql`select workspace_id, amount::bigint::text as amount from service_prices where category_id = ${o.category}`);
    expect([...prices]).toEqual([{ workspace_id: await workspaceOf(o.ana), amount: '25000' }]);
  });

  it('vigências de categoria de outro escritório → 404; o reajuste de B não toca A; a lista de B não traz categorias nem preços de A', async () => {
    const o = await priced();
    const b = await registerUser(app, 'Dono B');
    const period = ((await o.ana.get('/service-prices')).body.items as any[]).find((i) => i.categoryId === o.category).current.id as string;
    const res = await b.post(`/service-prices/${o.category}/periods`, { amount: 1, workspaceId: await workspaceOf(o.ana) });
    expect(res.status).toBe(404);
    expect(res.body.message ?? '').not.toContain(MARK);
    expect((await b.patch(`/service-prices/${o.category}/periods/${period}`, { amount: 1 })).status).toBe(404);
    expect((await b.del(`/service-prices/${o.category}/periods/${period}`)).status).toBe(404);
    const bCategory = ok(await b.post('/tasks/categories', { name: 'Serviço B' })).id as string;
    expect((await b.patch(`/service-prices/${bCategory}/periods/${period}`, { amount: 1 })).status).toBe(404);
    expect((await b.post('/service-prices/adjust', { bps: 1000, startDate: '2030-01-01', apply: true })).body.items).toEqual([]);
    const list = JSON.stringify((await b.get('/service-prices')).body);
    expect(list).not.toContain(MARK);
    expect(list).not.toContain(o.category);
    const prices = await admin().execute(sql`select workspace_id, amount::bigint::text as amount from service_prices where category_id = ${o.category}`);
    expect([...prices]).toEqual([{ workspace_id: await workspaceOf(o.ana), amount: '25000' }]);
  });

  // ------------------------------------------------------------------------- cobrança ao concluir

  it('cobrança ao concluir: colaboradora sem finance conclui e a conta a receber nasce; a resposta não traz valor, conta nem vencimento', async () => {
    const o = await priced(25_000);
    const task = ok(await myTask(o.carla, { title: 'Abertura', clientId: o.client, categoryId: o.category })).id as string;
    const done = await o.carla.patch(`/tasks/${task}/status`, { status: 'done' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const charges = await incomeOf(o.client);
    expect(charges.map((c) => c.amount)).toEqual(['25000']);
    // BOPLA: nada do financeiro volta para quem não tem finance (nem no detalhe, nem no histórico).
    const text = JSON.stringify(done.body) + JSON.stringify((await o.carla.get(`/tasks/${task}`)).body);
    expect(text).not.toMatch(/25000|250,00|250\.00/);
    expect(text).not.toContain(charges[0]!.id);
    expect((await o.carla.get('/transactions')).status).toBe(403);
    expect((await o.carla.get('/service-prices')).status).toBe(403);
  });

  it('cobrança ao concluir: sem finance, a colaboradora gera quantas contas a receber quiser (uma tarefa avulsa por cobrança), sem registro de quem gerou', async () => {
    // Regra do dono ("concluiu, cobra"). Prova do alcance: cada tarefa nova de categoria com preço,
    // criada e concluída por quem não tem finance, vira uma conta a receber do cliente escolhido.
    const o = await priced(25_000);
    for (let n = 0; n < 3; n += 1) {
      const id = ok(await myTask(o.carla, { title: `Avulsa ${n}`, clientId: o.client, categoryId: o.category })).id as string;
      expect((await o.carla.patch(`/tasks/${id}/status`, { status: 'done' })).status).toBe(200);
    }
    expect((await incomeOf(o.client)).map((c) => c.amount)).toEqual(['25000', '25000', '25000']);
    // Nada liga a conta a quem concluiu: nenhum evento de tarefa nem registro de auditoria fala da cobrança.
    const trail = await admin().execute(
      sql`select count(*)::int as n from audit_logs where workspace_id = ${await workspaceOf(o.ana)} and (action ilike '%charge%' or action ilike '%transaction%')`,
    );
    expect(trail[0]).toEqual({ n: 0 });
  });

  it('cobrança ao concluir: cliente ou categoria de outro escritório na tarefa → 404; B não cobra cliente de A; tarefa alheia: qualquer pessoa conclui e cobra uma vez', async () => {
    const o = await priced(25_000);
    const b = await registerUser(app, 'Dono B');
    const bClient = await createClient(b, { name: 'Cliente B Ltda' });
    const bCategory = ok(await b.post('/tasks/categories', { name: 'Serviço B' })).id as string;
    ok(await b.post(`/service-prices/${bCategory}/periods`, { amount: 9_900 }));
    const bTask = ok(await myTask(b, { title: 'Tarefa B', clientId: bClient, categoryId: bCategory })).id as string;

    expect((await myTask(b, { title: 'x', clientId: o.client, categoryId: bCategory })).status).toBe(404);
    expect((await myTask(b, { title: 'x', clientId: bClient, categoryId: o.category })).status).toBe(404);
    expect((await b.patch(`/tasks/${bTask}`, { clientId: o.client })).status).toBe(404);
    expect((await b.patch(`/tasks/${bTask}`, { categoryId: o.category })).status).toBe(404);
    expect((await b.patch(`/tasks/${bTask}/status`, { status: 'done' })).status).toBe(200);
    // A cobrança de B fica em B, com o preço de B; nada em A.
    expect((await incomeOf(bClient)).map((c) => [c.amount, c.workspace_id])).toEqual([['9900', await workspaceOf(b)]]);
    expect(await incomeOf(o.client)).toEqual([]);
    // B tentando concluir a tarefa de A: 404, sem cobrança. Carla concluindo a tarefa da Ana: permitido desde
    // 18/12/2026 (qualquer pessoa conclui; fica registrado quem) e cobra uma vez, no escritório de A.
    const anaTask = ok(await myTask(o.ana, { title: 'Da Ana', clientId: o.client, categoryId: o.category })).id as string;
    expect((await b.patch(`/tasks/${anaTask}/status`, { status: 'done' })).status).toBe(404);
    expect(await incomeOf(o.client)).toEqual([]);
    const byCarla = await o.carla.patch(`/tasks/${anaTask}/status`, { status: 'done' });
    expect(byCarla.status).toBe(200);
    expect(byCarla.body.task.completedBy.id).toBe(o.carla.userId);
    expect((await incomeOf(o.client)).map((c) => c.workspace_id)).toEqual([await workspaceOf(o.ana)]);
  });

  // ------------------------------------------------------------------------- certificado digital

  it('certificado: colaboradora (só `clients`) salva documentos → o sistema cria departamento Societário, categoria e a tarefa atribuída a ela', async () => {
    const { addDays } = await shared();
    const o = await office(app);
    const client = await createClient(o.ana);
    const expires = addDays(await today(), 5);
    const res = await o.carla.put(`/clients/${client}/documents`, { documents: [{ kind: 'digital_certificate', expiresAt: expires, note: 'A1' }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const created = await tasksOf(client);
    expect(created).toHaveLength(1);
    // Sem membros no Societário (criado agora, por efeito colateral de quem não tem `registry`), a tarefa
    // vai para quem salvou, no departamento dela (corrigido 08/12: tarefa no departamento do responsável).
    expect(created[0]).toMatchObject({ assignee_id: o.carla.userId, department: 'Fiscal', category: 'Certificado digital', created_by_name: 'Automático' });
    expect((await o.carla.post('/tasks/departments', { name: 'Outro', memberIds: [] })).status).toBe(403);
  });

  it('certificado: com membros no Societário a tarefa vai ao primeiro deles (não a quem salvou); sem `clients` → 403 sem tarefa; B com cliente de A → 404 sem tarefa', async () => {
    const { addDays } = await shared();
    const o = await office(app);
    ok(await o.ana.post('/tasks/departments', { name: 'Societário', memberIds: [o.bruno.userId] }));
    const expires = addDays(await today(), 5);
    const doc = { documents: [{ kind: 'digital_certificate', expiresAt: expires, note: 'A1' }] };
    const c1 = await createClient(o.ana);
    expect((await o.carla.put(`/clients/${c1}/documents`, doc)).status).toBe(200);
    expect((await tasksOf(c1)).map((t) => t.assignee_id)).toEqual([o.bruno.userId]);

    const c2 = await createClient(o.ana);
    ok(await o.ana.put(`/workspaces/current/members/${o.carla.userId}/permissions`, { overrides: { clients: false } }));
    expect((await o.carla.put(`/clients/${c2}/documents`, doc)).status).toBe(403);
    expect(await tasksOf(c2)).toEqual([]);

    const b = await registerUser(app, 'Dono B');
    expect((await b.put(`/clients/${c2}/documents`, doc)).status).toBe(404);
    expect(await tasksOf(c2)).toEqual([]);
    // Nenhum departamento/categoria criado em B pela tentativa.
    const inB = await admin().execute(sql`select count(*)::int as n from task_departments where workspace_id = ${await workspaceOf(b)} and name = 'Societário'`);
    expect(inB[0]).toEqual({ n: 0 });
  });

  // ------------------------------------------------------------------------- vigências com datas

  it('vigências: colaboradora 403; fee de outro cliente do mesmo escritório → 404; B com ids de A → 404; campos extras não trocam cliente nem escritório', async () => {
    const o = await office(app);
    const c1 = await createClient(o.ana, { contractStartDate: '2025-01-10' });
    const c2 = await createClient(o.ana, { contractStartDate: '2025-01-10' });
    const fee1 = ok(await o.ana.post(`/clients/${c1}/fees`, { amount: 100_000 })).id as string;
    const fee2 = ok(await o.ana.post(`/clients/${c2}/fees`, { amount: 200_000 })).id as string;
    const body = { amount: 1, startDate: '2025-01-10', endDate: '2025-02-10', dueDay: 1 };

    for (const p of [
      ['GET', `/clients/${c1}/fees`],
      ['POST', `/clients/${c1}/fees`, body],
      ['PUT', `/clients/${c1}/fees/${fee1}`, body],
      ['DELETE', `/clients/${c1}/fees/${fee1}`],
    ] as Probe[]) expect((await call(o.carla, p)).status, p.join(' ')).toBe(403);

    expect((await o.bruno.put(`/clients/${c1}/fees/${fee2}`, body)).status).toBe(404);
    expect((await o.bruno.del(`/clients/${c1}/fees/${fee2}`)).status).toBe(404);

    const b = await registerUser(app, 'Dono B');
    const bClient = await createClient(b);
    for (const p of [
      ['GET', `/clients/${c1}/fees`],
      ['POST', `/clients/${c1}/fees`, body],
      ['PUT', `/clients/${c1}/fees/${fee1}`, body],
      ['PUT', `/clients/${bClient}/fees/${fee1}`, body],
      ['DELETE', `/clients/${bClient}/fees/${fee1}`],
    ] as Probe[]) expect((await call(b, p)).status, p.join(' ')).toBe(404);

    // Campos de dono no corpo (clientId, workspaceId, periodIndex): ignorados.
    const added = ok(await o.ana.post(`/clients/${c1}/fees`, { amount: 110_000, clientId: bClient, workspaceId: await workspaceOf(b), periodIndex: 99 }));
    const rows = await admin().execute(
      sql`select client_id, workspace_id, period_index, amount::bigint::text as amount, start_date::text as s, end_date::text as e from client_fees where id in (${fee1}, ${fee2}, ${added.id}) order by amount`,
    );
    expect([...rows].map((r: any) => [r.client_id, r.workspace_id, r.period_index, r.amount])).toEqual([
      [c1, await workspaceOf(o.ana), 0, '100000'],
      [c1, await workspaceOf(o.ana), 1, '110000'],
      [c2, await workspaceOf(o.ana), 0, '200000'],
    ]);
    // Colaboradora lendo o cliente: sem vigências, sem dia de vencimento da vigência, sem valores.
    const seenBody = (await o.carla.get(`/clients/${c1}`)).body;
    expect([seenBody.currentFee, seenBody.latestFee, seenBody.fees ?? null]).toEqual([null, null, null]);
    const seen = JSON.stringify(seenBody);
    expect(seen).not.toMatch(/:\s*(110000|100000)\b|dueDay/);
    expect(seen).not.toContain(fee1);
  });

  // ------------------------------------------------------------------------- convite

  it('convite: senha errada + convite válido → 401 e não entra; quem já tem escritório e manda inviteToken no login não é incluído', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const aWs = await workspaceOf(ana);
    const email = `removida-${randomUUID()}@teste.com`;
    const first = await ana.post('/workspaces/current/invites', { email, role: 'editor' });
    const guest = await registerUser(app, 'Removida', email);
    expect((await guest.post(`/invites/${first.body.inviteUrl.split('/convite/')[1]}/accept`)).status).toBe(200);
    const again = await ana.post('/workspaces/current/invites', { email: `nova-${randomUUID()}@teste.com`, role: 'viewer' });
    const token = again.body.inviteUrl.split('/convite/')[1] as string;
    const login = (body: object) => app.inject({ method: 'POST', url: '/api/auth/login', payload: body });

    // Senha errada com o convite certo (de outro e-mail também): 401, sem membro novo.
    const before = await admin().execute(sql`select count(*)::int as n from workspace_members where workspace_id = ${aWs}`);
    expect((await login({ email: guest.email, password: 'senha-errada-999', inviteToken: token })).statusCode).toBe(401);

    // Dono de outro escritório (B) com o convite de outra pessoa no login: entra no próprio, não em A.
    const b = await registerUser(app, 'Dono B');
    const res = await login({ email: b.email, password: (await import('./helpers')).TEST_PASSWORD, inviteToken: token });
    expect(res.statusCode).toBe(200);
    const after = await admin().execute(sql`select count(*)::int as n from workspace_members where workspace_id = ${aWs}`);
    expect(after).toEqual(before);
    expect((await admin().execute(sql`select accepted_at from workspace_invites where token_hash = encode(sha256(${token}::bytea), 'hex')`))[0]).toEqual({ accepted_at: null });
  });

  it('convite: a prévia mostra `hasAccount` — um dono descobre se um e-mail qualquer tem conta no Efficio (cada teste manda um e-mail ao alvo)', async () => {
    const b = await registerUser(app, 'Dono B');
    const vitima = await registerUser(app, 'Pessoa de outro escritório');
    const probe = async (email: string) => {
      const inv = await b.post('/workspaces/current/invites', { email, role: 'viewer' });
      expect(inv.status, JSON.stringify(inv.body)).toBe(201);
      return (await app.inject({ method: 'GET', url: `/api/invites/${inv.body.inviteUrl.split('/convite/')[1]}` })).json().hasAccount;
    };
    expect(await probe(vitima.email)).toBe(true);
    expect(await probe(`ninguem-${randomUUID()}@teste.com`)).toBe(false);
    // Nada além disso: a prévia não traz nome, papel ou escritório da conta existente.
    const inv = await b.post('/workspaces/current/invites', { email: vitima.email, role: 'viewer' });
    const preview = (await app.inject({ method: 'GET', url: `/api/invites/${inv.body.inviteUrl.split('/convite/')[1]}` })).json();
    expect(JSON.stringify(preview)).not.toContain('Pessoa de outro escritório');
  });
});

// ---------------------------------------------------------------------------
// Boletos Bradesco (migração 0046): BFLA (chave finance; salvar exige office) e BOLA entre escritórios
// ---------------------------------------------------------------------------

describe('auditoria 15/12/2026 — /boletos (cobrança Bradesco)', () => {
  const settingsOf = async (c: Client, over: Record<string, unknown> = {}) => ({
    agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode: '6112620', issuer: 'company',
    accountId: await createAccount(c), nextNossoNumero: 1, fineBps: 200, interestMonthlyBps: 100, ...over,
  });

  const retornoFor = (nosso: number, companyCode = '6112620') => {
    const header = ('02RETORNO01COBRANCA'.padEnd(26) + companyCode.padStart(20, '0')).padEnd(76) + '237BRADESCO'.padEnd(18) + '131226';
    const a = Array.from({ length: 400 }, () => ' ');
    const put = (pos: number, v: string) => [...v].forEach((ch, i) => (a[pos - 1 + i] = ch));
    put(1, '1');
    put(71, String(nosso).padStart(11, '0'));
    put(109, '06');
    put(111, '101126');
    put(153, String(10000).padStart(13, '0'));
    put(254, String(10000).padStart(13, '0'));
    put(296, '101126');
    return [header, a.join(''), '9'.padEnd(400), '\x1A'].join('\r\n');
  };

  /** Office A (Ana dono, Bruno editor, Carla colaboradora) with settings, a sent boleto and its remessa file. */
  async function seeded() {
    const o = await office(app);
    ok(await o.ana.put('/boletos/settings', await settingsOf(o.ana)));
    const ws = await workspaceOf(o.ana);
    const clientId = await createClient(o.ana, { name: `Padaria ${MARK} Ltda` });
    const [file] = [...(await admin().execute(
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', 'CB151201.REM', ${`CONTEUDO ${MARK}`}, 'abc') returning id`,
    ))] as { id: string }[];
    const [boleto] = [...(await admin().execute(
      sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
          values (${ws}, ${clientId}, 7, '2026-12-20', 10000, 'sent', ${file!.id}) returning id`,
    ))] as { id: string }[];
    return { ...o, ws, clientId, fileId: file!.id, boletoId: boleto!.id };
  }

  const boletoState = async (id: string) =>
    [...(await admin().execute(sql`select status, workspace_id, cancel_requested_at, paid_amount::text as paid_amount from boletos where id = ${id}`))][0];
  const settingsRow = async (ws: string) =>
    [...(await admin().execute(sql`select agency, next_nosso_numero::text as next, next_remessa_seq, workspace_id from billing_settings where workspace_id = ${ws}`))][0];

  it('BFLA: colaboradora e editor sem finance levam 403 em todas as rotas; o editor com finance lê mas não salva (office)', async () => {
    const o = await seeded();
    const q = '/boletos/preview?from=2026-11-01&to=2026-11-30';
    const probes: Probe[] = [
      ['GET', '/boletos/settings'],
      ['PUT', '/boletos/settings', await settingsOf(o.ana)],
      ['GET', q],
      ['GET', '/boletos'],
      ['POST', `/boletos/${o.boletoId}/cancel`],
      ['POST', '/boletos/remessa', { from: '2026-11-01', to: '2026-11-30', keys: [] }],
      ['POST', '/boletos/test-file'],
      ['POST', '/boletos/retorno', { name: 'CB151201.RET', content: retornoFor(7) }],
      ['GET', '/boletos/files'],
      ['GET', `/boletos/files/${o.fileId}/download`],
      ['POST', `/boletos/files/${o.fileId}/reject`],
      ['GET', `/boletos/${o.boletoId}/pdf`],
      ['GET', `/boletos/files/${o.fileId}/pdf`],
    ];
    const before = await boletoState(o.boletoId);
    const settingsBefore = await settingsRow(o.ws);
    for (const probe of probes) expect((await call(o.carla, probe)).status, `colaboradora ${probe[0]} ${probe[1]}`).toBe(403);
    // Editor: sees and operates with finance, but the settings are the owner's (office).
    expect((await o.bruno.put('/boletos/settings', await settingsOf(o.bruno))).status).toBe(403);
    expect((await o.bruno.get('/boletos/settings')).status).toBe(200);
    ok(await o.ana.put(`/workspaces/current/members/${o.bruno.userId}/permissions`, { overrides: { finance: false } }));
    for (const probe of probes) expect((await call(o.bruno, probe)).status, `editor sem finance ${probe[0]} ${probe[1]}`).toBe(403);
    expect(await boletoState(o.boletoId)).toEqual(before);
    expect(await settingsRow(o.ws)).toEqual(settingsBefore);
  });

  it('BOLA: o escritório B não lê, não gera, não baixa, não cancela nem importa retorno de A', async () => {
    const a = await seeded();
    const b = await registerUser(app, 'Dono B');
    const bWs = await workspaceOf(b);
    ok(await b.put('/boletos/settings', await settingsOf(b)));
    const before = await boletoState(a.boletoId);
    const settingsBefore = await settingsRow(a.ws);

    const leaks = [
      await b.get('/boletos/settings'),
      await b.get('/boletos/preview?from=2026-01-01&to=2026-12-31'),
      await b.get('/boletos'),
      await b.get('/boletos/files'),
    ];
    for (const res of leaks) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(MARK);
      expect(JSON.stringify(res.body)).not.toContain(a.boletoId);
      expect(JSON.stringify(res.body)).not.toContain(a.fileId);
    }
    expect((leaks[2]!.body as any).items).toEqual([]);
    expect((leaks[3]!.body as any).items).toEqual([]);

    const download = await b.get(`/boletos/files/${a.fileId}/download`);
    expect(download.status).toBe(404);
    expect(String(download.raw.body)).not.toContain(MARK);
    expect((await b.post(`/boletos/${a.boletoId}/cancel`)).status).toBe(404);
    expect((await b.post(`/boletos/files/${a.fileId}/reject`)).status).toBe(404);

    // Generating: A's client or keys do nothing for B (nothing to send), and the file is B's own data only.
    const gen = await b.post('/boletos/remessa', { from: '2026-01-01', to: '2026-12-31', clientIds: [a.clientId], keys: [`${a.clientId}:2026-12-20`], workspaceId: a.ws });
    expect(gen.status).toBe(422);
    const test = await b.post('/boletos/test-file', { workspaceId: a.ws });
    expect(test.status).toBe(200);
    expect(test.raw.body).not.toContain(MARK);
    // The file is B's own: fictitious payers, and the header carries B's legal name, never A's.
    expect(test.raw.body).toContain('PAGADOR TESTE');
    const header = String(test.raw.body).split('\r\n')[0]!;
    expect(header.toUpperCase()).toContain(String((await b.get('/auth/me')).body.workspace.name).toUpperCase());
    expect(header).not.toContain('PADARIA');

    // A retorno naming A's nosso número from B's session: A's boleto stays as it was.
    // (B's companyCode equals A's, so the convênio check passes: the boleto is simply not B's.)
    const imported = await b.post('/boletos/retorno', { name: 'CB151201.RET', content: retornoFor(7), workspaceId: a.ws });
    expect(imported.status).toBe(200);
    expect(imported.body).toMatchObject({ paid: 0, divergent: 0, registered: 0, unknown: 1 });
    expect(await boletoState(a.boletoId)).toEqual(before);
    expect(await settingsRow(a.ws)).toEqual(settingsBefore);
    const bBoletos = [...(await admin().execute(sql`select 1 from boletos where workspace_id = ${bWs}`))];
    expect(bBoletos).toEqual([]);
  });

  it('BOPLA: `workspaceId` no corpo não troca o dono (settings, remessa, retorno)', async () => {
    const a = await seeded();
    const b = await registerUser(app, 'Dono B');
    const bWs = await workspaceOf(b);
    const body = await settingsOf(b, { agency: '9999', workspaceId: a.ws, id: randomUUID() });
    const res = await b.put('/boletos/settings', body);
    expect([200, 400]).toContain(res.status);
    // The bank fields are encrypted since 0048 (audit 15/12/2026, M1): compared through each owner's GET.
    expect((await settingsRow(a.ws))).toMatchObject({ workspace_id: a.ws });
    expect((await a.ana.get('/boletos/settings')).body.agency).toBe('1234');
    if (res.status === 200) {
      expect((await settingsRow(bWs))).toMatchObject({ workspace_id: bWs });
      expect((await b.get('/boletos/settings')).body.agency).toBe('9999');
    }
  });
});
