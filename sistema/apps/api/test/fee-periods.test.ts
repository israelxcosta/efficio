// Fee periods with their own dates (owner, 08/12/2026; migration 0041): 12 months by default, editable
// with the pencil; a new period starting inside the current one ends it the day before (a change of
// regime mid-year); the due day lives on the period (moved from the client).

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createTestApp, registerUser, resetDb, type Client } from './helpers';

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

const VALUES = { amount: 100_000, employeeFee: 0, discountBps: 0, feeExempt: false, employeeFeeExempt: false };

async function client(contractStartDate = '2025-12-01', feeDueDay = 15) {
  const res = await c.post('/clients', {
    name: 'Jorvic do Brasil Ltda',
    document: '11.222.333/0001-81',
    taxRegime: 'presumed_profit',
    contractStartDate,
    openedAt: '2020-01-01',
    feeDueDay,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

describe('fee periods with their own dates', () => {
  it('fills 12 months, ends the current one early for a new one mid-year, and keeps the due day', async () => {
    const id = await client();
    const first = await c.post(`/clients/${id}/fees`, VALUES);
    expect(first.body).toMatchObject({ index: 0, startDate: '2025-12-01', endDate: '2026-11-30', dueDay: 15 });
    expect((await c.get(`/clients/${id}/fees`)).body.next).toMatchObject({ index: 1, startDate: '2026-12-01', endDate: '2027-11-30' });

    // Change of regime on 01/06/2026: the new period starts then, for 12 months; the first ends on 31/05.
    const second = await c.post(`/clients/${id}/fees`, { ...VALUES, amount: 150_000, startDate: '2026-06-01', dueDay: 20 });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body).toMatchObject({ index: 1, startDate: '2026-06-01', endDate: '2027-05-31', dueDay: 20, amount: 150_000 });
    const list = (await c.get(`/clients/${id}/fees`)).body;
    expect(list.items.map((f: any) => [f.index, f.startDate, f.endDate])).toEqual([
      [1, '2026-06-01', '2027-05-31'],
      [0, '2025-12-01', '2026-05-31'],
    ]);
    // Generating November's fee uses the period in force (the new one) and its due day.
    const gen = await c.post('/fee-charges/generate', { competence: '2026-11', dryRun: true });
    expect(gen.body.created[0]).toMatchObject({ amount: 150_000, dueDate: '2026-12-21' });

    // A start on or before the current one's start is refused.
    expect((await c.post(`/clients/${id}/fees`, { ...VALUES, startDate: '2026-06-01' })).status).toBe(422);
  });

  it('the pencil: dates editable without overlapping the neighbours', async () => {
    const id = await client();
    const first = (await c.post(`/clients/${id}/fees`, VALUES)).body;
    const second = (await c.post(`/clients/${id}/fees`, VALUES)).body;
    expect(second).toMatchObject({ startDate: '2026-12-01', endDate: '2027-11-30' });
    // End the first earlier, then start the second right after it.
    expect((await c.put(`/clients/${id}/fees/${first.id}`, { ...VALUES, startDate: '2025-12-01', endDate: '2026-10-31' })).body.endDate).toBe('2026-10-31');
    expect((await c.put(`/clients/${id}/fees/${second.id}`, { ...VALUES, startDate: '2026-11-01', endDate: '2027-10-31' })).status).toBe(200);
    // Overlaps are refused, with the reason.
    const overlap = await c.put(`/clients/${id}/fees/${second.id}`, { ...VALUES, startDate: '2026-10-15', endDate: '2027-10-31' });
    expect(overlap.status).toBe(422);
    expect(overlap.body.message).toMatch(/anterior vai até 31\/10\/2026/);
    expect((await c.put(`/clients/${id}/fees/${first.id}`, { ...VALUES, startDate: '2025-12-01', endDate: '2026-11-15' })).status).toBe(422);
    // The end before the start is refused by the schema.
    expect((await c.put(`/clients/${id}/fees/${first.id}`, { ...VALUES, startDate: '2026-01-01', endDate: '2025-12-31' })).status).toBe(400);
  });

  it('a new contract start moves the periods only while their dates were never changed', async () => {
    const id = await client();
    await c.post(`/clients/${id}/fees`, VALUES);
    const base = (await c.get(`/clients/${id}`)).body;
    const input = { name: base.name, document: '11.222.333/0001-81', taxRegime: 'presumed_profit', openedAt: '2020-01-01', contractStartDate: '2026-01-01' };
    expect((await c.put(`/clients/${id}`, input)).status).toBe(200);
    expect((await c.get(`/clients/${id}/fees`)).body.items[0]).toMatchObject({ startDate: '2026-01-01', endDate: '2026-12-31' });
    // Once edited by hand, the dates stay.
    const fee = (await c.get(`/clients/${id}/fees`)).body.items[0];
    await c.put(`/clients/${id}/fees/${fee.id}`, { ...VALUES, startDate: '2026-01-01', endDate: '2026-09-30' });
    expect((await c.put(`/clients/${id}`, { ...input, contractStartDate: '2026-02-01' })).status).toBe(200);
    expect((await c.get(`/clients/${id}/fees`)).body.items[0]).toMatchObject({ startDate: '2026-01-01', endDate: '2026-09-30' });
  });
});
