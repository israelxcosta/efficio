// Recebimentos (redesign 18/12/2026): the day-by-day table grouped by day, the "Recebido por dia" bars
// and the clean description of each receipt. Pure.
import { addDays, diffInDays, MONTH_SHORT, type ISODate, type ReceiptsDay, type Transaction } from '@effinance/shared';

/** "2026-01" → "Jan/26". */
const monthLabelOf = (m: string) => `${MONTH_SHORT[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The description without the client's nickname the fee generator appends ("Honorários ref. 11/2026 -
 * Tecnova" → "Honorários ref. 11/2026"): the part after the last " - " / " – " / " — " goes when it
 * (without a trailing "(…)") is part of the client's razão social, which the line shows below.
 */
export function cleanDescription(description: string, contactName: string | null | undefined): string {
  if (!contactName) return description;
  const match = /^(.*\S)\s+[-–—]\s+([^-–—]+)$/.exec(description);
  if (!match) return description;
  const suffix = fold(match[2]!.replace(/\s*\([^)]*\)\s*$/, ''));
  if (suffix.length < 3 || !fold(contactName).includes(suffix)) return description;
  return match[1]!;
}

export interface ReceiptsDayGroup {
  day: ReceiptsDay;
  items: Transaction[];
  /** Receipts of the day still to check, among those listed. */
  pendingIds: string[];
}

/** One group per day (oldest first) with the receipts listed for it (the list may be cut when long). */
export function groupByDay(days: readonly ReceiptsDay[], items: readonly Transaction[]): ReceiptsDayGroup[] {
  const byDate = new Map<string, Transaction[]>();
  for (const tx of items) {
    const list = byDate.get(tx.effectiveDate) ?? [];
    list.push(tx);
    byDate.set(tx.effectiveDate, list);
  }
  return [...days]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => {
      const list = byDate.get(day.date) ?? [];
      return { day, items: list, pendingIds: list.filter((tx) => !tx.reconciledAt).map((tx) => tx.id) };
    });
}

export interface ReceiptsBar {
  key: string;
  label: string;
  reconciled: number;
  pending: number;
  total: number;
}

/** Longest range drawn one bar per day; past it, one bar per month. */
export const DAILY_BARS_MAX_DAYS = 62;

/**
 * Bars of "Recebido por dia": every day of the range (empty days included, so the month reads as a
 * calendar), split into checked and still to check. Ranges longer than two months go by month.
 */
export function receiptsBars(from: ISODate, to: ISODate, days: readonly ReceiptsDay[]): { grain: 'day' | 'month'; bars: ReceiptsBar[] } {
  const span = diffInDays(to, from) + 1;
  if (span <= DAILY_BARS_MAX_DAYS) {
    const byDate = new Map(days.map((d) => [d.date, d]));
    const oneMonth = from.slice(0, 7) === to.slice(0, 7);
    const bars: ReceiptsBar[] = [];
    for (let i = 0; i < span; i++) {
      const date = addDays(from, i);
      const d = byDate.get(date);
      const reconciled = d?.reconciled ?? 0;
      const total = d?.total ?? 0;
      bars.push({ key: date, label: oneMonth ? date.slice(8, 10) : `${date.slice(8, 10)}/${date.slice(5, 7)}`, reconciled, pending: total - reconciled, total });
    }
    return { grain: 'day', bars };
  }
  const byMonth = new Map<string, ReceiptsBar>();
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    byMonth.set(m, { key: m, label: monthLabelOf(m), reconciled: 0, pending: 0, total: 0 });
  }
  for (const d of days) {
    const bar = byMonth.get(d.date.slice(0, 7));
    if (!bar) continue;
    bar.reconciled += d.reconciled;
    bar.pending += d.total - d.reconciled;
    bar.total += d.total;
  }
  return { grain: 'month', bars: [...byMonth.values()] };
}

function nextMonth(m: string): string {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
}

/** Day ticks of a month on the axis: 01, 05, 10, 15, 20, 25 and the last day (all of them up to 10 days). */
export function dayTicks(bars: readonly ReceiptsBar[]): string[] {
  if (bars.length <= 10) return bars.map((b) => b.label);
  const keep = new Set([0, bars.length - 1]);
  bars.forEach((b, i) => {
    const day = Number(b.key.slice(8, 10));
    if (day % 5 === 0 && bars.length - 1 - i >= 3) keep.add(i);
  });
  return bars.filter((_, i) => keep.has(i)).map((b) => b.label);
}

/**
 * Bars whose value is written above them: at most `max` bars with money, and, of two close bars (within
 * `near` slots) of nearly the same height (`within` of the largest bar), only the larger one, so the
 * labels never run into each other. The balloon shows every value anyway.
 */
export function labelledBars(bars: readonly ReceiptsBar[], { max = 8, near = 3, within = 0.12 } = {}): Set<string> {
  const filled = bars.map((b, i) => ({ b, i })).filter(({ b }) => b.total > 0);
  if (filled.length === 0 || filled.length > max) return new Set();
  const top = Math.max(...filled.map(({ b }) => b.total));
  const shown = new Set<string>();
  for (const { b, i } of [...filled].sort((x, y) => y.b.total - x.b.total)) {
    const clash = filled.some(
      ({ b: o, i: j }) => shown.has(o.key) && Math.abs(i - j) <= near && Math.abs(o.total - b.total) < top * within,
    );
    if (!clash) shown.add(b.key);
  }
  return shown;
}
