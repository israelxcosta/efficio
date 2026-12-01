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
