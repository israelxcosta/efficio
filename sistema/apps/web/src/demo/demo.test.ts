// Runs the in-browser API (PGlite + real route plugins) in Node to guard the demo build.
import { beforeAll, describe, expect, it } from 'vitest';
import { addMonthKey, addMonths, adjustToBusinessDay, BILLING_ENABLED, daysInMonth, discountAmount, monthKey, SIGNUP_DISABLED_ERROR, todayISO } from '@effinance/shared';
import { demoFetch } from './fetch';
import { DEMO_LOGIN } from '@/lib/demo';
import { DEMO_EMAIL, DEMO_PASSWORD, getDemoServer } from './server';
import { demoOnboardingToken } from '@api/db/demo-seed-onboarding';

async function call(method: string, path: string, body?: unknown) {
  const res = await demoFetch(`/api${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

const month = monthKey(todayISO());
/** 'YYYY-MM' → 'MM/AAAA'. */
const formatCompetence = (key: string) => `${key.slice(5)}/${key.slice(0, 4)}`;
const from = `${month}-01`;
const to = `${month}-28`;
/** Due date of a competence's fee: `day` of the following month, clamped to its length. */
function feeDue(competence: string, day: number) {
  const next = addMonthKey(competence, 1);
  const [year, monthNumber] = next.split('-').map(Number) as [number, number];
  // A due date on a weekend or national holiday moves to the next business day (same as the API).
  return adjustToBusinessDay(`${next}-${String(Math.min(day, daysInMonth(year, monthNumber))).padStart(2, '0')}`, 'postpone');
}
/** The office's company (only workspace of the demo user) and a second one created by the suite. */
const OFFICE = 'Efficio Contabilidade';
const BRANCH = 'Filial Demo';

async function switchTo(name: string) {
  const me = (await call('GET', '/auth/me')).body;
  const workspace = me.workspaces.find((w: { name: string }) => w.name === name);
  const res = await call('POST', '/auth/switch-workspace', { workspaceId: workspace.id });
  expect(res.status).toBe(200);
  return res.body;
}

describe('demo api (PGlite)', () => {
  beforeAll(async () => {
    expect((await call('GET', '/health')).body).toMatchObject({ status: 'ok', mode: 'demo' });
  }, 120_000);

  it('prefills the login screen with the seeded owner', () => {
    expect(DEMO_LOGIN).toEqual({ email: DEMO_EMAIL, password: DEMO_PASSWORD });
  });

  it('requires a session and logs in the seeded demo user', async () => {
    expect((await call('GET', '/auth/me')).status).toBe(401);
    const bad = await call('POST', '/auth/login', { email: DEMO_EMAIL, password: 'errada' });
    expect(bad).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
    const ok = await call('POST', '/auth/login', { email: DEMO_EMAIL, password: DEMO_PASSWORD });
    expect(ok.status).toBe(200);
    const me = (await call('GET', '/auth/me')).body;
    expect(me.user).toMatchObject({ name: 'Israel', email: 'israel@efficio.com.br' });
    expect(me.user.email).toBe(DEMO_EMAIL);
    // Business only: the office, created with the account, is her only workspace.
    expect(me.workspace).toMatchObject({ name: OFFICE, kind: 'business', role: 'owner' });
    expect(me.workspace.subscription).toMatchObject({ status: 'active', canWrite: true, planCode: 'business_monthly' });
    expect(me.workspaces.map((w: { name: string }) => w.name)).toEqual([OFFICE]);
  });

  it('has the office clients, fee periods, suppliers and receivables (migration 0007 applied)', async () => {
    const all = (await call('GET', '/clients?status=all&pageSize=50')).body;
    expect(all.total).toBe(10);
    expect(all.summary).toMatchObject({ active: 8, inactive: 2, withoutCurrentFee: 1 });
    expect(all.summary.monthlyFees).toBeGreaterThan(0);

    const pending = all.items.find((c: { tradeName: string }) => c.tradeName === 'Alicerce');
    expect(pending).toMatchObject({ status: 'active', currentFee: null });
    expect(pending.latestFee.endDate < todayISO()).toBe(true);

    const bakery = all.items.find((c: { tradeName: string }) => c.tradeName === 'Pão Quente');
    expect(bakery).toMatchObject({ feeDueDay: 5, currentFee: { amount: 78000, employeeFee: 3500, discountBps: 200 } });
    // Due days vary per client (migration 0010).
    const dueDays = new Set<number>(all.items.map((c: { feeDueDay: number }) => c.feeDueDay));
    expect([...dueDays].sort((a, b) => a - b)).toEqual([5, 10, 15, 20]);
    const fees = (await call('GET', `/clients/${bakery.id}/fees`)).body;
    expect(fees.items[0].startDate <= todayISO() && todayISO() <= fees.items[0].endDate).toBe(true);
    expect(fees.items.at(-1).startDate).toBe(bakery.contractStartDate);
    expect(bakery.transactionCount).toBeGreaterThan(0);
    expect((await call('DELETE', `/clients/${bakery.id}`)).status).toBe(409);

    const transferred = all.items.find((c: { tradeName: string }) => c.tradeName === 'Bom Preço');
    expect(transferred).toMatchObject({ status: 'inactive', inactivation: { reason: 'accounting_transfer' } });
    // Fees generated for the competences until the inactivation (10 months before the current one, migration 0009).
    expect(transferred.transactionCount).toBe(9);

    expect((await call('GET', '/contacts?kind=supplier')).body.total).toBe(5);
    // This month's receivable is the fee of last month's competence ("Gerar honorários").
    const receivables = (await call('GET', `/transactions?type=income&contactId=${bakery.id}&from=${from}&to=${to}`)).body;
    const fee = receivables.items.find((t: { feeKind: string | null }) => t.feeKind === 'fee');
    expect(fee).toMatchObject({
      contactId: bakery.id,
      amount: 78000,
      // Day 5, moved to the next business day when it falls on a weekend or holiday (fee-charges).
      date: adjustToBusinessDay(`${month}-05`, 'postpone'),
      feeCompetence: monthKey(addMonths(from, -1)),
      feeDiscountBps: 200,
      category: { name: 'Serviços Prestados' },
    });
    expect(fee.description).toBe(`Honorários ref. ${formatCompetence(monthKey(addMonths(from, -1)))} - Pão Quente`);

    // Punctuality discount: received by the due date → a linked "Descontos concedidos" expense.
    const paidFees = async (clientId: string) =>
      (await call('GET', `/transactions?type=income&status=paid&contactId=${clientId}&pageSize=100`)).body.items.filter(
        (t: { feeKind: string | null }) => t.feeKind === 'fee',
      );
    const tecnova = all.items.find((c: { tradeName: string }) => c.tradeName === 'Tecnova');
    expect(tecnova).toMatchObject({ feeDueDay: 10, currentFee: { discountBps: 500 } });
    const tecnovaFees = await paidFees(tecnova.id);
    expect(tecnovaFees.length).toBeGreaterThan(5);
    for (const t of tecnovaFees) expect(t).toMatchObject({ feeDiscountBps: 500, discount: discountAmount(t.amount, 500) });
    const bakeryFees = await paidFees(bakery.id);
    const onTime = bakeryFees.filter((t: { paidAt: string; date: string }) => t.paidAt <= t.date);
    const late = bakeryFees.filter((t: { paidAt: string; date: string }) => t.paidAt > t.date);
    expect(onTime.length).toBeGreaterThan(0);
    expect(late.length).toBeGreaterThan(0);
    for (const t of onTime) expect(t.discount).toBe(discountAmount(t.amount, 200));
    for (const t of late) expect(t.discount).toBeNull();
    const discounts = (await call('GET', `/transactions?type=expense&contactId=${tecnova.id}&pageSize=100`)).body.items;
    expect(discounts).toHaveLength(tecnovaFees.length);
    expect(discounts[0]).toMatchObject({ paid: true, category: { name: 'Despesas financeiras' }, subcategory: { name: 'Descontos concedidos' } });
    expect(discounts[0].description).toMatch(/^Desconto — Honorários ref\. /);

    // Payment history behind the delinquency report and the overdue widgets (migration 0008).
    const report = (await call('GET', '/reports/delinquency?months=12')).body;
    const byName = (name: string) => report.clients.find((x: { tradeName: string | null }) => x.tradeName === name);
    const chronic = byName('Ju Prado Design');
    expect(chronic).toMatchObject({ openCount: 6, risk: 'critico' });
    expect(chronic.overdue).toHaveLength(6);
    expect(chronic.overdue.every((o: { competence: string | null; daysLate: number }) => o.competence && o.daysLate > 0)).toBe(true);
    expect(chronic.fineCount).toBeGreaterThan(0);
    expect(byName('Rota Sul')).toMatchObject({ openCount: 2 }); // the latest fee and its employee charge
    expect(byName('Rota Sul').interestCount).toBeGreaterThan(0);
    expect(byName('Tecnova')).toMatchObject({ lateCount: 0, openCount: 0, risk: 'baixo' });
    expect(byName('Sorriso Pleno')).toMatchObject({ lateCount: 0, openCount: 0 });
    expect(byName('Pão Quente').lateCount).toBeGreaterThan(0);
    // Most open amount first: Rota Sul's big fee, then the chronic small one.
    expect(report.clients.slice(0, 2).map((x: { tradeName: string }) => x.tradeName)).toEqual(['Rota Sul', 'Ju Prado Design']);
    expect(report.summary).toMatchObject({ openClients: 2, openCount: 8 });
    expect(report.summary.paidWithFeesCount).toBeGreaterThan(2);
    expect(report.summary.interestTotal + report.summary.fineTotal).toBeGreaterThan(0);
    expect(report.summary.clientsAtRisk).toBeGreaterThanOrEqual(1);
    const overdue = (await call('GET', '/transactions?type=income&status=overdue&pageSize=200')).body;
    expect(overdue.total).toBe(8);

    // "Gerar honorários": the seed stops at last month's competence, so the current one is left to generate.
    const preview = (await call('POST', '/fee-charges/generate', { competence: month, dryRun: true })).body;
    expect(preview.created).toHaveLength(7);
    expect(preview.created.every((x: { transactionId: string | null }) => x.transactionId === null)).toBe(true);
    const generated = await call('POST', '/fee-charges/generate', { competence: month });
    expect(generated.status).toBe(201);
    expect(generated.body).toMatchObject({ competence: month, dryRun: false });
    expect(generated.body.created).toHaveLength(7);
    // Each fee is due on its client's day of next month and carries the period's discount.
    const clientById = new Map(all.items.map((c: { id: string }) => [c.id, c]));
    for (const item of generated.body.created) {
      const client = clientById.get(item.clientId) as { feeDueDay: number; currentFee: { discountBps: number } };
      expect(item.dueDate).toBe(feeDue(month, client.feeDueDay));
      expect(item.discountBps).toBe(client.currentFee.discountBps);
    }
    expect(generated.body.created.find((x: { clientId: string }) => x.clientId === tecnova.id)).toMatchObject({
      dueDate: feeDue(month, 10),
      discountBps: 500,
    });
    expect(generated.body.skipped.map((x: { reason: string }) => x.reason).sort()).toEqual(['inactive', 'inactive', 'no_current_fee']);
    const again = (await call('POST', '/fee-charges/generate', { competence: month, dryRun: true })).body;
    expect(again.created).toEqual([]);
    expect(again.skipped.filter((x: { reason: string }) => x.reason === 'already_generated')).toHaveLength(7);
    const bakeryFee = generated.body.created.find((x: { clientId: string }) => x.clientId === bakery.id);
    const employees = await call('POST', `/fee-charges/${bakeryFee.transactionId}/employees`, { employees: 5 });
    expect(employees.body).toMatchObject({ employees: 5, rate: 3500, amount: 17500 });
    expect(employees.body.transaction).toMatchObject({
      feeKind: 'employees',
      feeOf: bakeryFee.transactionId,
      date: bakeryFee.dueDate,
      feeDiscountBps: null,
      subcategory: { name: 'Folha de pagamento' },
    });
    // The rest of the suite runs in the office too.
  });

  it('serves dashboard, statement and every report', async () => {
    const dash = await call('GET', `/dashboard?month=${month}`);
    expect(dash.status).toBe(200);
    expect(dash.body.accounts.length).toBeGreaterThan(0);
    expect(typeof dash.body.balances.netWorth).toBe('number');
    // Dashboard widgets: totals behind the capped upcoming list and the card invoices to pay.
    expect(dash.body.upcoming.length).toBeLessThanOrEqual(50);
    expect(dash.body.upcomingTotals.incomeCount + dash.body.upcomingTotals.expenseCount).toBeGreaterThanOrEqual(dash.body.upcoming.length);
    expect(Array.isArray(dash.body.invoicesToPay)).toBe(true);

    const paths = [
      `/statement?from=${from}&to=${to}`,
      `/transactions?type=expense&from=${from}&to=${to}`,
      `/reports/overview?from=${from}&to=${to}`,
      `/reports/categories?from=${from}&to=${to}`,
      `/reports/contacts?from=${from}&to=${to}`,
      `/reports/cashflow?from=${from}&to=${to}&granularity=week`,
      `/reports/cashflow?from=${from}&to=${to}&granularity=day`,
      `/transactions?type=income&status=overdue&sort=date_asc&pageSize=200&page=1`,
      '/clients?status=all&pageSize=200',
      `/reports/comparison?aFrom=${from}&aTo=${to}&bFrom=${from}&bTo=${to}`,
      '/credit-cards',
      '/goals',
      '/contacts',
      '/categories',
      '/search?q=a',
    ];
    for (const p of paths) {
      const res = await call('GET', p);
      expect(res.status, p).toBe(200);
    }
  });

  it('creates installments, toggles paid and validates input', async () => {
    const accounts = (await call('GET', '/accounts')).body;
    const created = await call('POST', '/transactions', {
      type: 'expense',
      description: 'Notebook',
      amount: 300000,
      date: from,
      accountId: accounts[0].id,
      recurrenceKind: 'installment',
      installments: 3,
    });
    expect(created.status).toBe(201);
    expect(created.body.map((t: { amount: number }) => t.amount)).toEqual([100000, 100000, 100000]);

    const paid = await call('PATCH', `/transactions/${created.body[0].id}/paid`, { paid: true });
    expect(paid.body.paid).toBe(true);

    const invalid = await call('POST', '/transactions', { type: 'expense', description: '', amount: 0, date: 'x' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('validation_error');

    expect((await call('DELETE', `/transactions/${created.body[0].id}?scope=all`)).status).toBe(204);
  });

  it('splits an amount across categories (migration 0001 applied)', async () => {
    const cats = (await call('GET', '/categories?type=expense')).body;
    const split = await call('POST', '/transactions', {
      type: 'expense',
      description: 'Compra dividida',
      amount: 5000,
      date: from,
      splits: [
        { categoryId: cats[0].id, amount: 3000 },
        { categoryId: cats[1].id, amount: 2000 },
      ],
    });
    expect(split.status).toBe(201);
    expect(split.body.map((t: { amount: number }) => t.amount)).toEqual([3000, 2000]);
    expect(split.body[0].splitGroupId).toBe(split.body[1].splitGroupId);
  });

  it('keeps workspaces isolated with RLS and encrypts personal data in PGlite', async () => {
    const { client } = await getDemoServer();
    const officeAccounts = (await call('GET', '/accounts')).body.map((a: { name: string }) => a.name);
    expect(officeAccounts).toEqual(expect.arrayContaining(['Caixa', 'Conta PJ Inter']));

    // A second company: business by default, its own categories, nothing of the office.
    const created = await call('POST', '/workspaces', { name: BRANCH });
    // A trial only while paid subscriptions are on (`BILLING_ENABLED`); otherwise every workspace reads as active.
    expect(created).toMatchObject({ status: 201, body: { name: BRANCH, kind: 'business', role: 'owner', subscription: { status: BILLING_ENABLED ? 'trialing' : 'active' } } });
    const switched = await switchTo(BRANCH);
    expect(switched.workspace).toMatchObject({ id: created.body.id, name: BRANCH });
    expect((await call('GET', '/accounts')).body).toEqual([]);
    expect((await call('GET', '/clients?status=all')).body.total).toBe(0);
    expect((await call('GET', '/categories?type=income')).body.map((c: { name: string }) => c.name)).toContain('Serviços Prestados');
    expect((await call('POST', '/accounts', { name: 'Conta da filial', type: 'checking' })).status).toBe(201);
    expect((await call('GET', '/accounts')).body.map((a: { name: string }) => a.name)).toEqual(['Conta da filial']);
    const members = (await call('GET', '/workspaces/current/members')).body;
    expect(members.map((m: { email: string }) => m.email)).toEqual([DEMO_EMAIL]);

    // The tenant role only sees the workspace pinned in the transaction.
    const visible = await client.transaction(async (tx) => {
      await tx.query(`select set_config('role', 'effinance_app', true), set_config('app.workspace_id', $1, true)`, [created.body.id]);
      return (await tx.query<{ n: number; names: string[] }>('select count(distinct workspace_id)::int as n, array_agg(name) as names from accounts')).rows[0]!;
    });
    expect(visible).toEqual({ n: 1, names: ['Conta da filial'] });

    const invite = await call('POST', '/workspaces/current/invites', { email: 'amiga@demo.app', role: 'viewer' });
    expect(invite.status).toBe(201);
    expect(invite.body.inviteUrl).toContain('/convite/');

    await switchTo(OFFICE);
    const contacts = (await client.query<{ email: string | null }>('select email from contacts where email is not null')).rows;
    expect(contacts.length).toBeGreaterThan(0);
    expect(contacts.every((c) => c.email!.startsWith('v1.'))).toBe(true);
    const plain = (await call('GET', '/contacts')).body.items.find((c: { email: string | null }) => c.email);
    expect(plain.email).toContain('@');
  });

  it('runs the fake checkout and activates a plan (only with billing on)', async () => {
    if (BILLING_ENABLED) {
      // The office already subscribes to the Empresa plan; the new company is in trial.
      expect((await call('POST', '/billing/checkout', { planCode: 'business_monthly' })).status).toBe(422);
      await switchTo(BRANCH);
      expect((await call('POST', '/billing/checkout', { planCode: 'individual_monthly' })).status).toBe(422);
      const checkout = await call('POST', '/billing/checkout', { planCode: 'business_monthly' });
      expect(checkout.body.checkoutUrl).toContain('#/configuracoes?aba=assinatura&simular=business_monthly');
      const active = await call('POST', '/billing/dev/activate', { planCode: 'business_monthly' });
      expect(active.body).toMatchObject({ status: 'active', canWrite: true, plan: { code: 'business_monthly' } });
    } else {
      // Billing off (future rollout): the charging routes do not exist; the workspace writes anyway.
      await switchTo(BRANCH);
      expect((await call('POST', '/billing/checkout', { planCode: 'business_monthly' })).status).toBe(404);
      expect((await call('POST', '/billing/dev/activate', { planCode: 'business_monthly' })).status).toBe(404);
      expect((await call('GET', '/auth/me')).body.workspace.subscription).toMatchObject({ status: 'active', canWrite: true });
    }
    expect((await call('GET', '/billing/plans')).body).toHaveLength(4);

    // Deleting the extra company is allowed; the last one is not.
    expect((await call('DELETE', '/workspaces/current', { confirmName: BRANCH })).status).toBe(204);
    const me = (await call('GET', '/auth/me')).body;
    expect(me.workspace.name).toBe(OFFICE);
    expect(me.workspaces).toHaveLength(1);
    const last = await call('DELETE', '/workspaces/current', { confirmName: OFFICE });
    expect(last.status).toBe(422);
    expect(last.body.message).toContain('Mantenha ao menos uma empresa');
  });

  it('has the seeded integrations and imports/undoes a CSV statement', async () => {
    const seeded = (await call('GET', '/open-finance/connections')).body;
    expect(seeded).toEqual([expect.objectContaining({ provider: 'fake', institution: expect.objectContaining({ name: 'Banco Inter', bank: 'inter' }) })]);
    expect(seeded[0].accounts.find((a: { kind: string }) => a.kind === 'bank').linkedAccountId).not.toBeNull();
    const batches = (await call('GET', '/imports')).body;
    expect(batches.items.map((b: { origin: string }) => b.origin).sort()).toEqual(['file', 'open_finance']);

    const accountId = (await call('GET', '/accounts')).body[0].id;
    const content = `Data;Descrição;Valor\n${from.split('-').reverse().join('/')};Feira do bairro;-42,50\n${from.split('-').reverse().join('/')};Venda de livro usado;30,00\n`;
    const target = { kind: 'account', accountId };
    const preview = await call('POST', '/imports/preview', { fileName: 'extrato.csv', content, target });
    expect(preview.status).toBe(200);
    expect(preview.body.rows.map((r: { type: string; amount: number }) => [r.type, r.amount])).toEqual([
      ['expense', 4250],
      ['income', 3000],
    ]);
    const rows = preview.body.rows.map((r: Record<string, unknown>) => ({
      date: r.date,
      description: r.description,
      amount: r.amount,
      type: r.type,
      externalId: r.externalId,
      categoryId: r.categoryId,
    }));
    const committed = await call('POST', '/imports', { fileName: 'extrato.csv', format: 'csv', target, rows });
    expect(committed).toMatchObject({ status: 201, body: { created: 2, skipped: 0, batch: { origin: 'file', remainingCount: 2 } } });
    // Idempotent.
    expect((await call('POST', '/imports', { fileName: 'extrato.csv', format: 'csv', target, rows })).body).toMatchObject({ created: 0, skipped: 2 });
    const imported = (await call('GET', `/transactions?accountId=${accountId}&search=Feira`)).body.items[0];
    expect(imported).toMatchObject({ origin: 'file', importBatchId: committed.body.batch.id, paid: true });
    expect((await call('DELETE', `/imports/${committed.body.batch.id}`)).status).toBe(204);
    expect((await call('GET', `/transactions?accountId=${accountId}&search=Feira`)).body.total).toBe(0);
    const undone = (await call('GET', '/imports')).body.items.find((b: { id: string }) => b.id === committed.body.batch.id);
    expect(undone).toMatchObject({ remainingCount: 0, undoneAt: expect.any(String) });
    expect((await call('GET', '/transactions?origin=open_finance')).body.total).toBeGreaterThan(0);
  });

  it('connects, links, syncs and disconnects a simulated bank (fake provider)', async () => {
    expect((await call('GET', '/open-finance/status')).body).toEqual({ enabled: true, provider: 'fake', sandbox: true });
    const institutions = (await call('GET', '/open-finance/dev/institutions')).body;
    expect(institutions.map((i: { id: string }) => i.id)).toContain('nubank');
    expect((await call('POST', '/open-finance/connect-token', {})).body).toMatchObject({ provider: 'fake', sandbox: true });
    const { itemId } = (await call('POST', '/open-finance/dev/connect', { institutionId: 'nubank' })).body;
    const created = await call('POST', '/open-finance/connections', { itemId });
    expect(created.status).toBe(201);
    const connection = created.body;
    // The office has no card yet: a corporate one receives the bank's card feed.
    const card = (await call('POST', '/credit-cards', { name: 'Cartão PJ', bank: 'nubank', brand: 'mastercard', limit: 1000000, closingDay: 3, dueDay: 10 })).body;
    expect(card.id).toBeTruthy();
    const linked = await call('PUT', `/open-finance/connections/${connection.id}/accounts`, {
      links: [
        { connectionAccountId: connection.accounts[0].id, target: { kind: 'new' } },
        { connectionAccountId: connection.accounts[1].id, target: { kind: 'credit_card', creditCardId: card.id } },
      ],
    });
    expect(linked.status).toBe(200);
    const sync = await call('POST', `/open-finance/connections/${connection.id}/sync`);
    expect(sync.status).toBe(200);
    expect(sync.body.created).toBeGreaterThan(0);
    const resync = await call('POST', `/open-finance/connections/${connection.id}/sync`);
    expect(resync.body).toMatchObject({ created: 0, updated: 0 });
    expect((await call('DELETE', `/open-finance/connections/${connection.id}`)).status).toBe(204);
    expect((await call('GET', '/open-finance/connections')).body).toHaveLength(1);
    // Provider ids are stored encrypted in PGlite too.
    const { client } = await getDemoServer();
    const ids = (await client.query<{ id: string }>('select provider_item_id as id from bank_connections')).rows;
    expect(ids.every((r) => r.id.startsWith('v1.') && !r.id.includes(itemId))).toBe(true);
  });

  it('refuses sign-up without an invite, like the API with public sign-up off', async () => {
    const reg = await call('POST', '/auth/register', {
      name: 'Teste',
      email: 'teste@demo.app',
      password: 'Cafe-Azul-Ponte-47',
      companyName: 'Teste Contábil Ltda',
      acceptTerms: true,
    });
    expect(reg.status).toBe(403);
    expect(reg.body).toMatchObject({ error: SIGNUP_DISABLED_ERROR });
  });

  it('restricts the finances to administrators: a viewer sees clients without fees (same guard as the API)', async () => {
    expect((await call('POST', '/auth/login', { email: DEMO_EMAIL, password: DEMO_PASSWORD })).status).toBe(200);
    const invite = await call('POST', '/workspaces/current/invites', { email: 'colaboradora@demo.app', role: 'viewer' });
    expect(invite.status).toBe(201);
    expect((await call('POST', '/auth/logout')).status).toBe(204);
    // The invite link creates the account straight into the inviting office.
    const inviteToken = invite.body.inviteUrl.split('/convite/')[1];
    const reg = await call('POST', '/auth/register', { name: 'Colaboradora', email: 'colaboradora@demo.app', password: 'Cafe-Azul-Ponte-47', acceptTerms: true, inviteToken });
    expect(reg.status).toBe(201);
    expect((await call('GET', '/auth/me')).body.workspace).toMatchObject({ name: OFFICE, role: 'viewer' });
    const sessions = await call('GET', '/auth/sessions');
    expect(sessions.body).toEqual([expect.objectContaining({ current: true })]);

    const financial = [
      `/dashboard?month=${month}`,
      '/accounts',
      '/categories',
      '/transactions',
      `/statement?from=${from}&to=${to}`,
      `/reports/overview?from=${from}&to=${to}`,
      '/reports/delinquency',
      '/imports',
      '/open-finance/connections',
    ];
    for (const path of financial) {
      const res = await call('GET', path);
      expect(res.status, path).toBe(403);
      expect(res.body.message, path).toBe('O financeiro é restrito aos administradores do espaço.');
    }

    const clients = (await call('GET', '/clients?status=all&pageSize=50')).body;
    expect(clients.total).toBe(10);
    expect(clients.summary).toMatchObject({ active: 8, inactive: 2, monthlyFees: null, withoutCurrentFee: null, averageFee: null });
    expect(clients.items.every((c: { currentFee: unknown; latestFee: unknown }) => c.currentFee === null && c.latestFee === null)).toBe(true);
    expect((await call('GET', `/clients/${clients.items[0].id}/fees`)).status).toBe(403);
    // Suppliers are financial (security review): like the web's FinanceGate and the search, 403.
    expect((await call('GET', '/contacts?kind=supplier')).status).toBe(403);

    const found = (await call('GET', '/search?q=a')).body;
    expect(found).toMatchObject({ transactions: [], accounts: [], categories: [] });
    expect(found.contacts.length).toBeGreaterThan(0);
    expect((await call('POST', '/auth/logout')).status).toBe(204);
  });
  it('runs the task module phase 2 in the browser: recurring obligations, audit, processes, notes, attachments and CSV', async () => {
    expect((await call('POST', '/auth/login', { email: DEMO_EMAIL, password: DEMO_PASSWORD })).status).toBe(200);
    const recurring = (await call('GET', '/tasks/recurring')).body;
    expect(recurring.items.map((r: { name: string }) => r.name)).toEqual(
      expect.arrayContaining(['DAS do Simples Nacional', 'DCTFWeb', 'EFD-Reinf', 'Folha de pagamento', 'FGTS Digital', 'ECD', 'ECF', 'DEFIS', 'DASN-SIMEI']),
    );
    expect(recurring.summary.occurrences.total).toBeGreaterThan(10);
    expect(recurring.summary.occurrences.done).toBeGreaterThan(0);

    const audit = (await call('GET', `/tasks/audit?competence=${month}`)).body;
    expect(audit.columns.length).toBeGreaterThan(5);
    expect(audit.cells.length).toBeGreaterThan(20);
    expect(audit.clients[0].document).toMatch(/^\d{14}$/);
    // Several situations in the current competence.
    const situations = new Set(audit.cells.map((c: { situation: string }) => c.situation));
    expect(situations.size).toBeGreaterThanOrEqual(3);

    const home = (await call('GET', '/tasks/home?departmentId=all')).body;
    expect(home.obligations.items.length).toBeGreaterThan(5);
    expect(home.totals.recurring).toBeGreaterThan(0);
    const list = (await call('GET', '/tasks?scope=all&situation=open')).body;
    expect(list.occurrences.length).toBeGreaterThan(0);
    expect(list.items.every((t: { kind: string }) => t.kind !== 'recurring')).toBe(true);

    // Processes: two templates, one process in progress at step 2.
    expect((await call('GET', '/tasks/flow-templates')).body.map((t: { title: string }) => t.title)).toEqual(['Abertura de empresa', 'Admissão de funcionário']);
    const flows = (await call('GET', '/tasks/flows')).body;
    expect(flows).toHaveLength(1);
    expect(flows[0]).toMatchObject({ title: 'Admissão de motorista · Rota Sul', doneCount: 1, currentStep: { position: 2 } });

    // Notes are Marina's; the calendar and the reports answer.
    expect((await call('GET', '/tasks/notes')).body).toHaveLength(2);
    const calendar = await call('GET', `/tasks/calendar?from=${from}&to=${to}`);
    expect(calendar.status).toBe(200);
    expect(calendar.body.occurrences.length).toBeGreaterThan(0);
    expect((await call('GET', `/tasks/reports?from=${from}&to=${to}&situation=doneLate`)).status).toBe(200);

    // The attachment: decrypted and downloaded as bytes, with the safe headers.
    const icms = (await call('GET', '/tasks?search=ICMS&scope=all')).body.items[0];
    const detail = (await call('GET', `/tasks/${icms.id}`)).body;
    expect(detail.attachments).toEqual([expect.objectContaining({ fileName: 'Relação de notas de entrada.pdf', contentType: 'application/pdf' })]);
    const download = await demoFetch(`/api/tasks/${icms.id}/attachments/${detail.attachments[0].id}/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain('attachment;');
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new TextDecoder().decode(new Uint8Array(await download.arrayBuffer())).startsWith('%PDF-')).toBe(true);
    // Uploading in the browser: the signature is checked there too.
    const fake = await call('POST', `/tasks/${icms.id}/attachments`, { fileName: 'guia.pdf', contentType: 'application/pdf', content: btoa('<html></html>') });
    expect(fake.status).toBe(422);
    const ok = await call('POST', `/tasks/${icms.id}/attachments`, { fileName: 'notas.txt', contentType: 'text/plain', content: btoa('Pedir as notas de devolução') });
    expect(ok.status).toBe(201);

    // The CSV export comes as text (BOM, `;`).
    const csv = await demoFetch(`/api/tasks/reports/export.csv?from=${from}&to=${to}`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    // `text()` drops the BOM while decoding; the bytes carry it (EF BB BF).
    const raw = new Uint8Array(await csv.arrayBuffer());
    expect([...raw.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(raw.slice(3)).startsWith('Tarefa;Tipo;')).toBe(true);
    expect((await call('POST', '/auth/logout')).status).toBe(204);
  });

  it('runs the client onboarding: preview, history of the seeded link, public page and confirmation', async () => {
    expect((await call('POST', '/auth/login', { email: DEMO_EMAIL, password: DEMO_PASSWORD })).status).toBe(200);
    await switchTo(OFFICE);
    const clients = (await call('GET', '/clients?search=Pão Quente')).body;
    const padaria = (clients.items ?? clients).find((c: { tradeName: string }) => c.tradeName === 'Pão Quente');
    const history = await call('GET', `/clients/${padaria.id}/onboarding`);
    expect(history.status).toBe(200);
    expect(history.body.links).toHaveLength(1);
    expect(history.body.accesses.count).toBe(3);
    expect(history.body.confirmation).toMatchObject({ name: 'Marina Albuquerque', cpf: '•••.982.247-••' });
    const preview = await call('GET', `/clients/${padaria.id}/onboarding/document`);
    expect(preview.body.slides).toHaveLength(19);
    expect(preview.body.missing).toEqual([]);
    // The seeded example link opens publicly (fixed demo token).
    const seeded = await call('GET', `/public/onboarding/${await demoOnboardingToken()}`);
    expect(seeded.status).toBe(200);
    expect(seeded.body.confirmedAt).toBeTruthy();

    const created = await call('POST', `/clients/${padaria.id}/onboarding/links`, { channel: 'whatsapp', contact: 'responsible' });
    expect(created.status).toBe(201);
    expect(created.body.url).toContain('#/o/');
    const token = created.body.path.replace('/o/', '');
    const opened = await call('GET', `/public/onboarding/${token}`);
    expect(opened.status).toBe(200);
    expect(opened.body.document.client.name).toBe('Padaria Pão Quente Ltda');
    expect((await call('POST', `/public/onboarding/${token}/confirm`, { name: 'Marina Albuquerque', cpf: '529.982.247-25' })).status).toBe(200);
    expect((await call('GET', `/public/onboarding/${'Z'.repeat(43)}`)).status).toBe(404);
    expect((await call('DELETE', `/clients/${padaria.id}/onboarding/links/${created.body.id}`)).status).toBe(204);
    expect((await call('GET', `/public/onboarding/${token}`)).status).toBe(404);
  });
});
