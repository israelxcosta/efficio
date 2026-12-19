// Contas a receber: ordenar pela descrição (ordem alfabética, sem diferenciar maiúsculas), vencimento e valor (14/12/2026).
// Contas a pagar/receber: categoria, cliente/fornecedor e conta, sem diferenciar acentos (19/12/2026).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createAccount, createTestApp, registerUser, resetDb, type Client } from './helpers';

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

  it('acentos não mudam a ordem alfabética da descrição', async () => {
    for (const [description, date] of [['Ótica', '2026-11-01'], ['abacate', '2026-11-02'], ['Água', '2026-11-03'], ['Oficina', '2026-11-04']] as const) {
      expect((await c.post('/transactions', { type: 'expense', description, amount: 100, date })).status).toBe(201);
    }
    const res = await c.get('/transactions?type=expense&from=2026-11-01&to=2026-11-30&sort=description_asc');
    expect((res.body.items as { description: string }[]).map((t) => t.description)).toEqual(['abacate', 'Água', 'Oficina', 'Ótica']);
  });

  it('categoria, cliente/fornecedor e conta; sem o dado vai para o fim nos dois sentidos', async () => {
    const cat = async (name: string) => (await c.post('/categories', { name, type: 'expense' })).body.id as string;
    const contact = async (name: string) => (await c.post('/contacts', { name })).body.id as string;
    const [ensino, agua, zelo] = [await cat('Ensino'), await cat('Água e luz'), await cat('Zeladoria')];
    const [bruno, alvaro] = [await contact('Bruno Papelaria'), await contact('Álvaro Serviços')];
    const [itau, bradesco] = [await createAccount(c, { name: 'Itaú' }), await createAccount(c, { name: 'Bradesco' })];
    const rows = [
      { description: 'um', categoryId: ensino, contactId: bruno, accountId: itau, date: '2026-11-03' },
      { description: 'dois', categoryId: agua, contactId: undefined, accountId: bradesco, date: '2026-11-02' },
      { description: 'tres', categoryId: zelo, contactId: alvaro, accountId: undefined, date: '2026-11-01' },
      { description: 'quatro', categoryId: undefined, contactId: undefined, accountId: undefined, date: '2026-11-04' },
    ];
    for (const r of rows) expect((await c.post('/transactions', { type: 'expense', amount: 100, ...r })).status).toBe(201);
    const order = async (sort: string) =>
      ((await c.get(`/transactions?type=expense&from=2026-11-01&to=2026-11-30&sort=${sort}`)).body.items as { description: string }[]).map((t) => t.description);
    expect(await order('category_asc')).toEqual(['dois', 'um', 'tres', 'quatro']);
    expect(await order('category_desc')).toEqual(['tres', 'um', 'dois', 'quatro']);
    // Without a contact: by date (dois 02/11, quatro 04/11).
    expect(await order('contact_asc')).toEqual(['tres', 'um', 'dois', 'quatro']);
    expect(await order('contact_desc')).toEqual(['um', 'tres', 'dois', 'quatro']);
    expect(await order('account_asc')).toEqual(['dois', 'um', 'tres', 'quatro']);
    expect(await order('account_desc')).toEqual(['um', 'dois', 'tres', 'quatro']);
  });

  it('recusa uma ordem desconhecida', async () => {
    expect((await c.get('/transactions?sort=status_asc')).status).toBe(400);
  });
});
