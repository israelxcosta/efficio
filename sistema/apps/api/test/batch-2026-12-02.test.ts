// Owner's requests of 02/12/2026 (afternoon): move/delete subcategories, fee exemption in a period,
// standard task categories of an accounting office and the official CNAE description.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TASK_CATEGORY_DEFAULTS } from '@effinance/shared';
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

describe('subcategories: move to another main category and delete', () => {
  it('moving takes the entries along; deleting keeps them in the main category', async () => {
    const travel = (await c.post('/categories', { name: 'Viagem', type: 'expense' })).body;
    const office = (await c.post('/categories', { name: 'Escritório', type: 'expense' })).body;
    const income = (await c.post('/categories', { name: 'Receitas extras', type: 'income' })).body;
    const hotel = (await c.post('/categories', { name: 'Hospedagem', type: 'expense', parentId: travel.id })).body;
    const tx = await c.post('/transactions', { type: 'expense', description: 'Hotel', amount: 50000, date: '2026-10-10', categoryId: travel.id, subcategoryId: hotel.id });
    expect(tx.status, JSON.stringify(tx.body)).toBe(201);
    const txId = (Array.isArray(tx.body) ? tx.body[0] : tx.body).id;

    expect((await c.put(`/categories/${travel.id}`, { name: 'Viagem', parentId: office.id })).status).toBe(422);
    expect((await c.put(`/categories/${hotel.id}`, { name: 'Hospedagem', parentId: income.id })).status).toBe(422);
    const moved = await c.put(`/categories/${hotel.id}`, { name: 'Hospedagem', parentId: office.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.parentId).toBe(office.id);
    let entry = (await c.get(`/transactions/${txId}`)).body;
    expect({ categoryId: entry.categoryId ?? entry.category?.id, subcategoryId: entry.subcategoryId ?? entry.subcategory?.id }).toEqual({ categoryId: office.id, subcategoryId: hotel.id });

    expect((await c.del(`/categories/${hotel.id}`)).status).toBe(204);
    entry = (await c.get(`/transactions/${txId}`)).body;
    expect({ categoryId: entry.categoryId ?? entry.category?.id, subcategoryId: entry.subcategoryId ?? entry.subcategory?.id ?? null }).toEqual({ categoryId: office.id, subcategoryId: null });
    // A main category with entries still cannot be deleted.
    expect((await c.del(`/categories/${office.id}`)).status).toBe(409);
  });
});

describe('fee exemption in a period', () => {
  it('an exempt client is skipped by "Gerar honorários"; the fee per employee can be exempt alone', async () => {
    const free = await createClient(c, { name: 'Associação Amigos Ltda', tradeName: 'Amigos', contractStartDate: '2026-01-10' });
    const paying = await createClient(c, { name: 'Padaria Aurora Ltda', tradeName: 'Aurora', contractStartDate: '2026-01-10' });
    expect((await c.post(`/clients/${paying}/fees`, { amount: 0 })).status).toBe(400);
    const exempt = await c.post(`/clients/${free}/fees`, { amount: 90000, employeeFee: 3000, discountBps: 500, feeExempt: true, employeeFeeExempt: true });
    expect(exempt.status, JSON.stringify(exempt.body)).toBe(201);
    expect(exempt.body).toMatchObject({ amount: 0, employeeFee: 0, discountBps: 0, feeExempt: true, employeeFeeExempt: true });
    expect((await c.post(`/clients/${paying}/fees`, { amount: 80000, employeeFee: 3000, employeeFeeExempt: true })).body).toMatchObject({ amount: 80000, employeeFee: 0, employeeFeeExempt: true });

    const run = await c.post('/fee-charges/generate', { competence: '2026-10' });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    expect(run.body.created.map((x: { name: string }) => x.name)).toEqual(['Aurora']);
    expect(run.body.skipped).toContainEqual({ clientId: free, name: 'Amigos', reason: 'exempt' });
    const feeTx = run.body.created[0].transactionId as string;
    const employees = await c.post(`/fee-charges/${feeTx}/employees`, { employees: 3 });
    expect(employees.status).toBe(422);
    expect(employees.body.message).toContain('isento da taxa por empregado');
  });
});

describe('standard task categories', () => {
  it('creates the missing ones once (by name); only who manages registries may', async () => {
    expect((await c.post('/tasks/categories', { name: 'folha de pagamento', icon: 'banknote' })).status).toBe(201);
    const first = await c.post('/tasks/categories/defaults');
    expect(first.status).toBe(201);
    expect(first.body.created).toBe(TASK_CATEGORY_DEFAULTS.length - 1);
    expect((await c.post('/tasks/categories/defaults')).body.created).toBe(0);
    const list = (await c.get('/tasks/categories')).body as { name: string; isRework: boolean }[];
    expect(list).toHaveLength(TASK_CATEGORY_DEFAULTS.length);
    expect(list.find((x) => x.name === 'Retrabalho')?.isRework).toBe(true);
    const viewer = await member(app, c, 'viewer', 'Carla');
    expect((await viewer.post('/tasks/categories/defaults')).status).toBe(403);
  });
});

describe('CNAE (official IBGE table)', () => {
  it('the 7 digits (with or without mask) give the code and description', async () => {
    const found = await c.get('/cnae/4752-1%2F00');
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toEqual({
      code: '4752-1/00',
      description: 'Comércio varejista especializado de equipamentos de telefonia e comunicação',
      label: '4752-1/00 — Comércio varejista especializado de equipamentos de telefonia e comunicação',
    });
    expect((await c.get('/cnae/6920601')).body.label).toBe('6920-6/01 — Atividades de contabilidade');
    expect((await c.get('/cnae/9999999')).status).toBe(404);
    expect((await c.get('/cnae/123')).status).toBe(400);
  });
});
