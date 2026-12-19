import type { TransactionSortField } from '@effinance/shared';
import { nextTxSort, parseTxSort, sortDirOf, txSortParam, type TxSort } from './list-sort';

/**
 * The list's order in the URL (`?ordem=amount_desc`; the default stays out of it). `update` is the
 * page's URL patcher (it also drops `pagina`, where there is one).
 */
export function useListSort(
  params: URLSearchParams,
  update: (patch: Record<string, string | null>) => void,
  fallback: TxSort,
  fields: readonly TransactionSortField[],
) {
  const sort = parseTxSort(params.get('ordem'), fallback, fields);
  const setSort = (next: TxSort) => update({ ordem: txSortParam(next, fallback) });
  return {
    sort,
    setSort,
    /** Column head click: ascending first, the active column flips. */
    sortBy: (field: TransactionSortField) => setSort(nextTxSort(sort, field)),
    dirOf: (field: TransactionSortField) => sortDirOf(sort, field),
    isDefault: sort.field === fallback.field && sort.dir === fallback.dir,
  };
}
