// Conta padrão (dono, 14/12/2026): uma conta marcada como padrão por escritório; os honorários gerados e as
// cobranças de serviço ao concluir tarefa já saem vinculados a ela (antes saíam sem conta).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createTestApp, registerUser, resetDb, type Client } from './helpers';
import { createClient } from './task-helpers';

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

const account = async (name: string, extra: Record<string, unknown> = {}) => {
  const res = await c.post('/accounts', { name, type: 'checking', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; isDefault: boolean };
};
const defaults = async () => ((await c.get('/accounts')).body as { name: string; isDefault: boolean }[]).filter((a) => a.isDefault).map((a) => a.name);

describe('conta padrão', () => {
  it('só uma por escritório: marcar outra desmarca a anterior; arquivar tira o padrão', async () => {
    const bradesco = await account('Bradesco', { isDefault: true });
    expect(bradesco.isDefault).toBe(true);
    const inter = await account('Inter');
    expect(await defaults()).toEqual(['Bradesco']);
    expect((await c.put(`/accounts/${inter.id}`, { name: 'Inter', type: 'checking', isDefault: true })).body.isDefault).toBe(true);
    expect(await defaults()).toEqual(['Inter']);
    expect((await c.put(`/accounts/${inter.id}`, { name: 'Inter', type: 'checking', isDefault: true, archived: true })).body.isDefault).toBe(false);
    expect(await defaults()).toEqual([]);
  });

  it('honorários gerados e cobrança de serviço saem na conta padrão; sem padrão, sem conta', async () => {
    const id = await createClient(c, { name: 'Padaria Pão Dourado Ltda', contractStartDate: '2025-01-10' });
    expect((await c.post(`/clients/${id}/fees`, { amount: 100_000, dueDay: 10 })).status).toBeLessThan(300);
    const bradesco = await account('Bradesco', { isDefault: true });
    expect((await c.post('/fee-charges/generate', { competence: '2025-09' })).status).toBeLessThan(300);

    const cert = ((await c.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === 'Certificado digital');
    await c.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000, startDate: '2026-01-01' });
    await c.post('/tasks/departments', { name: 'Geral', memberIds: [c.userId] });
    expect((await c.post('/tasks', { title: 'Renovar', clientId: id, categoryId: cert.categoryId, assigneeId: c.userId, status: 'done' })).status).toBe(201);

    const incomes = (await c.get('/transactions?type=income&pageSize=50')).body.items as { description: string; accountId: string | null }[];
    expect(incomes.map((t) => [t.description.split(' - ')[0], t.accountId]).sort()).toEqual([
      ['Certificado digital', bradesco.id],
      ['Honorários ref. 09/2025', bradesco.id],
    ]);

    await c.put(`/accounts/${bradesco.id}`, { name: 'Bradesco', type: 'checking', isDefault: false });
    expect((await c.post('/fee-charges/generate', { competence: '2025-10' })).status).toBeLessThan(300);
    const october = ((await c.get('/transactions?type=income&pageSize=50')).body.items as any[]).find((t) => t.description.includes('10/2025'));
    expect(october.accountId).toBeNull();
  });
});
