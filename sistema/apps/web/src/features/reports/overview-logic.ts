// Relatórios › Visão geral (redesign 18/12/2026): the pure parts of the tab, unit-tested.

import { diffInDays, MONTH_NAMES, type CategoryAmount, type ISODate, type MonthSummary, type Transaction } from '@effinance/shared';
import { MINUS } from '@/components/charts/chart-axis';

/**
 * Text of a change beside its triangle: a percentage goes without sign (the triangle says the
 * direction: "59,4%"), money and points keep it with a real minus ("+R$ 4.138,40", "−24,2 p.p.").
 */
export function changeText(text: string): string {
  const t = text.trim();
  if (t.endsWith('%') && !t.endsWith('p.p.')) return t.replace(/^[+\-\u2212]\s*/, '');
  return t.replace(/^-/, MINUS);
}

export interface TrendPoint {
  /** "Jul/26", the X axis category. */
  label: string;
  month: string;
  receitas: number;
  despesas: number;
  resultado: number;
}

/** "2026-07" → "Jul/26". */
export function shortMonthLabel(month: string): string {
  const name = MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? '';
  return `${name.slice(0, 3)}/${month.slice(2, 4)}`;
}

/** The 6 months of the trend chart; leading months without any movement are dropped (at least 2 kept). */
export function trendPoints(months: readonly MonthSummary[] | undefined): TrendPoint[] {
  const all = (months ?? []).map((m) => ({
    label: shortMonthLabel(m.month),
    month: m.month,
    receitas: m.income,
    despesas: m.expense,
    resultado: m.net,
  }));
  const first = all.findIndex((p) => p.receitas !== 0 || p.despesas !== 0);
  if (first < 0) return [];
  return all.slice(Math.min(first, Math.max(0, all.length - 2)));
}

export interface CategoryRank {
  key: string;
  name: string;
  amount: number;
  /** Of the period's expense, 0..1. */
  share: number;
  /** Bar length against the largest row, 0..1. */
  width: number;
  uncategorized: boolean;
  /** The remainder beyond the top categories ("Outras"). */
  others: boolean;
}

/**
 * Ranking of "Despesas por categoria": the top categories by amount, all on the same scale (the
 * largest fills the bar), plus "Outras" with what the API did not list, so the shares add up.
 */
export function categoryRanking(top: readonly CategoryAmount[], total: number): CategoryRank[] {
  const rows: CategoryRank[] = top
    .filter((c) => c.amount > 0)
    .map((c) => ({
      key: c.categoryId ?? 'none',
      name: c.name,
      amount: c.amount,
      share: 0,
      width: 0,
      uncategorized: c.categoryId === null,
      others: false,
    }));
  const listed = rows.reduce((a, r) => a + r.amount, 0);
  const rest = total - listed;
  if (rest > 0 && rows.length) rows.push({ key: 'others', name: 'Outras', amount: rest, share: 0, width: 0, uncategorized: false, others: true });
  const max = Math.max(0, ...rows.map((r) => r.amount));
  for (const r of rows) {
    r.share = total > 0 ? r.amount / total : 0;
    r.width = max > 0 ? r.amount / max : 0;
  }
  return rows;
}

export type ExpenseSituation = { label: string; tone: 'paid' | 'overdue' | 'today' | 'open' };

/** Selo de situação of an expense: "Pago", "Vencido há 5 dias", "Vence hoje", "Vence em 5 dias", "A vencer". */
export function expenseSituation(tx: Pick<Transaction, 'paid' | 'date'>, today: ISODate): ExpenseSituation {
  if (tx.paid) return { label: 'Pago', tone: 'paid' };
  const days = diffInDays(tx.date, today);
  if (days < 0) return { label: `Vencido há ${-days} ${-days === 1 ? 'dia' : 'dias'}`, tone: 'overdue' };
  if (days === 0) return { label: 'Vence hoje', tone: 'today' };
  if (days <= 7) return { label: `Vence em ${days} ${days === 1 ? 'dia' : 'dias'}`, tone: 'open' };
  return { label: 'A vencer', tone: 'open' };
}

/** "Pessoal › Salários · Barão Imóveis Ltda": category path and the supplier's company name. */
export function expenseContext(tx: Pick<Transaction, 'category' | 'subcategory' | 'contact'>, companyName: (name: string) => string): string {
  const path = tx.category ? [tx.category.name, tx.subcategory?.name].filter(Boolean).join(' › ') : 'Sem categoria';
  return tx.contact ? `${path} · ${companyName(tx.contact.name)}` : path;
}
