// Comparison of a report period with the one before it (spec §3, Q7): the previous range of the same
// length and the change of each figure of Relatórios › Visão geral. Pure and unit-tested.

import {
  addDays,
  addMonths,
  diffInDays,
  endOfMonth,
  formatDateBR,
  MONTH_NAMES,
  type CategoryType,
  type ComparisonReportResponse,
  type ComparisonRow,
  type ISODate,
  type OverviewReportResponse,
} from '@effinance/shared';
import type { BridgeStep } from '@/components/charts/bridge';
import { csvMoney, toCsv } from '@/lib/csv';
import { changeParts, type ChangeParts } from '@/features/dashboard/kpi-logic';
import { signedMoney } from './evolution/evolution-logic';

export interface PreviousRange {
  from: ISODate;
  to: ISODate;
  /** "vs outubro", "vs 3 meses anteriores", "vs 10 dias anteriores". */
  label: string;
}

/** Whole months (1st to the last day) step back by months; any other range by days. */
export function previousRange(from: ISODate, to: ISODate): PreviousRange {
  const wholeMonths = from.endsWith('-01') && endOfMonth(to) === to;
  if (wholeMonths) {
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    const start = addMonths(from, -months);
    const label = months === 1 ? `vs ${MONTH_NAMES[Number(start.slice(5, 7)) - 1]!.toLowerCase()}` : `vs ${months} meses anteriores`;
    return { from: start, to: addDays(from, -1), label };
  }
  const days = diffInDays(to, from) + 1;
  return { from: addDays(from, -days), to: addDays(from, -1), label: `vs ${days} dias anteriores` };
}

type Figures = Pick<OverviewReportResponse, 'income' | 'expense' | 'net' | 'savingsRate' | 'averageDailyExpense'>;
export type OverviewChanges = Record<keyof Figures, ChangeParts | null>;

const relative = (now: number, before: number, invert = false) => (before > 0 ? changeParts((now - before) / before, 'percent', invert) : null);

/** Change of each figure: relative for money (a rise of expenses is bad), points for the margin, R$ for the result. */
export function overviewChanges(now: Figures, before: Figures | undefined): OverviewChanges {
  if (!before) return { income: null, expense: null, net: null, savingsRate: null, averageDailyExpense: null };
  const netDiff = now.net - before.net;
  return {
    income: relative(now.income, before.income),
    expense: relative(now.expense, before.expense, true),
    net: { text: signedMoney(netDiff), tone: netDiff > 0 ? 'success' : netDiff < 0 ? 'danger' : 'muted', up: netDiff >= 0 },
    savingsRate: now.savingsRate !== null && before.savingsRate !== null ? changeParts(now.savingsRate - before.savingsRate, 'pp') : null,
    averageDailyExpense: relative(now.averageDailyExpense, before.averageDailyExpense, true),
  };
}

// ---------------------------------------------------------------------------
// Comparação (redesign 18/12/2026): the periods by name, the bridge and the table.
// ---------------------------------------------------------------------------

export interface CompareRange {
  from: ISODate;
  to: ISODate;
}

export interface RangeName {
  /** "Novembro", "Dezembro de 2025", "Jun a Nov/26", "01/11 a 15/11/2026". */
  name: string;
  /** The same inside a sentence: "novembro", "dezembro de 2025". */
  lower: string;
  /** "01/11/2026 – 30/11/2026". */
  dates: string;
}

const SHORT = (iso: string) => MONTH_NAMES[Number(iso.slice(5, 7)) - 1]!.slice(0, 3);
const isMonthStart = (iso: string) => iso.endsWith('-01');

function nameOf(r: CompareRange, withYear: boolean): string {
  const single = isMonthStart(r.from) && endOfMonth(r.from) === r.to;
  if (single) {
    const month = MONTH_NAMES[Number(r.from.slice(5, 7)) - 1]!;
    return withYear ? `${month} de ${r.from.slice(0, 4)}` : month;
  }
  if (isMonthStart(r.from) && endOfMonth(r.to) === r.to) {
    const yy = r.to.slice(2, 4);
    return r.from.slice(0, 4) === r.to.slice(0, 4) ? `${SHORT(r.from)} a ${SHORT(r.to)}/${yy}` : `${SHORT(r.from)}/${r.from.slice(2, 4)} a ${SHORT(r.to)}/${yy}`;
  }
  return `${formatDateBR(r.from).slice(0, 5)} a ${formatDateBR(r.to)}`;
}

/**
 * Names of the two periods as people say them ("Novembro" → "Dezembro"), never "Período A/B". Single
 * months with the same name (same month a year before) carry the year.
 */
export function rangeNames(a: CompareRange, b: CompareRange): { a: RangeName; b: RangeName } {
  const sameMonthName = a.from.slice(5, 7) === b.from.slice(5, 7) && a.from.slice(0, 4) !== b.from.slice(0, 4);
  const make = (r: CompareRange): RangeName => {
    const name = nameOf(r, sameMonthName);
    const lower = /^[A-ZÀ-Ú][a-zà-ú]+( de \d{4})?$/.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;
    return { name, lower, dates: `${formatDateBR(r.from)} – ${formatDateBR(r.to)}` };
  };
  return { a: make(a), b: make(b) };
}

const totalOf = (r: ComparisonReportResponse, type: CategoryType, side: 'a' | 'b') => (type === 'expense' ? r[side].expense : r[side].income);

/**
 * "De novembro para dezembro": the total of the first period, each category that moved (largest move
 * first; past `maxChanges` the rest joined in one line), the categories that did not move in one
 * "igual" line, and the total of the second period. A category new in the second period is flagged.
 */
export function comparisonBridge(
  r: ComparisonReportResponse,
  type: CategoryType,
  names: { a: string; b: string },
  maxChanges = 6,
): (Omit<BridgeStep, 'label' | 'badge'> & { label: string; badge?: string })[] {
  const moved = r.rows.filter((row) => row.diff !== 0).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
  const same = r.rows.filter((row) => row.diff === 0 && (row.a !== 0 || row.b !== 0)).length;
  const shown = moved.slice(0, maxChanges);
  const rest = moved.slice(maxChanges);
  const steps: (Omit<BridgeStep, 'label' | 'badge'> & { label: string; badge?: string })[] = [
    { key: 'a', label: names.a, kind: 'base', amount: totalOf(r, type, 'a') },
    ...shown.map((row) => ({
      key: row.categoryId ?? 'none',
      label: row.name,
      kind: 'change' as const,
      amount: row.diff,
      badge: row.a === 0 ? 'novo' : undefined,
    })),
  ];
  if (rest.length) {
    steps.push({ key: 'rest', label: `${rest.length} ${rest.length === 1 ? 'outra categoria' : 'outras categorias'}`, kind: 'change', amount: rest.reduce((acc, row) => acc + row.diff, 0) });
  }
  if (same) steps.push({ key: 'same', label: `${same} ${same === 1 ? 'categoria sem mudança' : 'categorias sem mudança'}`, kind: 'same', amount: 0 });
  steps.push({ key: 'b', label: names.b, kind: 'base', amount: totalOf(r, type, 'b') });
  return steps;
}

/** "+23,8%", "−13,9%", "0,0%"; null when there was nothing before (the row is "novo"). */
export function variationText(row: Pick<ComparisonRow, 'a' | 'b'>): string | null {
  if (row.a === 0) return row.b === 0 ? '0,0%' : null;
  const v = (row.b - row.a) / row.a;
  const text = `${Math.abs(v * 100).toFixed(1).replace('.', ',')}%`;
  return v > 0 ? `+${text}` : v < 0 ? `\u2212${text}` : text;
}

/** The table as CSV, with the periods' names in the head. */
export function comparisonCsv(r: ComparisonReportResponse, names: { a: string; b: string }): string {
  const rows = r.rows.map((row) => [row.name, csvMoney(row.a), csvMoney(row.b), csvMoney(row.diff), variationText(row)?.replace('\u2212', '-') ?? 'novo']);
  return toCsv(['Categoria', names.a, names.b, 'Diferença', 'Variação'], rows);
}
