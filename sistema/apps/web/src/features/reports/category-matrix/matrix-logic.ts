// "Evolução por categoria": receitas e despesas por categoria, período a período (mês, trimestre ou
// ano), com média, total, a parte da receita de cada valor e o resultado. Puro: recebe os dois
// relatórios mensais de `/reports/categories` (receitas e despesas) e monta as colunas e linhas.

import type { CategoryReportResponse, CategorySeries, IconName, ISODate, ReportPeriod } from '@effinance/shared';
import { csvMoney, toCsv } from '@/lib/csv';

export type MatrixGrain = 'month' | 'quarter' | 'year';

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

export interface MatrixColumn {
  key: string;
  label: string;
  /** Positions of the report's monthly periods inside this column. */
  indexes: number[];
  /** First month of the column (YYYY-MM): link to the month's transactions. */
  month: string;
  /** Contains today: the values may still grow. */
  partial: boolean;
  /** Starts after today: only scheduled items. */
  projected: boolean;
}

export interface MatrixRow {
  categoryId: string | null;
  name: string;
  icon: IconName;
  color: string;
  values: number[];
  total: number;
  average: number;
  /** Each value as a share of the column's income (null when the column has no income). */
  shares: (number | null)[];
  share: number | null;
}

export interface MatrixGroup extends Omit<MatrixRow, 'categoryId' | 'name' | 'icon' | 'color'> {
  rows: MatrixRow[];
}

export interface CategoryMatrix {
  columns: MatrixColumn[];
  income: MatrixGroup;
  expense: MatrixGroup;
  /** Income − expense; `margins` = result ÷ income of each column. */
  result: { values: number[]; total: number; average: number; margins: (number | null)[]; margin: number | null };
  /** Columns with any income or expense: the averages divide by them. */
  activeColumns: number;
  /** Largest expense of one category in one column (scale of the heat map). */
  maxExpense: number;
}

const yy = (iso: string) => iso.slice(2, 4);

/** The report's monthly periods grouped into months, quarters or years. */
export function matrixColumns(periods: readonly ReportPeriod[], grain: MatrixGrain, today: ISODate): MatrixColumn[] {
  const columns: MatrixColumn[] = [];
  const byKey = new Map<string, MatrixColumn>();
  periods.forEach((p, index) => {
    const month = p.start.slice(0, 7);
    const m = Number(month.slice(5, 7));
    const year = month.slice(0, 4);
    const key = grain === 'month' ? month : grain === 'quarter' ? `${year}-T${Math.ceil(m / 3)}` : year;
    let col = byKey.get(key);
    if (!col) {
      const label =
        grain === 'month' ? `${MONTHS[m - 1]}/${yy(month)}` : grain === 'quarter' ? `${Math.ceil(m / 3)}º tri/${yy(month)}` : year;
      col = { key, label, indexes: [], month, partial: false, projected: true };
      byKey.set(key, col);
      columns.push(col);
    }
    col.indexes.push(index);
    if (p.start <= today && today <= p.end) col.partial = true;
    if (p.start <= today) col.projected = false;
  });
  return columns;
}

const sumAt = (values: readonly number[], indexes: readonly number[]) => indexes.reduce((acc, i) => acc + (values[i] ?? 0), 0);
const shareOf = (value: number, base: number) => (base > 0 ? value / base : null);
const averageOf = (total: number, active: number) => (active > 0 ? Math.round(total / active) : 0);

function toRow(s: CategorySeries, columns: readonly MatrixColumn[], incomeByColumn: readonly number[], incomeTotal: number, active: number): MatrixRow {
  const values = columns.map((c) => sumAt(s.values, c.indexes));
  const total = values.reduce((a, b) => a + b, 0);
  return {
    categoryId: s.categoryId,
    name: s.name,
    icon: s.icon,
    color: s.color,
    values,
    total,
    average: averageOf(total, active),
    shares: values.map((v, i) => shareOf(v, incomeByColumn[i] ?? 0)),
    share: shareOf(total, incomeTotal),
  };
}

/** Rows of a category's subcategories (same columns, shares of the same income). */
export function subcategoryRows(report: CategoryReportResponse, matrix: CategoryMatrix): MatrixRow[] {
  return [...report.series]
    .map((s) => toRow(s, matrix.columns, matrix.income.values, matrix.income.total, matrix.activeColumns))
    .filter((r) => r.total !== 0)
    .sort((a, b) => b.total - a.total);
}

export function buildCategoryMatrix(
  income: CategoryReportResponse,
  expense: CategoryReportResponse,
  grain: MatrixGrain,
  today: ISODate,
): CategoryMatrix {
  const columns = matrixColumns(income.periods, grain, today);
  const incomeByColumn = columns.map((c) => sumAt(income.totals, c.indexes));
  const expenseByColumn = columns.map((c) => sumAt(expense.totals, c.indexes));
  const activeColumns = columns.filter((_, i) => incomeByColumn[i] !== 0 || expenseByColumn[i] !== 0).length;
  const incomeTotal = incomeByColumn.reduce((a, b) => a + b, 0);
  const expenseTotal = expenseByColumn.reduce((a, b) => a + b, 0);

  const group = (report: CategoryReportResponse, byColumn: number[], total: number): MatrixGroup => ({
    rows: report.series
      .map((s) => toRow(s, columns, incomeByColumn, incomeTotal, activeColumns))
      .filter((r) => r.total !== 0)
      .sort((a, b) => b.total - a.total),
    values: byColumn,
    total,
    average: averageOf(total, activeColumns),
    shares: byColumn.map((v, i) => shareOf(v, incomeByColumn[i] ?? 0)),
    share: shareOf(total, incomeTotal),
  });

  const expenseGroup = group(expense, expenseByColumn, expenseTotal);
  const resultValues = columns.map((_, i) => (incomeByColumn[i] ?? 0) - (expenseByColumn[i] ?? 0));
  const resultTotal = incomeTotal - expenseTotal;
  return {
    columns,
    income: group(income, incomeByColumn, incomeTotal),
    expense: expenseGroup,
    result: {
      values: resultValues,
      total: resultTotal,
      average: averageOf(resultTotal, activeColumns),
      margins: resultValues.map((v, i) => shareOf(v, incomeByColumn[i] ?? 0)),
      margin: shareOf(resultTotal, incomeTotal),
    },
    activeColumns,
    maxExpense: Math.max(0, ...expenseGroup.rows.flatMap((r) => r.values)),
  };
}

/** 0..1: how strong an expense cell is against the largest one (heat map). */
export const heatOf = (value: number, max: number) => (max > 0 && value > 0 ? Math.min(1, value / max) : 0);

/** Indicators of the period (always counted month by month). */
export interface MatrixKpis {
  income: number;
  expense: number;
  result: number;
  margin: number | null;
  /** Monthly averages over the months with movement. */
  incomeAverage: number;
  expenseAverage: number;
  activeMonths: number;
  positiveMonths: number;
}

export function matrixKpis(monthly: CategoryMatrix): MatrixKpis {
  const active = monthly.columns.map((_, i) => monthly.income.values[i] !== 0 || monthly.expense.values[i] !== 0);
  return {
    income: monthly.income.total,
    expense: monthly.expense.total,
    result: monthly.result.total,
    margin: monthly.result.margin,
    incomeAverage: monthly.income.average,
    expenseAverage: monthly.expense.average,
    activeMonths: monthly.activeColumns,
    positiveMonths: monthly.result.values.filter((v, i) => active[i] && v > 0).length,
  };
}

/** The table as CSV (values in reais; the share of the income in its own column when asked). */
export function matrixCsv(m: CategoryMatrix, withShares: boolean): string {
  const pct = (s: number | null) => (s === null ? '' : `${(s * 100).toFixed(1).replace('.', ',')}%`);
  const head = ['Categoria', ...m.columns.flatMap((c) => (withShares ? [c.label, `${c.label} %`] : [c.label])), 'Média', 'Total'];
  const line = (name: string, r: Pick<MatrixRow, 'values' | 'shares' | 'average' | 'total'>) => [
    name,
    ...r.values.flatMap((v, i) => (withShares ? [csvMoney(v), pct(r.shares[i] ?? null)] : [csvMoney(v)])),
    csvMoney(r.average),
    csvMoney(r.total),
  ];
  const rows = [
    line('Receitas', m.income),
    ...m.income.rows.map((r) => line(`  ${r.name}`, r)),
    line('Despesas', m.expense),
    ...m.expense.rows.map((r) => line(`  ${r.name}`, r)),
    line('Resultado', { ...m.result, shares: m.result.margins }),
  ];
  return toCsv(head, rows);
}

// ---------------------------------------------------------------------------
// Redesign 18/12/2026: neutral table (the peak month in bold), months without movement out of the
// page, the stacked chart and the ranking of the period.
// ---------------------------------------------------------------------------

/**
 * Columns holding the largest value of a row (bold in the table). Nothing when the row has a single
 * value repeated (a fixed expense: every month is "the largest") or no positive value.
 */
export function peakColumns(values: readonly number[]): Set<number> {
  const positive = values.filter((v) => v > 0);
  const max = Math.max(0, ...positive);
  if (max <= 0 || positive.every((v) => v === max)) return new Set();
  return new Set(values.flatMap((v, i) => (v === max ? [i] : [])));
}

/**
 * Index of the first month to show: the leading months without income nor expense are left out of
 * the page (a badge names them), keeping at least `min` months.
 */
export function firstActiveMonth(income: CategoryReportResponse, expense: CategoryReportResponse, min = 4): number {
  const n = income.periods.length;
  const first = income.periods.findIndex((_, i) => (income.totals[i] ?? 0) !== 0 || (expense.totals[i] ?? 0) !== 0);
  if (first < 0) return 0;
  return Math.max(0, Math.min(first, n - min));
}

/** The report from period `start` on (periods, values and totals cut alike). */
export function sliceReport(report: CategoryReportResponse, start: number): CategoryReportResponse {
  if (start <= 0) return report;
  const totals = report.totals.slice(start);
  return {
    ...report,
    periods: report.periods.slice(start),
    totals,
    total: totals.reduce((a, b) => a + b, 0),
    series: report.series
      .map((s) => {
        const values = s.values.slice(start);
        return { ...s, values, total: values.reduce((a, b) => a + b, 0) };
      })
      .filter((s) => s.total !== 0),
  };
}

/** Badge for the months left out: "Jan/26 sem lançamentos", "Jan e Fev/26 …", "Jan a Abr/26 …", "Nov/25 a Fev/26 …". */
export function emptyMonthsLabel(labels: readonly string[]): string | null {
  if (labels.length === 0) return null;
  const first = labels[0]!;
  const last = labels[labels.length - 1]!;
  if (labels.length === 1) return `${first} sem lançamentos`;
  const sameYear = first.slice(-2) === last.slice(-2);
  const head = sameYear ? first.slice(0, 3) : first;
  return `${head} ${labels.length === 2 ? 'e' : 'a'} ${last} sem lançamentos`;
}

export interface RankedCategory {
  key: string;
  categoryId: string | null;
  name: string;
  total: number;
  /** Of the period's total, 0..1. */
  share: number;
  /** One value per month (the minichart). */
  values: number[];
  others: boolean;
}

/** "Categorias no período": the categories by total, the ones past `max` joined as "Outras". */
export function rankCategories(report: CategoryReportResponse, max = 8): RankedCategory[] {
  const sorted = [...report.series].filter((s) => s.total !== 0).sort((a, b) => b.total - a.total);
  const head = sorted.slice(0, max);
  const rest = sorted.slice(max);
  const total = report.total;
  const rows: RankedCategory[] = head.map((s) => ({
    key: s.categoryId ?? 'none',
    categoryId: s.categoryId,
    name: s.name,
    total: s.total,
    share: total > 0 ? s.total / total : 0,
    values: s.values,
    others: false,
  }));
  if (rest.length) {
    const values = report.periods.map((_, i) => rest.reduce((a, s) => a + (s.values[i] ?? 0), 0));
    const sum = values.reduce((a, b) => a + b, 0);
    rows.push({ key: 'others', categoryId: null, name: 'Outras', total: sum, share: total > 0 ? sum / total : 0, values, others: true });
  }
  return rows;
}
