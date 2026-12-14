// Contas a receber: ordenar pela descrição (ordem alfabética, sem diferenciar maiúsculas), vencimento e valor (14/12/2026).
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

describe('ordem da lista de lançamentos', () => {
  it('descrição A→Z e Z→A, vencimento e valor', async () => {
    for (const [description, amount, date] of [['beta', 300, '2026-11-10'], ['Alfa', 100, '2026-11-20'], ['gama', 200, '2026-11-05']] as const) {
      expect((await c.post('/transactions', { type: 'income', description, amount, date })).status).toBe(201);
    }
    const order = async (sort: string) =>
      ((await c.get(`/transactions?type=income&from=2026-11-01&to=2026-11-30&sort=${sort}`)).body.items as { description: string }[]).map((t) => t.description);
    expect(await order('description_asc')).toEqual(['Alfa', 'beta', 'gama']);
    expect(await order('description_desc')).toEqual(['gama', 'beta', 'Alfa']);
    expect(await order('date_asc')).toEqual(['gama', 'beta', 'Alfa']);
    expect(await order('amount_desc')).toEqual(['beta', 'gama', 'Alfa']);
  });
});
