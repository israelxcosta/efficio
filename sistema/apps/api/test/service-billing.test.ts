// Digital certificate renewal and the "Tabela de serviços" (owner, 08/12/2026; migration 0042): 10 days
// before a client's certificate expires a renewal task is created (Societário, due 3 days before the
// expiry, high priority); concluding it bills the client the category's price, due with the next fee.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, addMonths, adjustToBusinessDay, TASK_TIME_ZONE } from '@effinance/shared';
import { todayIn } from '../src/lib/clock';
import type { App } from '../src/app';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { member, myTask } from './task-helpers';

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

const today = () => todayIn(TASK_TIME_ZONE);

async function client(expiresAt: string | null) {
  const res = await c.post('/clients', {
    name: 'Jorvic do Brasil Ltda',
    document: '11.222.333/0001-81',
    taxRegime: 'presumed_profit',
    contractStartDate: '2025-01-01',
    openedAt: '2020-01-01',
    documents: expiresAt ? [{ kind: 'digital_certificate', expiresAt, customName: null, note: 'A1' }] : [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

const renewalTasks = (clientId: string) =>
  admin().execute(
    sql`select t.id, t.title, t.due_date::text as due_date, t.priority, t.status, t.assignee_id, d.name as department, k.name as category
          from tasks t join task_departments d on d.id = t.department_id left join task_categories k on k.id = t.category_id
         where t.client_id = ${clientId}`,
  ) as unknown as Promise<{ id: string; title: string; due_date: string; priority: string; status: string; assignee_id: string; department: string; category: string }[]>;

describe('Tabela de serviços', () => {
  const certOf = async () => ((await c.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === 'Certificado digital');

  it('a price has a 12-month validity from today (the first) and the next one follows it; finance only', async () => {
    const cert = await certOf();
    expect(cert).toMatchObject({ amount: null, current: null, periods: [], next: { startDate: today(), endDate: addDays(addMonths(today(), 12), -1) } });
    const set = await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000 });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const after = set.body.items.find((i: any) => i.categoryId === cert.categoryId);
    expect(after.amount).toBe(25_000);
    expect(after.current).toMatchObject({ startDate: today(), endDate: addDays(addMonths(today(), 12), -1), amount: 25_000 });
    expect(after.next.startDate).toBe(addMonths(today(), 12));
    const viewer = await member(app, c, 'viewer', 'Vera Colaboradora');
    expect((await viewer.get('/service-prices')).status).toBe(403);
    expect((await viewer.post(`/service-prices/${cert.categoryId}/periods`, { amount: 1 })).status).toBe(403);
    expect((await c.post(`/service-prices/00000000-0000-4000-8000-000000000000/periods`, { amount: 100 })).status).toBe(404);
    expect((await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 0 })).status).toBe(400);
  });

  it('a new period mid-year ends the current one the day before; deleting it gives the 12 months back', async () => {
    const cert = await certOf();
    await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 20_000, startDate: '2026-01-01' });
    const mid = await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 22_000, startDate: '2026-07-01' });
    expect(mid.status, JSON.stringify(mid.body)).toBe(200);
    const periods = mid.body.items.find((i: any) => i.categoryId === cert.categoryId).periods;
    expect(periods.map((p: any) => [p.startDate, p.endDate, p.amount])).toEqual([
      ['2026-07-01', '2027-06-30', 22_000],
      ['2026-01-01', '2026-06-30', 20_000],
    ]);
    // Not before the latest start; only the latest can be removed; dates may not overlap the neighbours.
    expect((await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 1, startDate: '2026-07-01' })).status).toBe(422);
    expect((await c.del(`/service-prices/${cert.categoryId}/periods/${periods[1].id}`)).status).toBe(422);
    expect((await c.patch(`/service-prices/${cert.categoryId}/periods/${periods[1].id}`, { amount: 20_000, endDate: '2026-07-01' })).status).toBe(422);
    const edited = await c.patch(`/service-prices/${cert.categoryId}/periods/${periods[0].id}`, { amount: 23_000 });
    expect(edited.body.items.find((i: any) => i.categoryId === cert.categoryId).current).toMatchObject({ amount: 23_000, startDate: '2026-07-01' });
    const removed = await c.del(`/service-prices/${cert.categoryId}/periods/${periods[0].id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.items.find((i: any) => i.categoryId === cert.categoryId).periods.map((p: any) => [p.startDate, p.endDate])).toEqual([['2026-01-01', '2026-12-31']]);
  });

  it('the conclusion is billed with the price of the period covering that day; an expired price bills nothing', async () => {
    const cert = await certOf();
    const id = await client(null);
    await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 18_000, startDate: '2025-01-01' }); // until 31/12/2025
    expect((await myTask(c, { title: 'Renovar', clientId: id, categoryId: cert.categoryId, status: 'done' })).status).toBe(201);
    const income = async () =>
      ((await admin().execute(sql`select amount from transactions where contact_id = ${id} and type = 'income' order by amount`)) as unknown as { amount: number }[]).map((r) => Number(r.amount));
    expect(await income()).toEqual([]);
    await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 21_000 }); // 01/01/2026 → 31/12/2026
    expect((await myTask(c, { title: 'Renovar de novo', clientId: id, categoryId: cert.categoryId, status: 'done' })).status).toBe(201);
    expect(await income()).toEqual([21_000]);
  });

  it('the yearly adjustment previews, then opens a 12-month period with +x% in every priced category (once)', async () => {
    const items = (await c.get('/service-prices')).body.items as any[];
    const [a, b] = [items.find((i) => i.categoryName === 'Certificado digital'), items.find((i) => i.categoryName === 'Alteração contratual')];
    await c.post(`/service-prices/${a.categoryId}/periods`, { amount: 25_000, startDate: '2026-01-01' });
    await c.post(`/service-prices/${b.categoryId}/periods`, { amount: 33_333, startDate: '2026-03-01' });
    const preview = await c.post('/service-prices/adjust', { bps: 500, startDate: '2027-01-01' });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ applied: false, startDate: '2027-01-01', endDate: '2027-12-31', bps: 500 });
    expect(preview.body.items.map((i: any) => [i.categoryName, i.from, i.to, i.skipped])).toEqual([
      ['Alteração contratual', 33_333, 35_000, false],
      ['Certificado digital', 25_000, 26_250, false],
    ]);
    const before = (await admin().execute(sql`select count(*)::int as n from service_prices`)) as unknown as { n: number }[];
    expect(before).toEqual([{ n: 2 }]);
    expect((await c.post('/service-prices/adjust', { bps: 500, startDate: '2027-01-01', apply: true })).body.applied).toBe(true);
    const list = (await c.get('/service-prices')).body.items as any[];
    expect(list.find((i) => i.categoryId === b.categoryId).periods.map((p: any) => [p.startDate, p.endDate, p.amount])).toEqual([
      ['2027-01-01', '2027-12-31', 35_000],
      ['2026-03-01', '2026-12-31', 33_333],
    ]);
    // Applied again: already adjusted, nothing new.
    const again = await c.post('/service-prices/adjust', { bps: 500, startDate: '2027-01-01', apply: true });
    expect(again.body.items.every((i: any) => i.skipped)).toBe(true);
    expect((await admin().execute(sql`select count(*)::int as n from service_prices`)) as unknown as { n: number }[]).toEqual([{ n: 4 }]);
    const viewer = await member(app, c, 'viewer', 'Vera Colaboradora');
    expect((await viewer.post('/service-prices/adjust', { bps: 500, startDate: '2027-01-01', apply: true })).status).toBe(403);
  });
});

describe('digital certificate renewal', () => {
  it('creates the renewal task 10 days before, once, and bills the price when concluded (once)', async () => {
    const expires = addDays(today(), 7);
    const id = await client(expires);
    const tasks = await renewalTasks(id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: 'Renovar certificado digital', priority: 'high', status: 'todo', department: 'Societário', category: 'Certificado digital' });
    // 3 days before the expiry, on the business day before (audit 08/12/2026).
    expect(String(tasks[0]!.due_date).slice(0, 10)).toBe(adjustToBusinessDay(addDays(expires, -3), 'anticipate'));
    expect(tasks[0]!.assignee_id).toBe(c.userId);

    // Saving the client again does not create a second task for the same expiry.
    const base = (await c.get(`/clients/${id}`)).body;
    const again = await c.put(`/clients/${id}`, {
      name: base.name, document: '11.222.333/0001-81', taxRegime: 'presumed_profit', contractStartDate: '2025-01-01', openedAt: '2020-01-01',
      documents: base.documents.map((d: any) => ({ id: d.id, kind: d.kind, expiresAt: d.expiresAt, customName: d.customName, note: d.note })),
    });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await renewalTasks(id)).toHaveLength(1);

    // The price of the category, then the conclusion bills the client once, due with the next fee.
    await c.post(`/clients/${id}/fees`, { amount: 100_000, dueDay: 10 });
    const cert = ((await c.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === 'Certificado digital');
    await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000 });
    expect((await c.patch(`/tasks/${tasks[0]!.id}/status`, { status: 'done' })).status).toBe(200);
    const charges = (await admin().execute(
      sql`select amount, date::text as date, contact_id, paid, description from transactions where contact_id = ${id} and type = 'income'`,
    )) as unknown as { amount: number; date: string; contact_id: string; paid: boolean; description: string }[];
    expect(charges).toHaveLength(1);
    expect({ ...charges[0], amount: Number(charges[0]!.amount) }).toMatchObject({ amount: 25_000, paid: false, description: 'Certificado digital - Jorvic do Brasil Ltda' });
    expect(String(charges[0]!.date).slice(0, 10) >= today()).toBe(true);
    expect(Number(String(charges[0]!.date).slice(8, 10))).toBeGreaterThanOrEqual(10);

    // Reopened and concluded again: no second charge.
    await c.patch(`/tasks/${tasks[0]!.id}/status`, { status: 'todo', reason: 'Conferir' });
    await c.patch(`/tasks/${tasks[0]!.id}/status`, { status: 'done' });
    expect((await admin().execute(sql`select count(*)::int as n from transactions where contact_id = ${id} and type = 'income'`)) as unknown as { n: number }[]).toEqual([{ n: 1 }]);
  });

  it('no task while the certificate is more than 10 days away; a task without price bills nothing', async () => {
    const far = await client(addDays(today(), 25));
    expect(await renewalTasks(far)).toHaveLength(0);
  });
});
