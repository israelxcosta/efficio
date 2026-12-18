import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, DefaultZIndexes, ReferenceLine, ResponsiveContainer, Tooltip, useXAxisScale, useYAxisScale, XAxis, YAxis, ZIndexLayer } from 'recharts';
import { todayISO, type CategoryReportResponse, type CategoryType, type Granularity } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState, MiniStatGroup } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton, SkeletonRows } from '@/components/ui/skeleton';
import {
  axisProps,
  CHART_COLORS,
  CHART_TEXT,
  clickableTooltipProps,
  formatMoney,
  gridProps,
  LegendDot,
  moneyAxisFormatter,
  MoneyTooltip,
  periodAxisProps,
  StripeDefs,
  stripeFill,
  useStripeScope,
  zeroLineProps,
} from '@/components/charts/chart-utils';
import { niceDomain, yAxisWidth } from '@/components/charts/chart-scale';
import { chartMotion } from '@/components/charts/chart-motion';
import { DIRECT_LABEL_GUTTER, DirectLabels, type DirectLabel } from '@/components/charts/direct-labels';
import { MonthHighlight, MonthTick } from '@/components/charts/month-highlight';
import { useCategoryReport } from '../api';
import { CategoryMatrixCard, MATRIX_SERIES, rankSwatch } from '../category-matrix/category-matrix-card';
import {
  buildCategoryMatrix,
  emptyMonthsLabel,
  firstActiveMonth,
  matrixKpis,
  rankCategories,
  sliceReport,
  type RankedCategory,
} from '../category-matrix/matrix-logic';
import { ChangeLine, ReportStat } from './report-stat';

/** Grouping options of the period charts (the cash flow uses them too). */
export const GRANULARITY_OPTIONS: { value: Granularity; label: string }[] = [
  { value: 'day', label: 'Dia' },
  { value: 'week', label: 'Semana' },
  { value: 'month', label: 'Mês' },
  { value: 'year', label: 'Ano' },
];

type Status = 'all' | 'paid';

/**
 * Categorias: one filter bar for the whole page (type and status), 4 figures, the stacked chart by
 * month with the names beside the last bar, the ranking of the period with a minichart per category
 * and the neutral table "Categoria mês a mês". Leading months without movement are left out (badge).
 */
export function CategoriesTab({ from, to }: { from: string; to: string }) {
  const [type, setType] = useState<CategoryType>('expense');
  const [status, setStatus] = useState<Status>('all');
  const incomeReport = useCategoryReport({ from, to, type: 'income', granularity: 'month', status });
  const expenseReport = useCategoryReport({ from, to, type: 'expense', granularity: 'month', status });
  const today = todayISO();

  const view = useMemo(() => {
    const inc = incomeReport.data;
    const exp = expenseReport.data;
    if (!inc || !exp) return null;
    const start = firstActiveMonth(inc, exp);
    const income = sliceReport(inc, start);
    const expense = sliceReport(exp, start);
    const kpis = matrixKpis(buildCategoryMatrix(income, expense, 'month', today));
    const skipped = emptyMonthsLabel(inc.periods.slice(0, start).map((p) => p.label));
    return { income, expense, kpis, skipped };
  }, [incomeReport.data, expenseReport.data, today]);

  const failed = incomeReport.isError ? incomeReport : expenseReport.isError ? expenseReport : null;
  if (failed) return <ErrorState error={failed.error} onRetry={() => failed.refetch()} />;
  const pending = !view;
  const k = view?.kpis;
  const report = view ? (type === 'expense' ? view.expense : view.income) : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          ariaLabel="Tipo"
          value={type}
          onChange={setType}
          options={[
            { value: 'expense', label: 'Despesas' },
            { value: 'income', label: 'Receitas' },
          ]}
        />
        <SegmentedControl
          ariaLabel="Situação"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'Realizado + previsto' },
            { value: 'paid', label: 'Somente realizado' },
          ]}
        />
      </div>

      <MiniStatGroup className="lg:grid-cols-[1.35fr_1fr_1fr_1fr]">
        <ReportStat
          hero
          label="Resultado"
          value={k ? formatMoney(k.result, { plus: true }) : '—'}
          amount={k?.result}
          className="col-span-2 lg:col-span-1"
          hint={k && k.activeMonths > 0 ? <ChangeLine trend={null} text={`${k.positiveMonths} de ${k.activeMonths}`} label={k.activeMonths === 1 ? 'mês positivo' : 'meses positivos'} /> : null}
        />
        <ReportStat
          label="Receitas"
          value={k ? formatMoney(k.income) : '—'}
          amount={k?.income}
          hint={k ? <AverageLine value={k.incomeAverage} /> : null}
        />
        <ReportStat
          label="Despesas"
          value={k ? formatMoney(k.expense) : '—'}
          amount={k?.expense}
          hint={k ? <AverageLine value={k.expenseAverage} /> : null}
        />
        <ReportStat
          label="Margem"
          value={k?.margin != null ? `${k.margin < 0 ? '−' : ''}${Math.abs(k.margin * 100).toFixed(1).replace('.', ',')}%` : '—'}
          amount={k?.margin}
          className="col-span-2 lg:col-span-1"
        />
      </MiniStatGroup>

      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="min-w-0 p-5 lg:col-span-8">
          <CardHeader
            title={type === 'expense' ? 'Despesas por mês' : 'Receitas por mês'}
            action={view?.skipped ? <Badge size="md" className="hidden sm:inline-flex">{view.skipped}</Badge> : undefined}
          />
          {view?.skipped ? <Badge className="mt-2 sm:hidden">{view.skipped}</Badge> : null}
          {pending ? (
            <Skeleton className="mt-4 h-80" />
          ) : !report || report.total === 0 ? (
            <EmptyState className="mt-4 h-80" title="Sem lançamentos no período" />
          ) : (
            <StackedChart report={report} type={type} />
          )}
        </Card>

        <Card className="min-w-0 p-5 lg:col-span-4">
          <CardHeader title="Categorias no período" subtitle={report && report.total > 0 ? `Total ${formatMoney(report.total)}` : undefined} />
          {pending ? (
            <SkeletonRows rows={6} className="mt-4" />
          ) : !report || report.total === 0 ? (
            <EmptyState compact className="mt-4" title="Sem lançamentos no período" />
          ) : (
            <Ranking report={report} type={type} />
          )}
        </Card>
      </div>

      <CategoryMatrixCard
        income={view?.income}
        expense={view?.expense}
        pending={pending}
        from={from}
        to={to}
        type={type}
        status={status}
      />
    </div>
  );
}

function AverageLine({ value }: { value: number }) {
  return (
    <span>
      média <b className="tabular font-semibold text-fg">{formatMoney(value)}</b> por mês
    </span>
  );
}

const listBase = (type: CategoryType) => (type === 'expense' ? '/contas-a-pagar' : '/contas-a-receber');

interface ChartSeries {
  key: string;
  name: string;
  color: string;
  striped: boolean;
}

/** Stacked bars by month (largest category at the bottom), names beside the last bar, the total over the current month. */
function StackedChart({ report, type }: { report: CategoryReportResponse; type: CategoryType }) {
  const scope = useStripeScope();
  const [hover, setHover] = useState<string>();
  const [narrow, setNarrow] = useState(false);
  const { data, series, partial } = useMemo(() => {
    const ranked = rankCategories(report, MATRIX_SERIES);
    const series: ChartSeries[] = ranked.map((r, i) => {
      const s = r.others ? { color: CHART_COLORS.neutral, striped: false } : rankSwatch(r, i);
      return { key: `s${i}`, name: r.name, color: s.color, striped: s.striped };
    });
    const today = todayISO();
    const partial = report.periods.find((p) => p.start <= today && today <= p.end)?.label;
    const data = report.periods.map((p, pi) => {
      const row: Record<string, number | string | boolean> = { label: p.label, month: p.start.slice(0, 7), projected: p.projected, total: report.totals[pi] ?? 0 };
      ranked.forEach((r, i) => (row[`s${i}`] = r.values[pi] ?? 0));
      return row;
    });
    return { data, series, partial };
  }, [report]);
  const axis = niceDomain(data.map((d) => Number(d.total)), 5);
  const width = yAxisWidth(axis.ticks);
  const last = data[data.length - 1]!;
  const totalAt = partial ?? String(last.label);
  // Names beside the last bar, at the middle of each part (parts that are zero there get no name).
  let base = 0;
  const labels: DirectLabel[] = [];
  series.forEach((s) => {
    const v = Number(last[s.key] ?? 0);
    if (v > 0) labels.push({ key: s.key, label: s.name, value: base + v / 2, tone: s.striped ? 'muted' : 'ink' });
    base += v;
  });
  const names = Object.fromEntries(series.map((s) => [s.key, s.name]));
  const colors = Object.fromEntries(series.map((s) => [s.key, s.color]));
  const gutter = narrow ? 36 : DIRECT_LABEL_GUTTER + 56;
  return (
    <>
      {narrow ? (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
          {series.map((s) => (
            <LegendDot key={s.key} color={s.color} striped={s.striped} label={s.name} />
          ))}
        </div>
      ) : null}
      <div className="mt-4 h-80" role="img" aria-label={type === 'expense' ? 'Despesas por mês, por categoria' : 'Receitas por mês, por categoria'}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 1 }} onResize={(w) => setNarrow(w > 1 && w < 520)}>
          <BarChart
            data={data}
            margin={{ left: 0, right: gutter, top: 24, bottom: 0 }}
            onMouseMove={(s) => setHover(s?.activeLabel as string | undefined)}
            onMouseLeave={() => setHover(undefined)}
          >
            <StripeDefs scope={scope} />
            <CartesianGrid {...gridProps} />
            <MonthHighlight at={hover ?? partial} overshoot={22} />
            <XAxis
              dataKey="label"
              {...periodAxisProps(data.length)}
              height={partial ? 32 : 24}
              tick={<MonthTick active={hover ?? partial} notes={partial ? { [partial]: 'em curso' } : undefined} />}
            />
            <YAxis {...axisProps} domain={axis.domain} ticks={axis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={width} />
            <ReferenceLine {...zeroLineProps} />
            <Tooltip
              cursor={false}
              {...clickableTooltipProps}
              content={
                <MoneyTooltip
                  names={names}
                  colors={colors}
                  hideZero
                  total
                  link={(_label, payload) => {
                    const month = payload[0]?.payload?.month;
                    return typeof month === 'string' ? { to: `${listBase(type)}?${new URLSearchParams({ data: `${month}-01`, pagos: '1' })}` } : null;
                  }}
                />
              }
            />
            {series.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.key}
                stackId="a"
                fill={s.striped ? stripeFill('neutral', scope) : s.color}
                stroke="var(--app-surface)"
                strokeWidth={i === 0 ? 0 : 1}
                maxBarSize={24}
                radius={i === series.length - 1 ? [2, 2, 0, 0] : [0, 0, 0, 0]}
                {...chartMotion()}
              />
            ))}
            <TotalLabel at={totalAt} value={Number(data.find((d) => d.label === totalAt)?.total ?? 0)} />
            {narrow ? null : <DirectLabels labels={labels} dx={14} gap={15} />}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}

/** The total written over one month's bar (the current one): the other months' totals live in the balloon. */
function TotalLabel({ at, value }: { at: string; value: number }) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  if (!x || !y || value <= 0) return null;
  const start = x(at, { position: 'start' });
  const end = x(at, { position: 'end' });
  const top = y(value);
  if (start === undefined || end === undefined || top === undefined) return null;
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <text x={(start + end) / 2} y={top - 8} textAnchor="middle" fontSize={CHART_TEXT.value} fontWeight={600} fill={CHART_COLORS.ink} className="tabular">
        {formatMoney(value)}
      </text>
    </ZIndexLayer>
  );
}

/** "Categorias no período": value, share and a bar per month (same scale for every category). */
function Ranking({ report, type }: { report: CategoryReportResponse; type: CategoryType }) {
  const rows = rankCategories(report, MATRIX_SERIES);
  const lastMonth = report.periods[report.periods.length - 1]?.start.slice(0, 7) ?? '';
  return (
    <ul className="mt-3 flex flex-col divide-y divide-border border-t border-border">
      {rows.map((r) => (
        <li key={r.key} className="flex items-center gap-3 py-2.5">
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2 text-body-sm font-medium text-fg">
              <span className={r.categoryId === null && !r.others ? 'shrink-0' : 'truncate'}>{r.name}</span>
              {r.categoryId === null && !r.others ? (
                <Link
                  to={`${listBase(type)}?${new URLSearchParams({ categoria: 'none', data: `${lastMonth}-01`, pagos: '1' })}`}
                  className="shrink-0 text-caption font-semibold text-brand-text hover:underline"
                >
                  Classificar
                </Link>
              ) : null}
            </span>
            <span className="tabular block text-caption text-muted">
              <b className="font-semibold text-fg">{formatMoney(r.total)}</b> · {Math.round(r.share * 100)}%
            </span>
          </span>
          <MiniBars row={r} />
        </li>
      ))}
    </ul>
  );
}

/** One small bar per month of the category, on its own scale (shape of the series, not its size). */
function MiniBars({ row }: { row: RankedCategory }) {
  const max = Math.max(0, ...row.values);
  const color = row.categoryId === null && !row.others ? CHART_COLORS.neutralStrong : row.others ? CHART_COLORS.neutral : 'var(--app-chart-series-2)';
  return (
    <span aria-hidden className="flex h-7 w-28 shrink-0 items-end gap-[2px] border-b border-border">
      {row.values.map((v, i) => (
        <span key={i} className="min-w-0 flex-1 rounded-t-[1px]" style={{ height: max > 0 && v > 0 ? `${Math.max(8, (v / max) * 100)}%` : 0, backgroundColor: color }} />
      ))}
    </span>
  );
}
