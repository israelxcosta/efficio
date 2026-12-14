import { describe, expect, it } from 'vitest';
import { clientGroupInputSchema, recurringTaskInputSchema } from './schemas';

const A = '11111111-1111-4111-8111-111111111111';
const G = '22222222-2222-4222-8222-222222222222';
const base = {
  name: 'DCTFWeb',
  departmentId: '33333333-3333-4333-8333-333333333333',
  assigneeId: '44444444-4444-4444-8444-444444444444',
  dueDay: 15,
};

describe('grupos de empresas (contrato)', () => {
  it('nome sem espaços nas pontas e empresas sem repetição', () => {
    expect(clientGroupInputSchema.parse({ name: '  Folha  ', clientIds: [A, A] })).toEqual({ name: 'Folha', clientIds: [A] });
  });

  it('nome obrigatório e com até 100 caracteres', () => {
    expect(clientGroupInputSchema.safeParse({ name: '' }).success).toBe(false);
    expect(clientGroupInputSchema.safeParse({ name: 'x'.repeat(101) }).success).toBe(false);
    expect(clientGroupInputSchema.safeParse({ name: 'x'.repeat(100) }).success).toBe(true);
  });

  it('recorrente só com grupo é válida', () => {
    const r = recurringTaskInputSchema.safeParse({ ...base, regimes: [], clientIds: [], groupIds: [G, G] });
    expect(r.success).toBe(true);
    expect(r.data!.groupIds).toEqual([G]);
  });

  it('recorrente sem regime, grupo nem cliente é recusada', () => {
    const r = recurringTaskInputSchema.safeParse({ ...base, regimes: [], clientIds: [], groupIds: [] });
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]).toMatchObject({ path: ['regimes'], message: 'Escolha ao menos um regime, grupo ou cliente' });
  });
});
