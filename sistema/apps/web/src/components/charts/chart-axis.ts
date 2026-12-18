import { MONTH_NAMES, MONTH_SHORT } from '@effinance/shared';

/** Real minus sign (U+2212): "−R$ 10 mil", never a hyphen. */
export const MINUS = '\u2212';

const oneDecimal = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.', ','));

/**
 * Value-axis label from cents, the one axis format of the reports: 0 → "0", 50_000 → "R$ 500",
 * 1_000_000 → "R$ 10 mil", 350_000 → "R$ 3,5 mil", −1_000_000 → "−R$ 10 mil",
 * 120_000_000 → "R$ 1,2 mi". Never "10k".
 */
export const moneyAxisFormatter = (cents: number) => {
  const v = cents / 100;
  if (!Number.isFinite(v) || v === 0) return '0';
  const abs = Math.abs(v);
  const sign = v < 0 ? MINUS : '';
  if (abs >= 1_000_000) return `${sign}R$ ${oneDecimal(Math.round((abs / 1_000_000) * 10) / 10)} mi`;
  if (abs >= 1_000) return `${sign}R$ ${oneDecimal(Math.round((abs / 1_000) * 10) / 10)} mil`;
  return `${sign}R$ ${oneDecimal(Math.round(abs * 10) / 10)}`;
};

/** Count axis with a real minus and "+" on the positive side when the axis crosses zero: "+2", "0", "−1". */
export const countAxisFormatter = (n: number, signed = false) => {
  if (n === 0) return '0';
  if (n < 0) return `${MINUS}${Math.abs(n)}`;
  return signed ? `+${n}` : String(n);
};

const SHORT_MONTH = /^([A-Z][a-zç]{2})\/(\d{2})$/;

/** "Ago/26" → { month: 8, year: 2026 }; anything else → null. */
export function parseMonthLabel(label: unknown): { month: number; year: number } | null {
  if (typeof label !== 'string') return null;
  const m = SHORT_MONTH.exec(label.trim());
  if (!m) return null;
  const index = (MONTH_SHORT as readonly string[]).indexOf(m[1]!);
  if (index < 0) return null;
  return { month: index + 1, year: 2000 + Number(m[2]) };
}

/** Tooltip title: "Ago/26" → "Agosto de 2026"; other labels ("05/12", "2026") are kept as they are. */
export function longMonthLabel(label: unknown): string {
  const parsed = parseMonthLabel(label);
  if (!parsed) return label === undefined || label === null ? '' : String(label);
  return `${MONTH_NAMES[parsed.month - 1]} de ${parsed.year}`;
}

/** "Ago/26" → "agosto" (for "Ver lançamentos de agosto"); other labels are kept as they are. */
export function monthNameOf(label: unknown): string {
  const parsed = parseMonthLabel(label);
  if (!parsed) return label === undefined || label === null ? '' : String(label);
  return MONTH_NAMES[parsed.month - 1]!.toLowerCase();
}
