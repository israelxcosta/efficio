// Fixtures of "Evolução por categoria": the example of the reference screenshot (income from November,
// expenses from October), three monthly periods.
import type { CategoryReportResponse, CategorySeries, ReportPeriod } from '@effinance/shared';

const month = (m: string, end: string): ReportPeriod => ({ key: m, label: m, start: `${m}-01`, end, projected: false });
export const PERIODS = [month('2026-10', '2026-10-31'), month('2026-11', '2026-11-30'), month('2026-12', '2026-12-31')];

export const series = (categoryId: string | null, name: string, values: number[]): CategorySeries => ({
  categoryId,
  name,
  icon: 'tag',
  color: '#2563eb',
  total: values.reduce((a, b) => a + b, 0),
  share: 0,
  values,
  average: 0,
});

export const report = (type: 'income' | 'expense', list: CategorySeries[]): CategoryReportResponse => {
  const totals = PERIODS.map((_, i) => list.reduce((acc, s) => acc + (s.values[i] ?? 0), 0));
  return { type, periods: PERIODS, series: list, totals, total: totals.reduce((a, b) => a + b, 0) };
};

// The example of the screenshot: salary-like income from November, expenses from October.
export const INCOME = report('income', [series('svc', 'Serviços prestados', [0, 800000, 800000])]);
export const EXPENSE = report('expense', [
  series('home', 'Moradia', [21203, 247107, 252503]),
  series('fin', 'Financeiro', [0, 129264, 159881]),
  series('fam', 'Família', [0, 27000, 27000]),
  series('inv', 'Investimentos', [0, 8000, 8000]),
]);
export const TODAY = '2026-12-01';
