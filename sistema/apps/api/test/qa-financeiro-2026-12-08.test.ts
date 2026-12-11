// QA (lógica financeira, 08/12/2026): vigências com datas próprias (migração 0041) e a "Tabela de
// serviços" (migração 0042). Testes de cenário pela API real; um teste que prova defeito fica falhando.

import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { cnpj, ownDepartment } from './task-helpers';

let app: App;
let c: Client;
const ORIGINAL_TODAY = process.env.EFFINANCE_TODAY;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  process.env.EFFINANCE_TODAY = ORIGINAL_TODAY; // 2026-10-20 (vitest.config)
  await resetDb(app);
  c = await registerUser(app, 'Ana Dona');
});
afterEach(() => {
  process.env.EFFINANCE_TODAY = ORIGINAL_TODAY;
});

const setToday = (d: string) => {
  process.env.EFFINANCE_TODAY = d;
};

const VALUES = { amount: 100_000, employeeFee: 5_000, discountBps: 0, feeExempt: false, employeeFeeExempt: false };
let seed = 900;

async function newClient(o: { contractStartDate: string; feeDueDay?: number; name?: string; tradeName?: string }) {
  seed += 11;
  const res = await c.post('/clients', {
    name: o.name ?? `Cliente QA ${seed} Ltda`,
    tradeName: o.tradeName,
    document: cnpj(seed),
    taxRegime: 'presumed_profit',
    contractStartDate: o.contractStartDate,
    openedAt: '2015-01-01',
    feeDueDay: o.feeDueDay ?? 10,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

const fees = async (id: string) =>
  ((await c.get(`/clients/${id}/fees`)).body.items as any[])
    .map((f) => ({ index: f.index, startDate: f.startDate, endDate: f.endDate, dueDay: f.dueDay, amount: f.amount, id: f.id }))
    .sort((a, b) => a.index - b.index);

async function addFee(id: string, body: Record<string, unknown> = {}) {
  const res = await c.post(`/clients/${id}/fees`, { ...VALUES, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function generate(competence: string, clientId: string, dryRun = true) {
  const res = await c.post('/fee-charges/generate', { competence, dryRun });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  const created = (res.body.created as any[]).find((x) => x.clientId === clientId);
  const skipped = (res.body.skipped as any[]).find((x) => x.clientId === clientId);
  return { created, skipped };
}

const INDICES = { igpmBps: 500, ipcaBps: 400, inpcBps: 300, cctBps: 0 };
const previewUrl = (month: string) =>
  `/fee-adjustments/preview?${new URLSearchParams(Object.entries({ month, ...INDICES }).map(([k, v]) => [k, String(v)]))}`;

// ---------------------------------------------------------------------------
// 1. Vigências
// ---------------------------------------------------------------------------

describe('1. vigências com datas próprias', () => {
  it('1ª vigência = 12 meses desde o início do contrato; dia de vencimento herdado do cliente', async () => {
    const id = await newClient({ contractStartDate: '2025-03-15', feeDueDay: 7 });
    expect((await c.get(`/clients/${id}/fees`)).body.next).toMatchObject({ index: 0, startDate: '2025-03-15', endDate: '2026-03-14' });
    const first = await addFee(id);
    expect(first).toMatchObject({ index: 0, startDate: '2025-03-15', endDate: '2026-03-14', dueDay: 7 });
    // A seguinte, sem datas: os 12 meses seguintes, com o mesmo dia de vencimento.
    const second = await addFee(id);
    expect(second).toMatchObject({ index: 1, startDate: '2026-03-15', endDate: '2027-03-14', dueDay: 7 });
  });

  it('"Nova vigência" no meio do ano encerra a vigente na véspera; começar antes/igual ao início é recusado', async () => {
    const id = await newClient({ contractStartDate: '2025-03-15', feeDueDay: 7 });
    await addFee(id);
    const mid = await addFee(id, { startDate: '2025-09-10', amount: 180_000, dueDay: 20 });
    expect(mid).toMatchObject({ index: 1, startDate: '2025-09-10', endDate: '2026-09-09', dueDay: 20 });
    expect((await fees(id)).map((f) => [f.index, f.startDate, f.endDate])).toEqual([
      [0, '2025-03-15', '2025-09-09'],
      [1, '2025-09-10', '2026-09-09'],
    ]);
    expect((await c.post(`/clients/${id}/fees`, { ...VALUES, startDate: '2025-09-10' })).status).toBe(422);
    expect((await c.post(`/clients/${id}/fees`, { ...VALUES, startDate: '2025-08-01' })).status).toBe(422);
    // Datas digitadas com fim antes do início: recusado (schema).
    expect((await c.post(`/clients/${id}/fees`, { ...VALUES, startDate: '2026-01-01', endDate: '2025-12-31' })).status).toBe(400);
    // Nada mudou depois das recusas.
    expect((await fees(id)).map((f) => [f.index, f.startDate, f.endDate])).toEqual([
      [0, '2025-03-15', '2025-09-09'],
      [1, '2025-09-10', '2026-09-09'],
    ]);
  });

  it('lápis: editar datas sem sobrepor; sobreposição com a anterior/seguinte recusada', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01' });
    const a = await addFee(id);
    const b = await addFee(id);
    const cc = await addFee(id);
    // Encolher a do meio e deixar buraco é permitido.
    expect((await c.put(`/clients/${id}/fees/${b.id}`, { ...VALUES, startDate: '2026-02-01', endDate: '2026-11-30' })).status).toBe(200);
    // Sobrepor a anterior (começa antes de 31/12/2025) e a seguinte (termina depois de 01/01/2027).
    expect((await c.put(`/clients/${id}/fees/${b.id}`, { ...VALUES, startDate: '2025-12-31', endDate: '2026-11-30' })).status).toBe(422);
    expect((await c.put(`/clients/${id}/fees/${b.id}`, { ...VALUES, startDate: '2026-02-01', endDate: '2027-01-01' })).status).toBe(422);
    expect((await c.put(`/clients/${id}/fees/${a.id}`, { ...VALUES, startDate: '2025-01-01', endDate: '2026-02-01' })).status).toBe(422);
    expect((await c.put(`/clients/${id}/fees/${cc.id}`, { ...VALUES, startDate: '2026-11-30', endDate: '2027-12-31' })).status).toBe(422);
    // Nenhum par de vigências se sobrepõe.
    const list = await fees(id);
    for (let i = 1; i < list.length; i += 1) expect(list[i]!.startDate > list[i - 1]!.endDate).toBe(true);
  });

  it('mudar o início do contrato reposiciona as vigências nunca editadas; com uma editada, nenhuma muda (doc)', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id);
    await addFee(id);
    const base = { name: (await c.get(`/clients/${id}`)).body.name, document: cnpj(seed), taxRegime: 'presumed_profit', openedAt: '2015-01-01' };
    expect((await c.put(`/clients/${id}`, { ...base, contractStartDate: '2025-04-01' })).status).toBe(200);
    expect((await fees(id)).map((f) => [f.startDate, f.endDate])).toEqual([
      ['2025-04-01', '2026-03-31'],
      ['2026-04-01', '2027-03-31'],
    ]);
    const [first] = await fees(id);
    await c.put(`/clients/${id}/fees/${first!.id}`, { ...VALUES, startDate: '2025-04-01', endDate: '2026-03-30' });
    expect((await c.put(`/clients/${id}`, { ...base, contractStartDate: '2025-05-01' })).status).toBe(200);
    expect((await fees(id)).map((f) => [f.startDate, f.endDate])).toEqual([
      ['2025-04-01', '2026-03-30'],
      ['2026-04-01', '2027-03-31'],
    ]);
  });

  it('contrato em 29/02: 1ª vigência termina em 27/02 do ano seguinte; competência de fevereiro usa a 2ª', async () => {
    const id = await newClient({ contractStartDate: '2024-02-29', feeDueDay: 10 });
    const first = await addFee(id);
    expect(first).toMatchObject({ startDate: '2024-02-29', endDate: '2025-02-27' });
    const second = await addFee(id, { amount: 120_000 });
    expect(second).toMatchObject({ startDate: '2025-02-28', endDate: '2026-02-27' });
    // Competência 02/2025 (último dia 28/02): 2ª vigência; vencimento 10/03/2025 (segunda-feira).
    expect((await generate('2025-02', id)).created).toMatchObject({ amount: 120_000, dueDate: '2025-03-10' });
    expect((await generate('2025-01', id)).created).toMatchObject({ amount: 100_000 });
  });

  it('contrato em 29/02: vigências criadas sem datas seguem o aniversário (29/02 no ano bissexto), como feePeriod e a migração 0041', async () => {
    const id = await newClient({ contractStartDate: '2024-02-29' });
    for (let i = 0; i < 5; i += 1) await addFee(id);
    const list = await fees(id);
    // feePeriod (e a migração 0041) dão 2027-02-28..2028-02-28 e 2028-02-29..2029-02-27.
    expect(list.map((f) => [f.index, f.startDate, f.endDate])).toEqual([
      [0, '2024-02-29', '2025-02-27'],
      [1, '2025-02-28', '2026-02-27'],
      [2, '2026-02-28', '2027-02-27'],
      [3, '2027-02-28', '2028-02-28'],
      [4, '2028-02-29', '2029-02-27'],
    ]);
  });

  it('contrato em 29/02, vigências sem datas nunca editadas: mudar o início do contrato as reposiciona', async () => {
    const id = await newClient({ contractStartDate: '2024-02-29' });
    for (let i = 0; i < 4; i += 1) await addFee(id); // até 2027/2028, nenhuma editada à mão
    const base = { name: (await c.get(`/clients/${id}`)).body.name, document: cnpj(seed), taxRegime: 'presumed_profit', openedAt: '2015-01-01' };
    expect((await c.put(`/clients/${id}`, { ...base, contractStartDate: '2024-03-01' })).status).toBe(200);
    expect((await fees(id))[0]).toMatchObject({ startDate: '2024-03-01', endDate: '2025-02-28' });
  });

  it('excluir a "Nova vigência" criada por engano devolve o fim original à anterior (senão fica buraco sem honorário)', async () => {
    const id = await newClient({ contractStartDate: '2026-01-01' });
    await addFee(id);
    const wrong = await addFee(id, { startDate: '2026-06-01' });
    expect((await c.del(`/clients/${id}/fees/${wrong.id}`)).status).toBe(204);
    // A vigência 0 continua encerrada em 31/05/2026: hoje (20/10/2026) o cliente fica sem vigência.
    expect((await fees(id))[0]).toMatchObject({ startDate: '2026-01-01', endDate: '2026-12-31' });
  });
});

// ---------------------------------------------------------------------------
// 2. Gerar honorários, + Empregados, reajuste em lote, evolução e painel
// ---------------------------------------------------------------------------

describe('2. honorários por competência com vigências datadas', () => {
  it('valor e dia de vencimento da vigência que cobre o último dia da competência', async () => {
    const id = await newClient({ contractStartDate: '2025-03-15', feeDueDay: 7 });
    await addFee(id);
    await addFee(id, { startDate: '2025-09-10', amount: 180_000, dueDay: 20 });
    // 08/2025: vigência 0 (R$ 1.000, dia 7 → 07/09/2025 é domingo → 08/09).
    expect((await generate('2025-08', id)).created).toMatchObject({ amount: 100_000, dueDate: '2025-09-08' });
    // 09/2025: nova vigência começou em 10/09 e cobre 30/09 → R$ 1.800, dia 20/10/2025 (segunda).
    expect((await generate('2025-09', id)).created).toMatchObject({ amount: 180_000, dueDate: '2025-10-20' });
  });

  it('vigência encerrada antes do fim do mês, sem nova: a competência fica sem honorário', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01' });
    const f = await addFee(id);
    await c.put(`/clients/${id}/fees/${f.id}`, { ...VALUES, startDate: '2025-01-01', endDate: '2025-08-15' });
    expect((await generate('2025-07', id)).created).toMatchObject({ amount: 100_000 });
    expect((await generate('2025-08', id)).skipped).toMatchObject({ reason: 'no_current_fee' });
  });

  it('nova vigência começando no último dia do mês vale para a competência inteira (regra do último dia)', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01', feeDueDay: 5 });
    await addFee(id);
    await addFee(id, { startDate: '2025-08-31', amount: 250_000, dueDay: 25 });
    expect((await generate('2025-08', id)).created).toMatchObject({ amount: 250_000, dueDate: '2025-09-25' });
  });

  it('gerar duas vezes não duplica; "+ Empregados" usa a taxa por empregado da vigência da competência', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01', feeDueDay: 5 });
    await addFee(id, { employeeFee: 3_000 });
    await addFee(id, { startDate: '2025-08-16', amount: 150_000, employeeFee: 7_000, dueDay: 12 });
    const july = (await generate('2025-07', id, false)).created;
    const aug = (await generate('2025-08', id, false)).created;
    expect((await generate('2025-08', id, false)).skipped).toMatchObject({ reason: 'already_generated' });
    const empJul = await c.post(`/fee-charges/${july.transactionId}/employees`, { employees: 4 });
    expect(empJul.status, JSON.stringify(empJul.body)).toBe(200);
    const empAug = await c.post(`/fee-charges/${aug.transactionId}/employees`, { employees: 4 });
    expect(empAug.status, JSON.stringify(empAug.body)).toBe(200);
    const rows = (await admin().execute(
      sql`select fee_competence, fee_kind, amount::int as amount, date::text as date from transactions where contact_id = ${id} order by fee_competence, fee_kind`,
    )) as unknown as { fee_competence: string; fee_kind: string; amount: number; date: string }[];
    expect(rows.map((r) => [r.fee_competence, r.fee_kind, r.amount, r.date.slice(0, 10)])).toEqual([
      ['2025-07', 'employees', 12_000, '2025-08-05'],
      ['2025-07', 'fee', 100_000, '2025-08-05'],
      ['2025-08', 'employees', 28_000, '2025-09-12'],
      ['2025-08', 'fee', 150_000, '2025-09-12'],
    ]);
  });

  it('reajuste em lote depois de vigência com datas editadas: a vigência criada não sobrepõe e começa no dia seguinte à anterior', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id);
    const b = await addFee(id); // 2026-01-01..2026-12-31
    // Lápis: a vigência 1 foi estendida até 31/03/2027.
    expect((await c.put(`/clients/${id}/fees/${b.id}`, { ...VALUES, startDate: '2026-01-01', endDate: '2027-03-31' })).status).toBe(200);
    // Corrigido (08/12): o reajuste segue as datas gravadas — não vence em 01/2027, vence em 04/2027.
    const january = await c.post('/fee-adjustments', { month: '2027-01', ...INDICES, clientIds: [id] });
    expect(january.body.created ?? []).toHaveLength(0);
    const res = await c.post('/fee-adjustments', { month: '2027-04', ...INDICES, clientIds: [id] });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    const list = await fees(id);
    for (let i = 1; i < list.length; i += 1) expect(list[i]!.startDate > list[i - 1]!.endDate).toBe(true);
    expect(list[2]).toMatchObject({ startDate: '2027-04-01', endDate: '2028-03-31', amount: 105_000 });
  });

  it('reajuste em lote: a prévia mostra as datas que a vigência criada vai ter (vigência anterior encurtada)', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id);
    const b = await addFee(id);
    // Lápis: a vigência 1 encerra antes, em 31/10/2026.
    await c.put(`/clients/${id}/fees/${b.id}`, { ...VALUES, startDate: '2026-01-01', endDate: '2026-10-31' });
    // Corrigido (08/12): a vigência vence em 11/2026 e a prévia desse mês mostra o que será gravado.
    const preview = (await c.get(previewUrl('2026-11'))).body;
    const item = (preview.items as any[]).find((i) => i.clientId === id);
    expect(item.period).toMatchObject({ startDate: '2026-11-01', endDate: '2027-10-31' });
    const res = await c.post('/fee-adjustments', { month: '2026-11', ...INDICES, clientIds: [id] });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    const created = (await fees(id))[2]!;
    // Prévia promete 01/01/2027 (aviso até 02/12/2026); a vigência gravada começa em 01/11/2026.
    expect({ startDate: created.startDate, endDate: created.endDate }).toEqual({ startDate: item.period.startDate, endDate: item.period.endDate });
  });

  it('reajuste em lote após "Nova vigência" no meio do ano: o cliente aparece no mês em que a vigência dele vence', async () => {
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id);
    await addFee(id, { startDate: '2025-07-01', amount: 150_000 }); // mudança de regime: 2025-07-01..2026-06-30
    // Em 01/2026 a vigência 1 nem venceu: não deveria constar como "já reajustado".
    const jan = (await c.get(previewUrl('2026-01'))).body.items as any[];
    const july = (await c.get(previewUrl('2026-07'))).body.items as any[];
    expect({
      jan: jan.find((i) => i.clientId === id)?.status ?? null,
      july: july.find((i) => i.clientId === id)?.period ?? null,
    }).toEqual({ jan: null, july: { index: 2, startDate: '2026-07-01', endDate: '2027-06-30' } });
  });

  it('evolução, resumo da lista e painel usam as datas gravadas (vigência nova no meio do ano)', async () => {
    // Hoje 20/10/2026. Contrato 01/01/2026, nova vigência em 01/10/2026 (R$ 2.000) e fim em 31/10/2026.
    const id = await newClient({ contractStartDate: '2026-01-01' });
    await addFee(id);
    const b = await addFee(id, { startDate: '2026-10-01', endDate: '2026-11-15', amount: 200_000 });
    expect(b).toMatchObject({ startDate: '2026-10-01', endDate: '2026-11-15' });
    const summary = (await c.get('/clients')).body.summary;
    expect(summary).toMatchObject({ monthlyFees: 200_000, withoutCurrentFee: 0 });
    const evo = (await c.get('/reports/evolution?months=12')).body;
    const byMonth = Object.fromEntries((evo.months as any[]).map((m) => [m.month, m.recurringFees]));
    expect(byMonth['2026-09']).toBe(100_000);
    expect(byMonth['2026-10']).toBe(200_000);
    expect(byMonth['2026-10']).toBe(summary.monthlyFees);
    const dash = await c.get('/tasks/dashboard');
    expect(dash.status, JSON.stringify(dash.body)).toBe(200);
    const card = [...dash.body.fees.within30, ...dash.body.fees.within60].find((i: any) => i.client.id === id);
    expect(card).toMatchObject({ periodEnd: '2026-11-15', days: 26, monthlyAmount: 200_000 });
  });
});

// ---------------------------------------------------------------------------
// 3. Tabela de serviços
// ---------------------------------------------------------------------------

async function pricedCategory(amount: number, name = 'Alteração contratual') {
  const cat = ((await c.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === name);
  expect(cat, name).toBeTruthy();
  expect((await c.post(`/service-prices/${cat.categoryId}/periods`, { amount })).status).toBe(200);
  return cat.categoryId as string;
}

async function doneTask(body: Record<string, unknown>) {
  const departmentId = await ownDepartment(c);
  const t = await c.post('/tasks', { title: 'Serviço', assigneeId: c.userId, departmentId, priority: 'medium', ...body });
  expect(t.status, JSON.stringify(t.body)).toBe(201);
  const s = await c.patch(`/tasks/${t.body.id}/status`, { status: 'done' });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return t.body.id as string;
}

const serviceCharges = async (clientId: string) =>
  ((await admin().execute(
    sql`select amount::int as amount, date::text as date, paid, description, account_id, payment_method, fee_kind
          from transactions where contact_id = ${clientId} and type = 'income' order by created_at`,
  )) as unknown as any[]).map((r) => ({ ...r, date: String(r.date).slice(0, 10) }));

describe('3. Tabela de serviços', () => {
  it('concluir tarefa de categoria com preço: 1 conta a receber no próximo vencimento do honorário (dia útil)', async () => {
    setToday('2026-12-08');
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id, { startDate: '2025-01-01', endDate: '2026-12-31', dueDay: 20 });
    const categoryId = await pricedCategory(35_000);
    await doneTask({ clientId: id, categoryId });
    // 20/12/2026 é domingo → 21/12/2026.
    expect(await serviceCharges(id)).toMatchObject([{ amount: 35_000, date: '2026-12-21', paid: false, account_id: null, payment_method: 'bank_slip' }]);
  });

  it('dia de vencimento já passou no mês: vai para o mês seguinte', async () => {
    setToday('2026-12-08');
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id, { startDate: '2025-01-01', endDate: '2027-12-31', dueDay: 5 });
    await doneTask({ clientId: id, categoryId: await pricedCategory(10_000) });
    expect((await serviceCharges(id))[0]).toMatchObject({ date: '2027-01-05' });
  });

  it('sem vigência: usa o dia de vencimento do cadastro', async () => {
    setToday('2026-12-08');
    const id = await newClient({ contractStartDate: '2025-01-01', feeDueDay: 15 });
    await doneTask({ clientId: id, categoryId: await pricedCategory(10_000) });
    expect((await serviceCharges(id))[0]).toMatchObject({ amount: 10_000, date: '2026-12-15' });
  });

  it('tarefa sem cliente e categoria sem preço não cobram; preço alterado depois não muda a cobrança já feita', async () => {
    setToday('2026-12-08');
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id, { dueDay: 10, startDate: '2025-01-01', endDate: '2027-12-31' });
    const categoryId = await pricedCategory(10_000);
    await doneTask({ categoryId }); // sem cliente
    expect(Number(((await admin().execute(sql`select count(*)::int as n from task_charges`)) as unknown as any[])[0].n)).toBe(0);
    await doneTask({ clientId: id, categoryId });
    // 11/12/2026: the price lives in a period (vigência); editing it changes only the next charges.
    const period = ((await c.get('/service-prices')).body.items as any[]).find((i) => i.categoryId === categoryId).current;
    expect((await c.patch(`/service-prices/${categoryId}/periods/${period.id}`, { amount: 20_000 })).status).toBe(200);
    expect((await serviceCharges(id)).map((r) => r.amount)).toEqual([10_000]);
    await doneTask({ clientId: id, categoryId });
    expect((await serviceCharges(id)).map((r) => r.amount)).toEqual([10_000, 20_000]);
    expect((await c.del(`/service-prices/${categoryId}/periods/${period.id}`)).status).toBe(200);
    await doneTask({ clientId: id, categoryId });
    expect((await serviceCharges(id)).map((r) => r.amount)).toEqual([10_000, 20_000]);
  });

  it('cobrança excluída no financeiro não volta ao reabrir e concluir de novo', async () => {
    setToday('2026-12-08');
    const id = await newClient({ contractStartDate: '2025-01-01' });
    const categoryId = await pricedCategory(10_000);
    const taskId = await doneTask({ clientId: id, categoryId });
    const [tx] = (await admin().execute(sql`select id from transactions where contact_id = ${id}`)) as unknown as { id: string }[];
    expect((await c.del(`/transactions/${tx!.id}`)).status).toBeLessThan(300);
    await c.patch(`/tasks/${taskId}/status`, { status: 'todo', reason: 'refazer' });
    await c.patch(`/tasks/${taskId}/status`, { status: 'done' });
    expect(await serviceCharges(id)).toEqual([]);
  });

  it('vencimento junto do honorário: com nova vigência começando no mês, vale o dia do honorário que vence (competência anterior)', async () => {
    // Hoje 05/10/2026. Vigência 0 (dia 10) até 30/09; vigência 1 (dia 25) desde 01/10.
    setToday('2026-10-05');
    const id = await newClient({ contractStartDate: '2025-10-01' });
    await addFee(id, { dueDay: 10 });
    await addFee(id, { startDate: '2026-10-01', dueDay: 25 }); // = dia seguinte ao fim da vigência 0
    // O próximo honorário a vencer é o da competência 09/2026 (vigência 0, dia 10 → 13/10, após o feriado de 12/10).
    const sept = (await generate('2026-09', id)).created;
    expect(sept.dueDate).toBe('2026-10-13');
    await doneTask({ clientId: id, categoryId: await pricedCategory(10_000) });
    expect((await serviceCharges(id))[0].date).toBe(sept.dueDate);
  });

  it('cliente inativo: a conclusão de tarefa gera cobrança? (registro do comportamento)', async () => {
    setToday('2026-12-08');
    const id = await newClient({ contractStartDate: '2025-01-01' });
    await addFee(id, { startDate: '2025-01-01', endDate: '2027-12-31', dueDay: 10 });
    const categoryId = await pricedCategory(10_000);
    const departmentId = await ownDepartment(c);
    const t = await c.post('/tasks', { title: 'Baixa', assigneeId: c.userId, departmentId, priority: 'medium', clientId: id, categoryId });
    expect(t.status).toBe(201);
    const inact = await c.post(`/clients/${id}/inactivate`, { date: '2026-11-30', reason: 'company_closure' });
    expect(inact.status, JSON.stringify(inact.body)).toBeLessThan(300);
    expect((await c.patch(`/tasks/${t.body.id}/status`, { status: 'done' })).status).toBe(200);
    const rows = await serviceCharges(id);
    // Registrado: cobra mesmo inativo (doc não diz). Vencimento cai no dia da última vigência.
    expect(rows).toMatchObject([{ amount: 10_000, date: '2026-12-10' }]);
  });

  it('descrição da cobrança usa a razão social (decisão de 08/12/2026: internamente só a razão social)', async () => {
    setToday('2026-12-08');
    const id = await newClient({ contractStartDate: '2025-01-01', name: 'Padaria Pão Quente Ltda', tradeName: 'Pão Quente' });
    await doneTask({ clientId: id, categoryId: await pricedCategory(10_000) });
    expect((await serviceCharges(id))[0].description).toBe('Alteração contratual - Padaria Pão Quente Ltda');
  });
});
