import { useMemo, useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Layers } from 'lucide-react';
import { formatBRL, type CategoryType, type Granularity } from '@effinance/shared';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/misc';
import { MetricStrip } from '@/components/ui/metric-strip';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { axisProps, moneyAxisFormatter, MoneyTooltip, OTHERS_COLOR, SERIES_PALETTE } from '@/components/charts/chart-utils';
import { chartMotion } from '@/components/charts/chart-motion';
import { useCategoryReport } from '../api';
import { CategoryMatrixCard } from '../category-matrix/category-matrix-card';
import { buildCategoryMatrix, matrixKpis } from '../category-matrix/matrix-logic';
import { todayISO } from '@effinance/shared';

export const GRANULARITY_OPTIONS: { value: Granularity; label: string }[] = [
  { value: 'day', label: 'Dia' },
  { value: 'week', label: 'Semana' },
  { value: 'month', label: 'Mês' },
  { value: 'year', label: 'Ano' },
];

const MAX_SERIES = 8;

/**
 * Indicators of the period, the table "Evolução por categoria" (income and expense by category, period
 * by period) and the chart of one type (stacked bars + total line, projected periods shaded).
 */
export function CategoriesTab({ from, to }: { from: string; to: string }) {
  const incomeMonthly = useCategoryReport({ from, to, type: 'income', granularity: 'month', status: 'all' });
  const expenseMonthly = useCategoryReport({ from, to, type: 'expense', granularity: 'month', status: 'all' });
  const kpis = useMemo(
    () =>
      incomeMonthly.data && expenseMonthly.data
        ? matrixKpis(buildCategoryMatrix(incomeMonthly.data, expenseMonthly.data, 'month', todayISO()))
        : null,
    [incomeMonthly.data, expenseMonthly.data],
  );
  const [type, setType] = useState<CategoryType>('expense');
  const [granularity, setGranularity] = useState<Granularity>('month');
  const [status, setStatus] = useState<'all' | 'paid'>('all');
  const report = useCategoryReport({ from, to, type, granularity, status });
  const r = report.data;

  const { chartData, series } = useMemo(() => {
    if (!r) return { chartData: [], series: [] as { key: string; name: string; color: string }[] };
    const sorted = [...r.series].sort((a, b) => b.total - a.total);
    const head = sorted.slice(0, MAX_SERIES);
    const rest = sorted.slice(MAX_SERIES);
    const series = head.map((s, i) => ({ key: `s${i}`, name: s.name, color: SERIES_PALETTE[i % SERIES_PALETTE.length]! }));
    if (rest.length) series.push({ key: 'others', name: 'Outros', color: OTHERS_COLOR });
    const chartData = r.periods.map((p, pi) => {
      const row: Record<string, number | string | boolean> = { label: p.label, projected: p.projected, total: r.totals[pi] ?? 0 };
      head.forEach((s, i) => (row[`s${i}`] = s.values[pi] ?? 0));
      if (rest.length) row.others = rest.reduce((acc, s) => acc + (s.values[pi] ?? 0), 0);
      return row;
    });
    return { chartData, series };
  }, [r]);

  const projected = r?.periods.filter((p) => p.projected) ?? [];
  const names = Object.fromEntries([...series.map((s) => [s.key, s.name]), ['total', 'Total']]);

  const money = (v: number, tone?: 'income' | 'expense' | 'result') => (
    <span className={tone === 'income' || (tone === 'result' && v > 0) ? 'text-success' : tone === 'expense' || (tone === 'result' && v < 0) ? 'text-danger' : undefined}>
      {tone === 'result' && v > 0 ? '+' : ''}
      {formatBRL(v)}
    </span>
  );
  const monthly = incomeMonthly.isError ? incomeMonthly : expenseMonthly;

  return (
    <div className="flex flex-col gap-4">
      <MetricStrip
        cells={[
          {
            key: 'income',
            label: 'Receitas no período',
            value: kpis ? money(kpis.income, 'income') : '—',
            footer: kpis ? `média ${formatBRL(kpis.incomeAverage)} por mês` : undefined,
          },
          {
            key: 'expense',
            label: 'Despesas no período',
            value: kpis ? money(kpis.expense, 'expense') : '—',
            footer: kpis ? `média ${formatBRL(kpis.expenseAverage)} por mês` : undefined,
          },
          {
            key: 'result',
            label: 'Resultado',
            value: kpis ? money(kpis.result, 'result') : '—',
            footer: kpis && kpis.activeMonths > 0 ? `${kpis.positiveMonths} de ${kpis.activeMonths} ${kpis.activeMonths === 1 ? 'mês positivo' : 'meses positivos'}` : undefined,
          },
          {
            key: 'margin',
            label: 'Margem',
            value: kpis?.margin !== null && kpis?.margin !== undefined ? `${(kpis.margin * 100).toFixed(1).replace('.', ',')}%` : '—',
          },
        ]}
      />

      {monthly.isError ? (
        <ErrorState error={monthly.error} onRetry={() => monthly.refetch()} />
      ) : (
        <CategoryMatrixCard
          income={incomeMonthly.data}
          expense={expenseMonthly.data}
          pending={incomeMonthly.isPending || expenseMonthly.isPending}
          from={from}
          to={to}
        />
      )}

      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Tipo"
            value={type}
            onChange={setType}
            options={[
              { value: 'expense', label: 'Despesas' },
              { value: 'income', label: 'Receitas' },
            ]}
          />
          <SegmentedControl ariaLabel="Agrupar por" value={granularity} onChange={setGranularity} options={GRANULARITY_OPTIONS} />
        </div>
        <SegmentedControl
          ariaLabel="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'Realizado + previsto' },
            { value: 'paid', label: 'Somente realizado' },
          ]}
        />
      </Card>



      {report.isError ? (
        <ErrorState error={report.error} onRetry={() => report.refetch()} />
      ) : (
        <Card className="p-5">
          <CardHeader
            title={type === 'expense' ? 'Despesas por categoria' : 'Receitas por categoria'}
            info="Barras empilhadas por período · linha = total · área sombreada = projeção."
            icon={<Layers />}
          />
          <div className="mt-4 h-80">
            {report.isPending ? (
              <Skeleton className="h-full" />
            ) : !r || r.total === 0 ? (
              <EmptyState className="h-full" title="Sem lançamentos no período" description="Ajuste o período ou registre lançamentos para ver a evolução." />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ left: -4, right: 8, top: 8 }}>
                  <CartesianGrid vertical={false} stroke="var(--app-chart-grid)" strokeDasharray="4 4" />
                  <XAxis dataKey="label" {...axisProps} />
                  <YAxis {...axisProps} tickFormatter={moneyAxisFormatter} width={56} />
                  {projected.length ? (
                    <ReferenceArea
                      x1={projected[0]!.label}
                      x2={projected[projected.length - 1]!.label}
                      fill="var(--app-chart-accent)"
                      fillOpacity={0.06}
                      stroke="var(--app-chart-accent)"
                      strokeOpacity={0.2}
                      strokeDasharray="4 4"
                      label={{ value: 'Projeção', position: 'insideTop', fill: 'var(--app-muted)', fontSize: 11 }}
                    />
                  ) : null}
                  <Tooltip cursor={{ fill: 'var(--app-bg-subtle)' }} content={<MoneyTooltip names={names} hideZero />} />
                  {series.map((s, i) => (
                    <Bar
                      key={s.key}
                      dataKey={s.key}
                      name={s.key}
                      stackId="a"
                      fill={s.color}
                      maxBarSize={44}
                      radius={i === series.length - 1 ? [6, 6, 0, 0] : [0, 0, 0, 0]}
                      {...chartMotion()}
                    />
                  ))}
                  <Line type="linear" dataKey="total" name="total" stroke="var(--app-fg)" strokeWidth={2} dot={false} {...chartMotion()} />
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>
          {series.length ? (
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
              {series.map((s) => (
                <span key={s.key} className="flex items-center gap-1.5 text-mini text-muted">
                  <span className="size-2.5 rounded-full" style={{ backgroundColor: s.color }} /> {s.name}
                </span>
              ))}
            </div>
          ) : null}
        </Card>
      )}

    </div>
  );
}
