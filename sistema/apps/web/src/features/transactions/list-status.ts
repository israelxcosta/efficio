import type { TransactionStatus } from '@effinance/shared';

/**
 * Contas a pagar / a receber (owner, 15/12/2026): only what is still open, with a switch that also
 * shows the paid ones. Bank movements (Pix, débito) imported from a statement file or Open Finance
 * live only in the Extrato, so these lists keep to the entries made in the system (fees, boletos,
 * bills): origin `manual`.
 */
export const BILLS_ORIGIN = 'manual' as const;

export type ListView = 'open' | 'overdue';

/** URL `?status=overdue` and `?pagos=1`; older links (`status=paid|all`) open with the paid ones shown. */
export function listViewOf(params: URLSearchParams): { view: ListView; showPaid: boolean } {
  const status = params.get('status');
  if (status === 'overdue') return { view: 'overdue', showPaid: false };
  return { view: 'open', showPaid: params.get('pagos') === '1' || status === 'paid' || status === 'all' };
}

export function queryStatusOf(view: ListView, showPaid: boolean): TransactionStatus {
  if (view === 'overdue') return 'overdue';
  return showPaid ? 'all' : 'pending';
}
