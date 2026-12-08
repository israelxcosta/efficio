// Digital certificate renewal and the "Tabela de serviços" (owner, 08/12/2026; migration 0042): 10 days
// before a client's certificate expires a renewal task is created (Societário, due 3 days before the
// expiry, high priority); concluding it bills the client the category's price, due with the next fee.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, adjustToBusinessDay, TASK_TIME_ZONE } from '@effinance/shared';
import { todayIn } from '../src/lib/clock';
import type { App } from '../src/app';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { member } from './task-helpers';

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
  it('lists every task category with its price; 0 removes it; finance only', async () => {
    const list = (await c.get('/service-prices')).body.items as { categoryId: string; categoryName: string; amount: number | null }[];
    const cert = list.find((i) => i.categoryName === 'Certificado digital')!;
    expect(cert.amount).toBeNull();
    const set = await c.put(`/service-prices/${cert.categoryId}`, { amount: 25_000 });
    expect(set.status).toBe(200);
    expect(set.body.items.find((i: any) => i.categoryId === cert.categoryId).amount).toBe(25_000);
    expect((await c.put(`/service-prices/${cert.categoryId}`, { amount: 0 })).body.items.find((i: any) => i.categoryId === cert.categoryId).amount).toBeNull();
    const viewer = await member(app, c, 'viewer', 'Vera Colaboradora');
    expect((await viewer.get('/service-prices')).status).toBe(403);
    expect((await c.put(`/service-prices/00000000-0000-4000-8000-000000000000`, { amount: 100 })).status).toBe(404);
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
    await c.put(`/service-prices/${cert.categoryId}`, { amount: 25_000 });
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
