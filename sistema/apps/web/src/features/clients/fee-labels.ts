// How a fee period reads where its values are listed: an exempt period (owner, 02/12/2026) shows
// "Isento" instead of R$ 0,00. The client stays active everywhere; only the fee totals leave it out.

import { formatBRL, type ClientFee } from '@effinance/shared';

type FeeValues = Pick<ClientFee, 'amount' | 'employeeFee' | 'feeExempt' | 'employeeFeeExempt'>;

export const monthlyFeeLabel = (fee: FeeValues): string => (fee.feeExempt ? 'Isento' : formatBRL(fee.amount));

/** "R$ 30,00 / empregado", "Empregado isento". */
export const employeeFeeLabel = (fee: FeeValues): string => (fee.employeeFeeExempt ? 'Empregado isento' : `${formatBRL(fee.employeeFee)} / empregado`);

/** "R$ 980,00/mês", "Isento". */
export const perMonthLabel = (fee: FeeValues | null | undefined): string => (!fee ? '—' : fee.feeExempt ? 'Isento' : `${formatBRL(fee.amount)}/mês`);
