// Order of the transaction lists (owner, 19/12/2026: "setas para organizar os lançamentos por valor e etc").
// Contas a pagar/receber are paged, so the API sorts them (`sort`); the Extrato, Transferências and the
// card invoice load the whole period and sort here, with the same columns and the same `?ordem=` value.
import { displayCompanyName, TRANSACTION_SORT_FIELDS, type Transaction, type TransactionSort, type TransactionSortField } from '@effinance/shared';

export type SortDir = 'asc' | 'desc';
export interface TxSort {
  field: TransactionSortField;
  dir: SortDir;
}

export const TX_SORT_LABELS: Record<TransactionSortField, string> = {
  date: 'Data',
  description: 'Descrição',
  category: 'Categoria',
  contact: 'Cliente/fornecedor',
  account: 'Conta',
  amount: 'Valor',
};

/** `?ordem=amount_desc` → `{ field: 'amount', dir: 'desc' }`; absent, unknown or not offered → `fallback`. */
export function parseTxSort(value: string | null | undefined, fallback: TxSort, fields: readonly TransactionSortField[] = TRANSACTION_SORT_FIELDS): TxSort {
  const [field, dir, extra] = (value ?? '').split('_');
  const f = fields.find((x) => x === field);
  return f && (dir === 'asc' || dir === 'desc') && extra === undefined ? { field: f, dir } : fallback;
}

/** The URL value; `null` for the screen's default (the URL stays clean). */
export function txSortParam(sort: TxSort, fallback: TxSort): TransactionSort | null {
  return sameSort(sort, fallback) ? null : `${sort.field}_${sort.dir}`;
}

export function sameSort(a: TxSort, b: TxSort): boolean {
  return a.field === b.field && a.dir === b.dir;
}

/** Clicking a column: ascending first; the active column flips. */
export function nextTxSort(current: TxSort, field: TransactionSortField): TxSort {
  return current.field === field ? { field, dir: current.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' };
}

/** ↑/↓ of a column head: the direction while it is the active column. */
export function sortDirOf(sort: TxSort, field: TransactionSortField): SortDir | null {
  return sort.field === field ? sort.dir : null;
}

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

/** What each column shows, as the row shows it (the card before the account, the name without a MEI's CPF). */
function textOf(tx: Transaction, field: 'description' | 'category' | 'contact' | 'account'): string {
  switch (field) {
    case 'description':
      return tx.description;
    case 'category':
      return tx.category ? `${tx.category.name}${tx.subcategory ? ` ${tx.subcategory.name}` : ''}` : '';
    case 'contact':
      return tx.contact ? displayCompanyName(tx.contact.name) : '';
    case 'account':
      return tx.creditCard?.name ?? tx.account?.name ?? '';
  }
}

export interface SortAccessors<T> {
  tx: (row: T) => Transaction;
  /**
   * The amount the column "Valor" ranks by. Default: signed, outflows negative (expense = −amount), so
   * "maior valor" is the biggest inflow and the biggest outflow is the smallest.
   */
  amount?: (row: T) => number;
  /** The date the column "Data" ranks by. Default: `tx.date` (due date). */
  date?: (row: T) => string;
}

const signedAmount = (tx: Transaction) => (tx.type === 'expense' ? -tx.amount : tx.amount);

/**
 * `rows` in the chosen order. Texts compare in pt-BR without case or accents and rows without the
 * text (no category, no contact) go last either way. Ties keep the incoming order (the API's, which is
 * chronological), so a column sorts and, inside equal values, the list stays by date. "Data" with ties
 * reversed too, so going down is exactly the chronological list upside down.
 */
export function sortTransactions<T>(rows: readonly T[], sort: TxSort, get: SortAccessors<T>): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const amountOf = get.amount ?? ((r: T) => signedAmount(get.tx(r)));
  const dateOf = get.date ?? ((r: T) => get.tx(r).date);
  const indexed = rows.map((row, i) => ({ row, i }));
  const compare = (a: { row: T; i: number }, b: { row: T; i: number }): number => {
    switch (sort.field) {
      case 'date':
        return sign * (dateOf(a.row).localeCompare(dateOf(b.row)) || a.i - b.i);
      case 'amount':
        return sign * (amountOf(a.row) - amountOf(b.row)) || a.i - b.i;
      default: {
        const ta = textOf(get.tx(a.row), sort.field);
        const tb = textOf(get.tx(b.row), sort.field);
        if (!ta !== !tb) return ta ? -1 : 1;
        return sign * collator.compare(ta, tb) || a.i - b.i;
      }
    }
  };
  return indexed.sort(compare).map((x) => x.row);
}
