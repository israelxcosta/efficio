// Antecipar pagamento (dono, 14/12/2026): o cliente que vence no dia 15 antecipa metade no dia 5. A parte
// antecipada vira um lançamento pago (mesmo vencimento, cliente, categoria e conta) e o restante continua em
// aberto no vencimento.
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

async function receivable(extra: Record<string, unknown> = {}) {
  const account = (await c.post('/accounts', { name: 'Bradesco', type: 'checking' })).body.id as string;
  const contactId = await createClient(c, { name: 'Padaria Pão Dourado Ltda' });
  const res = await c.post('/transactions', { type: 'income', description: 'Honorários ref. 10/2026', amount: 100_000, date: '2026-11-15', accountId: account, contactId, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const tx = Array.isArray(res.body) ? res.body[0] : res.body;
  return { id: tx.id as string, account, contactId };
}

describe('antecipar pagamento', () => {
  it('metade antecipada: vira lançamento pago no mesmo vencimento; o restante continua em aberto', async () => {
    const r = await receivable();
    const res = await c.post(`/transactions/${r.id}/partial-payment`, { amount: 50_000, paidAt: '2026-11-05' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.remaining).toMatchObject({ id: r.id, amount: 50_000, paid: false, date: '2026-11-15' });
    expect(res.body.paid).toMatchObject({
      amount: 50_000,
      paid: true,
      paidAt: '2026-11-05',
      date: '2026-11-15',
      accountId: r.account,
      contactId: r.contactId,
      description: 'Honorários ref. 10/2026 (antecipação)',
    });
    // Antecipa de novo o que restou (outra parte), e o total continua o mesmo.
    const again = await c.post(`/transactions/${r.id}/partial-payment`, { amount: 20_000, paidAt: '2026-11-10' });
    expect(again.body.remaining.amount).toBe(30_000);
    const all = ((await c.get('/transactions?type=income&pageSize=20')).body.items as any[]).filter((t) => t.contactId === r.contactId);
    expect(all.reduce((s, t) => s + t.amount, 0)).toBe(100_000);
  });

  it('recusa valor igual ou maior que o total, lançamento já pago, valor zero e outro escritório; colaborador sem finance 403', async () => {
    const r = await receivable();
    expect((await c.post(`/transactions/${r.id}/partial-payment`, { amount: 100_000, paidAt: '2026-11-05' })).status).toBe(422);
    expect((await c.post(`/transactions/${r.id}/partial-payment`, { amount: 0, paidAt: '2026-11-05' })).status).toBe(400);
    const outro = await registerUser(app, 'Dono B');
    expect((await outro.post(`/transactions/${r.id}/partial-payment`, { amount: 10_000, paidAt: '2026-11-05' })).status).toBe(404);
    const viewer = await member(app, c, 'viewer', 'Carla');
    expect((await viewer.post(`/transactions/${r.id}/partial-payment`, { amount: 10_000, paidAt: '2026-11-05' })).status).toBe(403);
    await c.patch(`/transactions/${r.id}/paid`, { paid: true, paidAt: '2026-11-15' });
    expect((await c.post(`/transactions/${r.id}/partial-payment`, { amount: 10_000, paidAt: '2026-11-05' })).status).toBe(422);
  });

  it('honorário gerado: a parte antecipada não vira outro honorário (o restante segue como honorário da competência)', async () => {
    const contactId = await createClient(c, { name: 'Tecnova Sistemas Ltda', contractStartDate: '2025-01-10' });
    await c.post(`/clients/${contactId}/fees`, { amount: 80_000, dueDay: 15 });
    await c.post('/fee-charges/generate', { competence: '2025-10' });
    const fee = ((await c.get('/transactions?type=income&pageSize=20')).body.items as any[]).find((t) => t.contactId === contactId);
    const res = await c.post(`/transactions/${fee.id}/partial-payment`, { amount: 40_000, paidAt: '2025-11-05' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.remaining).toMatchObject({ feeKind: 'fee', amount: 40_000 });
    expect(res.body.paid.feeKind).toBeNull();
    expect((await c.post(`/transactions/${fee.id}/partial-payment`, { amount: 10_000, paidAt: '2025-11-08' })).status).toBe(200);
  });
});
