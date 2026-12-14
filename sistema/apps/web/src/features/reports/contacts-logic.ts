import type { ContactSeries } from '@effinance/shared';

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

/** The KPI strip and the table footer: totals, contacts on each side and the largest movement (bar scale). */
export function contactTotals(rows: readonly ContactRow[]) {
  let income = 0;
  let expense = 0;
  let count = 0;
  let incomeContacts = 0;
  let expenseContacts = 0;
  let maxMovement = 0;
  for (const r of rows) {
    income += r.income;
    expense += r.expense;
    count += r.count;
    if (r.income > 0) incomeContacts += 1;
    if (r.expense > 0) expenseContacts += 1;
    maxMovement = Math.max(maxMovement, r.income + r.expense);
  }
  return { income, expense, net: income - expense, count, incomeContacts, expenseContacts, maxMovement };
}
