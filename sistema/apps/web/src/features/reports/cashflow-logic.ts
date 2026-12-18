// Fluxo de caixa (redesign 18/12/2026, the reference of the chart pattern): the chart rows, the leading
// periods without movement folded into one line, the period in progress and the table, newest first. Pure.
import type { CashflowPeriod, Granularity } from '@effinance/shared';
import { trimLeadingEmpty } from '@/components/charts/chart-scale';

export interface CashflowRow {
  key: string;
  label: string;
  start: string;
  end: string;
  /** Received (up) and still to receive (hatched, above it). */
  entradas: number;
  areceber: number;
  /** Paid and still to pay, as negatives (down; "a pagar" hatched, below it). */
  saidas: number;
  apagar: number;
  /** Result of the period (everything, paid or not) and the balance at its end. */
  resultado: number;
  saldo: number;
  projected: boolean;
}

export function cashflowRow(p: CashflowPeriod): CashflowRow {
  return {
    key: p.key,
    label: p.label,
    start: p.start,
    end: p.end,
    entradas: p.realizedInflow,
    areceber: p.pendingInflow,
    saidas: -p.realizedOutflow,
    apagar: -p.pendingOutflow,
    resultado: p.net,
    saldo: p.balance,
    projected: p.projected,
  };
}

/**
 * Leading periods without movement say nothing: the chart starts at the first one with movement (4
 * periods at least) and the skipped ones become one line ("Jan e Fev/26 sem movimento").
 */
export function splitIdle(periods: readonly CashflowPeriod[]): { idle: CashflowPeriod[]; shown: CashflowPeriod[] } {
  const first = trimLeadingEmpty(periods.map((p) => p.inflow + p.outflow));
  const idle = periods.slice(0, first).filter((p) => p.inflow === 0 && p.outflow === 0);
  return { idle, shown: periods.slice(idle.length) };
}

/**
 * "Jan/26", "Jan e Fev/26", "Jan a Mar/26" (months of one year share the "/26"), else "<first> a <last>"
 * ("Nov/25 a Fev/26", "01/12 a 05/12").
 */
export function idleRangeLabel(labels: readonly string[]): string {
  if (labels.length === 0) return '';
  const first = labels[0]!;
  const last = labels[labels.length - 1]!;
  if (labels.length === 1) return first;
  const month = /^([A-Z][a-z]{2})\/(\d{2})$/;
  const a = month.exec(first);
  const b = month.exec(last);
  if (a && b && a[2] === b[2]) return `${a[1]} ${labels.length === 2 ? 'e' : 'a'} ${b[1]}/${b[2]}`;
  return `${first} ${labels.length === 2 ? 'e' : 'a'} ${last}`;
}

/** The period that holds today (the one "em curso"). */
export function currentPeriod<T extends { start: string; end: string }>(periods: readonly T[], today: string): T | undefined {
  return periods.find((p) => p.start <= today && today <= p.end);
}

/** How many periods had money coming in / going out ("10 meses com entradas"). */
export function periodsWith(periods: readonly CashflowPeriod[], side: 'in' | 'out'): number {
  return periods.filter((p) => (side === 'in' ? p.inflow : p.outflow) > 0).length;
}

/** Word for a number of periods: "mês"/"meses", "semana"/"semanas". */
export function periodWord(n: number, g: Granularity): string {
  const words: Record<Granularity, [string, string]> = {
    day: ['dia', 'dias'],
    week: ['semana', 'semanas'],
    month: ['mês', 'meses'],
    year: ['ano', 'anos'],
  };
  const [one, many] = words[g];
  return n === 1 ? one : many;
}

/** "1 mês", "10 meses", "3 semanas". */
export function periodCount(n: number, g: Granularity): string {
  return `${n} ${periodWord(n, g)}`;
}

/** Title of the chart and of the table by grouping. */
export function cashflowTitles(g: Granularity): { chart: string; table: string; column: string } {
  switch (g) {
    case 'day':
      return { chart: 'Entradas e saídas por dia', table: 'Dia a dia', column: 'Dia' };
    case 'week':
      return { chart: 'Entradas e saídas por semana', table: 'Semana a semana', column: 'Semana' };
    case 'year':
      return { chart: 'Entradas e saídas por ano', table: 'Ano a ano', column: 'Ano' };
    default:
      return { chart: 'Entradas e saídas por mês', table: 'Mês a mês', column: 'Mês' };
  }
}

/** The entries list of a period (statement), for the balloon's "Ver lançamentos de …". */
export function statementHref(p: { start: string }, g: Granularity, accountId?: string): string {
  const q = new URLSearchParams({ data: p.start });
  if (g !== 'month') q.set('modo', g);
  if (accountId) q.set('conta', accountId);
  return `/extrato?${q}`;
}
