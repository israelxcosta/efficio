// Contas a receber (owner, 14/12/2026): a generated fee and its employee charge ("+ Empregados") are one
// charge to the client, paid together. The list shows one line with the sum and "Folha N empregados".
import type { Transaction } from '@effinance/shared';

export interface MergedRow {
  tx: Transaction;
  /** The employee charge folded into this fee's line. */
  employees?: { count: number | null; amount: number };
}

export function mergeEmployeeCharges(items: readonly Transaction[]): MergedRow[] {
  const fees = new Map(items.filter((t) => t.feeKind === 'fee').map((t) => [t.id, t]));
  const folded = new Map<string, Transaction>();
  for (const t of items) {
    const parent = t.feeKind === 'employees' && t.feeOf ? fees.get(t.feeOf) : undefined;
    // Only when both are in the same state: an older pair paid apart keeps its two lines.
    if (parent && parent.paid === t.paid && !folded.has(parent.id)) folded.set(parent.id, t);
  }
  const hidden = new Set([...folded.values()].map((t) => t.id));
  return items
    .filter((t) => !hidden.has(t.id))
    .map((t) => {
      const emp = folded.get(t.id);
      return emp ? { tx: t, employees: { count: emp.employees, amount: emp.amount } } : { tx: t };
    });
}
