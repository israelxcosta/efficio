import { describe, expect, it } from 'vitest';
import type { Transaction } from '@effinance/shared';
import { mergeEmployeeCharges } from './merge-employees';

const tx = (over: Partial<Transaction>) => ({ id: 'x', feeKind: null, feeOf: null, paid: false, amount: 0, employees: null, ...over }) as Transaction;

describe('empregados somados ao honorário na lista', () => {
  it('uma linha com a soma e a folha; par com situação diferente fica separado; avulso sem honorário na página fica', () => {
    const rows = mergeEmployeeCharges([
      tx({ id: 'f1', feeKind: 'fee', amount: 80_000 }),
      tx({ id: 'e1', feeKind: 'employees', feeOf: 'f1', amount: 15_000, employees: 5 }),
      tx({ id: 'f2', feeKind: 'fee', amount: 50_000, paid: true }),
      tx({ id: 'e2', feeKind: 'employees', feeOf: 'f2', amount: 3_000, employees: 1 }),
      tx({ id: 'e3', feeKind: 'employees', feeOf: 'other-page', amount: 6_000, employees: 2 }),
    ]);
    expect(rows.map((r) => [r.tx.id, r.employees ?? null])).toEqual([
      ['f1', { count: 5, amount: 15_000 }],
      ['f2', null],
      ['e2', null],
      ['e3', null],
    ]);
  });
});
