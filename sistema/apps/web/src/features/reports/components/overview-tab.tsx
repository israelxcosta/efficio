import { useState } from 'react';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { displayCompanyName, formatDateBR, formatPercent, todayISO, type OverviewReportResponse, type Transaction } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState, MiniStatGroup } from '@/components/ui/misc';
import { Skeleton, SkeletonRows } from '@/components/ui/skeleton';
import {
  axisProps,
  CHART_COLORS,
  formatMoney,
  gridProps,
  LegendDot,
  moneyAxisFormatter,
  MoneyTooltip,
  monthAxisProps,
  NegativeMark,
  SERIES_PALETTE,
  Swatch,
  trendFromChange,
  zeroLineProps,
} from '@/components/charts/chart-utils';
import { chartMotion } from '@/components/charts/chart-motion';
import { niceDomain, yAxisWidth } from '@/components/charts/chart-scale';
import { DIRECT_LABEL_GUTTER, DirectLabels } from '@/components/charts/direct-labels';
import { MonthHighlight, MonthTick, type MonthTickProps } from '@/components/charts/month-highlight';
import { StackBar, type StackSegment } from '@/components/charts/stack-bar';
import type { ChangeParts } from '@/features/dashboard/kpi-logic';
import { cn } from '@/lib/utils';
import { useOverviewReport } from '../api';
import { categoryRanking, changeText, expenseContext, expenseSituation, shortMonthLabel, trendPoints, type TrendPoint } from '../overview-logic';
import { overviewChanges, previousRange } from '../period-compare';
import { ChangeLine, ReportStat } from './report-stat';

/** "▲ 59,4% vs novembro"; "sem base em outubro" without the previous figure. */
function ChangeHint({ change, label }: { change: ChangeParts | null | undefined; label: string }) {
  if (change === undefined) return null;
  if (change === null) return <span className="text-subtle">sem base {label.replace(/^vs /, 'em ')}</span>;
  return <ChangeLine trend={trendFromChange(change)} text={changeText(change.text)} label={label} />;
}

const hatch = (color: string) =>
  `repeating-linear-gradient(135deg, ${color} 0 2px, color-mix(in oklab, ${color} 30%, transparent) 2px 5px)`; // taste-skill-ignore

export function OverviewTab({ from, to }: { from: string; to: string }) {
  const report = useOverviewReport({ from, to });
  // The same report for the period before (spec §3, Q7): every figure says if it got better.
  const previous = previousRange(from, to);
  const before = useOverviewReport({ from: previous.from, to: previous.to });
  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;
  const o = report.data;
  const v = (n: number | undefined) => (n === undefined ? '—' : formatMoney(n));
  const changes = o && before.data && !before.isPlaceholderData ? overviewChanges(o, before.data) : undefined;
  // One whole month ("vs novembro"): the ranking links to the Comparação tab (previous month × this one).
  const wholeMonth = !/\d/.test(previous.label);

  return (
    <div className="flex flex-col gap-4">
      <MiniStatGroup className="lg:grid-cols-[1.35fr_1fr_1fr_1fr_1fr]">
        <ReportStat
          hero
          label="Resultado"
          value={v(o?.net)}
          amount={o?.net}
          className="col-span-2 lg:col-span-1"
          hint={<ChangeHint change={changes?.net} label={previous.label} />}
        />
        <ReportStat label="Receitas" value={v(o?.income)} amount={o?.income} hint={<ChangeHint change={changes?.income} label={previous.label} />} />
        <ReportStat label="Despesas" value={v(o?.expense)} amount={o?.expense} hint={<ChangeHint change={changes?.expense} label={previous.label} />} />
        <ReportStat label="Margem" value={o ? formatPercent(o.savingsRate ?? 0, 1).replace(/^-/, '−') : '—'} amount={o?.savingsRate} hint={<ChangeHint change={changes?.savingsRate} label={previous.label} />} />
        <ReportStat
          label="Gasto médio diário"
          value={v(o?.averageDailyExpense)}
          amount={o?.averageDailyExpense}
          hint={<ChangeHint change={changes?.averageDailyExpense} label={previous.label} />}
        />
      </MiniStatGroup>

      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="min-w-0 p-5 lg:col-span-7">
          <CardHeader title="Receitas e despesas" action={<Badge size="md">Últimos 6 meses</Badge>} />
          {report.isPending ? <Skeleton className="mt-4 h-72" /> : <TrendChart points={trendPoints(o?.months)} current={to.slice(0, 7)} />}
        </Card>

        <Card className="min-w-0 p-5 lg:col-span-5">
          <CardHeader
            title="Despesas por categoria"
            subtitle={o && o.expense > 0 ? `Total ${formatMoney(o.expense)}` : undefined}
            action={
              wholeMonth ? (
                <Link to="/relatorios?aba=comparison" className="shrink-0 text-caption font-semibold text-brand-text hover:underline">
                  Comparar<span className="hidden sm:inline"> com {previous.label.replace(/^vs /, '')}</span>
                </Link>
              ) : undefined
            }
          />
          {report.isPending ? <Skeleton className="mt-4 h-64" /> : o && o.expense > 0 ? <CategoryRanking report={o} /> : <EmptyState compact className="mt-4" title="Sem despesas no período" />}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <CardHeader title="Perfil das despesas" />
          {report.isPending ? (
            <Skeleton className="mt-4 h-36" />
          ) : o && o.expense > 0 ? (
            <StackBar size="lg" rows className="mt-4" segments={profileSegments(o)} />
          ) : (
            <EmptyState compact className="mt-4" title="Sem despesas no período" />
          )}
        </Card>
        <Card className="p-5">
          <CardHeader title="Formas de pagamento" />
          {report.isPending ? (
            <Skeleton className="mt-4 h-36" />
          ) : o && o.byPaymentMethod.some((m) => m.amount > 0) ? (
            <StackBar size="lg" rows hideZeroRows className="mt-4" segments={methodSegments(o)} />
          ) : (
            <EmptyState compact className="mt-4" title="Sem despesas no período" />
          )}
        </Card>
      </div>

      <Card className="p-5">
        <CardHeader
          title="Maiores despesas"
          action={
            <Link
              to={`/contas-a-pagar?${new URLSearchParams({ data: `${from.slice(0, 7)}-01`, pagos: '1', ordem: 'amount_desc' })}`}
              className="shrink-0 text-caption font-semibold text-brand-text hover:underline"
            >
              Ver todas
            </Link>
          }
        />
        {report.isPending ? (
          <SkeletonRows rows={5} className="mt-4" />
        ) : o && o.topExpenses.length ? (
          <TopExpenses items={o.topExpenses.slice(0, 5)} />
        ) : (
          <EmptyState compact className="mt-4" title="Sem despesas no período" />
        )}
      </Card>
    </div>
  );
}

/** Receitas × despesas of the last 6 months, the report's month highlighted, the result of each month under the axis. */
function TrendChart({ points, current }: { points: TrendPoint[]; current: string }) {
  const [hover, setHover] = useState<string>();
  // Phones: no room for the names beside the last bar; a legend above takes their place.
  const [narrow, setNarrow] = useState(false);
  if (points.length === 0) return <EmptyState compact className="mt-4" title="Sem lançamentos nos últimos 6 meses" />;
  const currentLabel = shortMonthLabel(current);
  const axis = niceDomain(points.flatMap((p) => [p.receitas, p.despesas]), 5);
  const width = yAxisWidth(axis.ticks);
  const last = points[points.length - 1]!;
  const gutter = narrow ? 8 : DIRECT_LABEL_GUTTER;
  const columns = { gridTemplateColumns: `${width}px repeat(${points.length}, minmax(0, 1fr)) ${gutter}px` };
  return (
    <>
      {narrow ? (
        <div className="mt-3 flex gap-4">
          <LegendDot color={CHART_COLORS.income} label="Receitas" />
          <LegendDot color={CHART_COLORS.expense} label="Despesas" />
        </div>
      ) : null}
      <div className={cn('h-64', narrow ? 'mt-2' : 'mt-4')} role="img" aria-label="Receitas e despesas por mês">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 1 }} onResize={(w) => setNarrow(w > 1 && w < 460)}>
          <BarChart
            data={points}
            margin={{ left: 0, right: gutter, top: 8, bottom: 0 }}
            barGap={4}
            onMouseMove={(s) => setHover(s?.activeLabel as string | undefined)}
            onMouseLeave={() => setHover(undefined)}
          >
            <CartesianGrid {...gridProps} />
            <MonthHighlight at={hover ?? currentLabel} />
            <XAxis dataKey="label" {...monthAxisProps} tick={narrow ? <ShortMonthTick active={hover ?? currentLabel} /> : <MonthTick active={hover ?? currentLabel} />} />
            <YAxis {...axisProps} domain={axis.domain} ticks={axis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={width} />
            <ReferenceLine {...zeroLineProps} />
            <Tooltip
              cursor={false}
              content={
                <MoneyTooltip
                  names={{ receitas: 'Receitas', despesas: 'Despesas' }}
                  extraRows={(p) => [{ key: 'resultado', label: 'Resultado', value: Number(p?.resultado ?? 0), result: true }]}
                  results={['resultado']}
                  signed={['resultado']}
                />
              }
            />
            <Bar dataKey="receitas" name="receitas" fill={CHART_COLORS.income} radius={[2, 2, 0, 0]} maxBarSize={24} {...chartMotion()} />
            <Bar dataKey="despesas" name="despesas" fill={CHART_COLORS.expense} radius={[2, 2, 0, 0]} maxBarSize={24} {...chartMotion()} />
            {narrow ? null : (
              <DirectLabels
                dx={12}
                labels={[
                  { key: 'r', label: 'Receitas', value: last.receitas, color: CHART_COLORS.income },
                  { key: 'd', label: 'Despesas', value: last.despesas, color: CHART_COLORS.expense },
                ]}
              />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
      {/* The result of each month, under its bars (phones: a list of months). */}
      <div className="mt-2 hidden items-center border-t border-border pt-2.5 sm:grid" style={columns}>
        <span className="text-mini font-semibold text-muted">Resultado</span>
        {points.map((p) => (
          <span
            key={p.month}
            className={cn('tabular flex items-center justify-center gap-1 text-mini whitespace-nowrap text-fg', p.label === currentLabel ? 'font-bold' : 'font-semibold')}
          >
            {p.resultado < 0 ? <NegativeMark /> : null}
            {formatMoney(p.resultado, { plus: true })}
          </span>
        ))}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-border pt-3 text-mini sm:hidden">
        <dt className="col-span-2 text-mini font-semibold text-muted">Resultado</dt>
        {points.map((p) => (
          <div key={p.month} className="flex items-center justify-between gap-2">
            <dt className={cn('text-muted', p.label === currentLabel && 'font-semibold text-fg')}>{p.label}</dt>
            <dd className="tabular flex items-center gap-1.5 font-semibold whitespace-nowrap text-fg">
              {p.resultado < 0 ? <NegativeMark /> : null}
              {formatMoney(p.resultado, { plus: true })}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** Phones: "Jul" instead of "Jul/26" (six months always fit; the balloon keeps the year). */
function ShortMonthTick({ payload, active, ...props }: MonthTickProps) {
  const value = String(payload?.value ?? '');
  return <MonthTick {...props} payload={{ value: value.slice(0, 3) }} active={active === value ? value.slice(0, 3) : undefined} />;
}

/** Ranking with bars on one scale (the largest fills it); "Sem categoria" hatched grey, with "Classificar". */
function CategoryRanking({ report }: { report: OverviewReportResponse }) {
  const rows = categoryRanking(report.topCategories, report.expense);
  return (
    <ul className="mt-3 flex flex-col">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 py-2">
          <span className="flex min-w-0 items-baseline gap-2 text-body-sm font-medium text-fg">
            <span className={r.uncategorized ? 'shrink-0' : 'truncate'}>{r.name}</span>
            {r.uncategorized ? (
              <Link
                to={`/contas-a-pagar?${new URLSearchParams({ data: `${report.from.slice(0, 7)}-01`, pagos: '1', categoria: 'none' })}`}
                className="shrink-0 text-caption font-semibold text-brand-text hover:underline"
              >
                Classificar
              </Link>
            ) : null}
          </span>
          <span className="tabular text-body-sm font-semibold whitespace-nowrap text-fg">
            {formatMoney(r.amount)}
            <span className="ml-2 inline-block w-9 text-right font-medium text-muted">{Math.round(r.share * 100)}%</span>
          </span>
          <span aria-hidden className="col-span-2 h-2 rounded-[2px] bg-bg-subtle">
            <span
              className="block h-full min-w-1 rounded-[2px]"
              style={{
                width: `${r.width * 100}%`,
                background: r.uncategorized ? hatch(CHART_COLORS.neutralStrong) : r.others ? CHART_COLORS.neutral : SERIES_PALETTE[1],
              }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

function profileSegments(o: OverviewReportResponse): StackSegment[] {
  return [
    { label: 'Fixas', value: o.fixedExpense },
    { label: 'Variáveis', value: o.variableExpense },
    { label: 'Parceladas', value: o.installmentExpense },
  ]
    .sort((a, b) => b.value - a.value)
    .map((s, i) => ({ ...s, color: SERIES_PALETTE[i * 2] }));
}

function methodSegments(o: OverviewReportResponse): StackSegment[] {
  const known = o.byPaymentMethod.filter((m) => m.method !== null && m.amount > 0);
  const none = o.byPaymentMethod.find((m) => m.method === null && m.amount > 0);
  return [
    ...known.map((m, i) => ({ key: m.method ?? m.label, label: m.label, value: m.amount, color: SERIES_PALETTE[Math.min(i, SERIES_PALETTE.length - 1)] })),
    ...(none ? [{ key: 'none', label: 'Não informado', value: none.amount, hatch: CHART_COLORS.neutralStrong }] : []),
  ];
}

const SITUATION_COLOR = {
  paid: CHART_COLORS.income,
  overdue: CHART_COLORS.redStrong,
  today: CHART_COLORS.expense,
  open: CHART_COLORS.expense,
} as const;

/** The 5 largest expenses: description, category and supplier, account, due date, situation, a proportional bar and the value. */
function TopExpenses({ items }: { items: Transaction[] }) {
  const today = todayISO();
  const max = Math.max(...items.map((t) => t.amount));
  return (
    <div className="mt-3">
      <div className="hidden grid-cols-[1.5rem_minmax(0,2.4fr)_minmax(0,1.3fr)_6.5rem_9rem_minmax(4rem,1fr)_8rem] gap-x-4 border-b border-border pb-2 text-mini font-medium text-muted lg:grid">
        <span>#</span>
        <span>Despesa</span>
        <span>Conta</span>
        <span className="text-right">Vencimento</span>
        <span>Situação</span>
        <span />
        <span className="text-right">Valor</span>
      </div>
      <ol>
        {items.map((t, i) => {
          const situation = expenseSituation(t, today);
          const account = t.account?.name ?? t.creditCard?.name ?? '—';
          return (
            <li
              key={t.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-border py-3 last:border-0 lg:grid-cols-[1.5rem_minmax(0,2.4fr)_minmax(0,1.3fr)_6.5rem_9rem_minmax(4rem,1fr)_8rem]"
            >
              <span className="tabular hidden text-caption text-muted lg:block">{i + 1}</span>
              <span className="min-w-0">
                <span className="block truncate text-body-sm font-medium text-fg">{t.description}</span>
                <span className="block truncate text-caption text-muted">{expenseContext(t, displayCompanyName)}</span>
              </span>
              <span className="hidden truncate text-body-sm text-muted lg:block">{account}</span>
              <span className="tabular hidden text-right text-body-sm text-fg lg:block">{formatDateBR(t.date)}</span>
              <span className="col-start-1 row-start-2 flex flex-wrap items-center gap-2 lg:col-start-auto lg:row-start-auto">
                <Badge className="gap-1.5 text-fg">
                  <Swatch color={SITUATION_COLOR[situation.tone]} striped={situation.tone === 'open' || situation.tone === 'today'} />
                  {situation.label}
                </Badge>
                <span className="tabular text-caption text-muted lg:hidden">
                  {formatDateBR(t.date)} · {account}
                </span>
              </span>
              <span aria-hidden className="hidden h-2 rounded-[2px] bg-bg-subtle lg:block">
                <span className="block h-full min-w-1 rounded-[2px]" style={{ width: `${(t.amount / max) * 100}%`, backgroundColor: CHART_COLORS.expense }} />
              </span>
              <span className="tabular col-start-2 row-span-2 row-start-1 text-right text-body-sm font-semibold whitespace-nowrap text-fg lg:col-start-auto lg:row-span-1 lg:row-start-auto">
                {formatMoney(-t.amount)}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
