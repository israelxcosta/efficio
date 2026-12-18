import type { ContactSeries, Granularity, ISODate } from '@effinance/shared';

/** A contact of the report (the row without a contact is kept apart, as "Sem contato"). */
export type ContactRow = ContactSeries;

export type ContactSort = 'movement' | 'income' | 'expense' | 'net';

const KEY: Record<ContactSort, (r: ContactRow) => number> = {
  movement: (r) => r.income + r.expense,
  income: (r) => r.income,
  expense: (r) => r.expense,
  net: (r) => r.net,
};

/** Largest first; the name breaks ties (pt-BR order). */
export function sortContacts(rows: readonly ContactRow[], by: ContactSort): ContactRow[] {
  const key = KEY[by];
  return [...rows].sort((a, b) => key(b) - key(a) || a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * The KPI strip and the table footer: totals, contacts on each side, the largest movement and the
 * largest single side (scale of the two-sided bar: despesas ← | → receitas).
 */
export function contactTotals(rows: readonly ContactRow[]) {
  let income = 0;
  let expense = 0;
  let count = 0;
  let incomeContacts = 0;
  let expenseContacts = 0;
  let maxMovement = 0;
  let maxSide = 0;
  for (const r of rows) {
    income += r.income;
    expense += r.expense;
    count += r.count;
    if (r.income > 0) incomeContacts += 1;
    if (r.expense > 0) expenseContacts += 1;
    maxMovement = Math.max(maxMovement, r.income + r.expense);
    maxSide = Math.max(maxSide, r.income, r.expense);
  }
  return { income, expense, net: income - expense, count, incomeContacts, expenseContacts, maxMovement, maxSide };
}

const PER: Record<Granularity, string> = { day: 'dia', week: 'semana', month: 'mês', year: 'ano' };

export interface ContactFacts {
  /** The contact's main side: a client (receitas) or a supplier (despesas). */
  side: 'income' | 'expense';
  /** "Média por mês": the main side over the periods from its first movement to the end of the range. */
  average: number;
  averageLabel: string;
  /** Share of the main side in the totals of the listed contacts (0–1); null when the total is 0. */
  share: number | null;
  shareLabel: string;
  lastDate: ISODate | null;
  /** What is still open on the main side (cents). */
  open: number;
}

/**
 * Figures under the selected contact's chart that the table does not have: average per period, last
 * entry, share of the receitas (or despesas) and what is still open.
 */
export function contactFacts(contact: ContactRow, totals: { income: number; expense: number }, granularity: Granularity): ContactFacts {
  const side = contact.income >= contact.expense ? 'income' : 'expense';
  const values = side === 'income' ? contact.incomeValues : contact.expenseValues;
  const first = values.findIndex((v) => v !== 0);
  const span = first === -1 ? 0 : values.length - first;
  const amount = side === 'income' ? contact.income : contact.expense;
  const total = side === 'income' ? totals.income : totals.expense;
  return {
    side,
    average: span ? Math.round(amount / span) : 0,
    averageLabel: `Média por ${PER[granularity]}`,
    share: total > 0 ? amount / total : null,
    shareLabel: side === 'income' ? 'Participação nas receitas' : 'Participação nas despesas',
    lastDate: contact.lastDate,
    open: side === 'income' ? contact.openIncome : contact.openExpense,
  };
}
