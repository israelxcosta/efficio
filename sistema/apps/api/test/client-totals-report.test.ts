// Conferência por cliente (dono, 14/12/2026): total lançado a receber de cada cliente no período (pelo
// vencimento), separado em honorários, empregados e demais lançamentos, com o recebido e o em aberto. E o
// honorário com "+ Empregados" é uma cobrança só: baixar o honorário baixa a folha junto.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createTestApp, registerUser, resetDb, type Client } from './helpers';
import { createClient, member } from './task-helpers';

let app: App;
let c: Client;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  c = await registerUser(app, 'Ana Dona');
});

async function seed() {
  const padaria = await createClient(c, { name: 'Padaria Pão Dourado Ltda', contractStartDate: '2025-01-10' });
  const tecnova = await createClient(c, { name: 'Tecnova Sistemas Ltda', contractStartDate: '2025-01-10' });
  await c.post(`/clients/${padaria}/fees`, { amount: 80_000, employeeFee: 3_000, dueDay: 15 });
  await c.post(`/clients/${tecnova}/fees`, { amount: 120_000, dueDay: 15 });
  await c.post('/fee-charges/generate', { competence: '2025-10' });
  const fee = ((await c.get('/transactions?type=income&pageSize=50')).body.items as any[]).find((t) => t.contactId === padaria && t.feeKind === 'fee');
  expect((await c.post(`/fee-charges/${fee.id}/employees`, { employees: 5 })).status).toBeLessThan(300);
  await c.post('/transactions', { type: 'income', description: 'Certificado digital', amount: 25_000, date: '2025-11-15', contactId: tecnova });
  return { padaria, tecnova, fee: fee.id as string };
}

describe('conferência por cliente', () => {
  it('totais por cliente: honorários, empregados, outros, total, recebido e em aberto', async () => {
    const s = await seed();
    const res = await c.get('/reports/client-totals?from=2025-11-01&to=2025-11-30');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Dia 15/11/2025 é sábado: o honorário vence na segunda, 17/11; o certificado ficou no dia 15.
    expect(res.body.items).toEqual([
      { client: { id: s.padaria, name: 'Padaria Pão Dourado Ltda' }, document: expect.stringMatching(/\d{2}\.?\d{3}/), dues: [{ date: '2025-11-17', amount: 95_000, open: 95_000 }], fees: 80_000, employees: 15_000, employeeCount: 5, others: 0, total: 95_000, received: 0, open: 95_000, entries: 2 },
      { client: { id: s.tecnova, name: 'Tecnova Sistemas Ltda' }, document: expect.stringMatching(/\d{2}\.?\d{3}/), dues: [{ date: '2025-11-15', amount: 25_000, open: 25_000 }, { date: '2025-11-17', amount: 120_000, open: 120_000 }], fees: 120_000, employees: 0, employeeCount: 0, others: 25_000, total: 145_000, received: 0, open: 145_000, entries: 2 },
    ]);
    expect(res.body.total).toEqual({ fees: 200_000, employees: 15_000, others: 25_000, total: 240_000, received: 0, open: 240_000 });
    const viewer = await member(app, c, 'viewer', 'Carla');
    expect((await viewer.get('/reports/client-totals?from=2025-11-01&to=2025-11-30')).status).toBe(403);
  });

  it('dias de vencimento do período e filtro por um dia (dono, 14/12/2026)', async () => {
    const s = await seed();
    await c.post('/transactions', { type: 'income', description: 'Alteração contratual', amount: 40_000, date: '2025-11-20', contactId: s.padaria });
    const all = await c.get('/reports/client-totals?from=2025-11-01&to=2025-11-30');
    const days = all.body.dueDates as { date: string; clients: number; total: number }[];
    expect(days.map((d) => d.date)).toEqual([...days.map((d) => d.date)].sort());
    expect(days.find((d) => d.date === '2025-11-20')).toEqual({ date: '2025-11-20', clients: 1, total: 40_000 });
    expect(days.reduce((sum, d) => sum + d.total, 0)).toBe(all.body.total.total);
    const one = await c.get('/reports/client-totals?from=2025-11-01&to=2025-11-30&dueDate=2025-11-20');
    expect(one.status).toBe(200);
    expect(one.body.items).toEqual([
      { client: { id: s.padaria, name: 'Padaria Pão Dourado Ltda' }, document: expect.any(String), dues: [{ date: '2025-11-20', amount: 40_000, open: 40_000 }], fees: 0, employees: 0, employeeCount: 0, others: 40_000, total: 40_000, received: 0, open: 40_000, entries: 1 },
    ]);
    expect(one.body.total.total).toBe(40_000);
    // A lista de dias é a do período inteiro, para trocar de dia sem perder as opções.
    expect(one.body.dueDates).toEqual(days);
    // Dia fora do período: 400.
    expect((await c.get('/reports/client-totals?from=2025-11-01&to=2025-11-30&dueDate=2025-12-05')).status).toBe(400);
  });

  it('baixar o honorário baixa a folha junto; desfazer reabre os dois', async () => {
    const s = await seed();
    expect((await c.patch(`/transactions/${s.fee}/paid`, { paid: true, paidAt: '2025-11-14' })).status).toBe(200);
    const rows = ((await c.get('/transactions?type=income&pageSize=50')).body.items as any[]).filter((t) => t.contactId === s.padaria);
    expect(rows.map((t) => [t.feeKind, t.paid, t.paidAt]).sort()).toEqual([
      ['employees', true, '2025-11-14'],
      ['fee', true, '2025-11-14'],
    ]);
    const report = (await c.get('/reports/client-totals?from=2025-11-01&to=2025-11-30')).body.items[0];
    expect(report).toMatchObject({ received: 95_000, open: 0, dues: [{ date: '2025-11-17', amount: 95_000, open: 0 }] });
    await c.patch(`/transactions/${s.fee}/paid`, { paid: false });
    const reopened = ((await c.get('/transactions?type=income&pageSize=50')).body.items as any[]).filter((t) => t.contactId === s.padaria);
    expect(reopened.every((t) => t.paid === false)).toBe(true);
  });

  it('vencimentos por cliente com o que falta de cada um, para a situação da tela (18/12/2026)', async () => {
    const s = await seed();
    await c.post('/transactions', { type: 'income', description: 'Alteração contratual', amount: 40_000, date: '2025-11-20', contactId: s.padaria });
    await c.patch(`/transactions/${s.fee}/paid`, { paid: true, paidAt: '2025-11-15' });
    const res = await c.get('/reports/client-totals?from=2025-11-01&to=2025-11-30');
    const padaria = res.body.items.find((i: any) => i.client.id === s.padaria);
    expect(padaria.dues).toEqual([
      { date: '2025-11-17', amount: 95_000, open: 0 },
      { date: '2025-11-20', amount: 40_000, open: 40_000 },
    ]);
    expect(padaria).toMatchObject({ total: 135_000, received: 95_000, open: 40_000, entries: 3 });
    // A soma dos vencimentos fecha com o total do cliente.
    for (const i of res.body.items as any[]) expect(i.dues.reduce((a: number, d: any) => a + d.amount, 0)).toBe(i.total);
  });
});
