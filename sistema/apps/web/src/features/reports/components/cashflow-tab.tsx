import { useState, type ReactNode } from 'react';
import { Bar, CartesianGrid, ComposedChart, DefaultZIndexes, Line, ReferenceLine, ResponsiveContainer, Tooltip, usePlotArea, useXAxisDomain, useXAxisScale, XAxis, YAxis, ZIndexLayer } from 'recharts';
import { Download } from 'lucide-react';
import { formatDateBR, todayISO, type Granularity } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { MetricStrip } from '@/components/ui/metric-strip';
import { ErrorState } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  axisProps,
  CHART_COLORS,
  clickableTooltipProps,
  formatMoney,
  gridProps,
  moneyAxisFormatter,
  MoneyTooltip,
  NegativeMark,
  periodAxisProps,
  StripeDefs,
  stripeFill,
  TrendMark,
  trendOf,
  useStripeScope,
  zeroLineProps,
} from '@/components/charts/chart-utils';
import { monthNameOf } from '@/components/charts/chart-axis';
import { chartMotion } from '@/components/charts/chart-motion';
import { DIRECT_LABEL_GUTTER, DirectLabels, type DirectLabel } from '@/components/charts/direct-labels';
import { MonthHighlight, MonthTick } from '@/components/charts/month-highlight';
import { ResultMarker } from '@/components/charts/result-marker';
import { niceDomain, yAxisWidth } from '@/components/charts/chart-scale';
import { useAccounts } from '@/features/accounts/api';
import { saveBlob } from '@/lib/api';
import { csvMoney, toCsv } from '@/lib/csv';
import { cn } from '@/lib/utils';
import { useCashflowReport } from '../api';
import {
  cashflowRow,
  cashflowTitles,
  currentPeriod,
  idleRangeLabel,
  periodWord,
  periodsWith,
  splitIdle,
  statementHref,
  type CashflowRow,
} from '../cashflow-logic';
import { GRANULARITY_OPTIONS } from './categories-tab';

/** Bold figure + words, for the footers of the number strip. */
function Figure({ value, children }: { value: ReactNode; children: ReactNode }) {
  return (
    <>
      <b className="tabular font-semibold text-fg">{value}</b> {children}
    </>
  );
}

/**
 * Fluxo de caixa (the reference of the chart pattern): the movement of each period (entries up, exits
 * down, the result as a dash, what is still to pay hatched) and, under it, the balance at the end of
 * each period, on the same columns; the table newest first.
 */
export function CashflowTab({ from, to }: { from: string; to: string }) {
  const [granularity, setGranularity] = useState<Granularity>('month');
  const [accountId, setAccountId] = useState('');
  const [hover, setHover] = useState<string>();
  const [picked, setPicked] = useState<string>();
  const accounts = useAccounts();
  const report = useCashflowReport({ from, to, granularity, accountId: accountId || undefined });
  const r = report.data;
  const today = todayISO();

  const periods = r?.periods ?? [];
  const { idle, shown } = splitIdle(periods);
  const data = shown.map(cashflowRow);
  const titles = cashflowTitles(granularity);
  const current = currentPeriod(periods, today);
  const idleText = idle.length ? `${idleRangeLabel(idle.map((p) => p.label))} sem movimento` : null;
  const active = hover ?? picked;
  const totals = periods.reduce(
    (acc, p) => ({ in: acc.in + p.inflow, out: acc.out + p.outflow, pin: acc.pin + p.pendingInflow, pout: acc.pout + p.pendingOutflow }),
    { in: 0, out: 0, pin: 0, pout: 0 },
  );
  const accountName = accountId ? (accounts.data ?? []).find((a) => a.id === accountId)?.name : undefined;

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;

  function exportCsv() {
    if (!r) return;
    const csv = toCsv(
      [titles.column, 'Entradas recebidas', 'A receber', 'Saídas pagas', 'A pagar', 'Resultado', 'Saldo no fim do período'],
      [...r.periods]
        .reverse()
        .map((p) => [p.label, csvMoney(p.realizedInflow), csvMoney(p.pendingInflow), csvMoney(p.realizedOutflow), csvMoney(p.pendingOutflow), csvMoney(p.net), csvMoney(p.balance)]),
    );
    saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `fluxo-de-caixa-${from}-a-${to}.csv`);
  }

  // "R$ 2.629,90 a pagar em dezembro": the period, when all of it falls in one month.
  const payPeriods = periods.filter((p) => p.pendingOutflow > 0);
  const payWhen = granularity === 'month' && payPeriods.length === 1 ? ` em ${monthNameOf(payPeriods[0]!.label)}` : '';
  const forecast = to >= today;
  const change = r ? r.closingBalance - r.openingBalance : 0;
  const inCount = periodsWith(periods, 'in');
  const outCount = periodsWith(periods, 'out');

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl ariaLabel="Agrupar por" size="sm" value={granularity} onChange={setGranularity} options={GRANULARITY_OPTIONS} />
        <Select size_="sm" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="min-w-48" aria-label="Conta">
          <option value="">Todas as contas</option>
          {(accounts.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </div>

      <MetricStrip
        cells={[
          {
            key: 'opening',
            label: `Saldo em ${formatDateBR(from)}`,
            loading: !r,
            value: r ? formatMoney(r.openingBalance) : '',
            footer: accountName ?? 'Todas as contas',
          },
          {
            key: 'in',
            label: 'Entradas',
            loading: !r,
            value: r ? formatMoney(totals.in) : '',
            footer: totals.pin ? (
              <Figure value={formatMoney(totals.pin)}>a receber</Figure>
            ) : (
              <Figure value={inCount}>{`${periodWord(inCount, granularity)} com entradas`}</Figure>
            ),
          },
          {
            key: 'out',
            label: 'Saídas',
            loading: !r,
            value: r ? formatMoney(totals.out) : '',
            footer: totals.pout ? (
              <Figure value={formatMoney(totals.pout)}>{`a pagar${payWhen}`}</Figure>
            ) : (
              <Figure value={outCount}>{`${periodWord(outCount, granularity)} com saídas`}</Figure>
            ),
          },
          {
            key: 'closing',
            label: `${forecast ? 'Saldo previsto em' : 'Saldo em'} ${formatDateBR(to)}`,
            hero: true,
            loading: !r,
            value: r ? formatMoney(r.closingBalance) : '',
            footer: r ? (
              <span className="inline-flex items-center gap-1.5">
                <TrendMark {...trendOf(change)} />
                <span>
                  <Figure value={formatMoney(change, { plus: true })}>no período</Figure>
                </span>
              </span>
            ) : null,
          },
        ]}
      />

      <Card className="p-5">
        {/* The "sem movimento" badge sits beside the title, or under it on phones. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardHeader title={titles.chart} />
          {idleText ? (
            <Badge size="md" className="border border-border bg-surface text-fg">
              {idleText}
            </Badge>
          ) : null}
        </div>
        {report.isPending ? (
          <Skeleton className="mt-4 h-96" />
        ) : data.length === 0 ? (
          <EmptyState className="h-72" title="Sem dados no período" />
        ) : (
          <FlowCharts
            data={data}
            active={active}
            current={current?.label}
            granularity={granularity}
            accountId={accountId}
            onHover={setHover}
            onPick={(label) => setPicked((p) => (p === label ? undefined : label))}
          />
        )}
      </Card>

      {r && r.periods.length ? (
        <CashflowTable
          title={titles.table}
          column={titles.column}
          rows={[...data].reverse()}
          current={current?.label}
          active={active}
          idleText={idleText}
          totals={{ in: totals.in, out: totals.out, net: totals.in - totals.out, closing: r.closingBalance }}
          onExport={exportCsv}
        />
      ) : null}
    </div>
  );
}

/** Movement (top) and balance at the end of each period (below), on the same columns; one highlight for both. */
function FlowCharts({
  data,
  active,
  current,
  granularity,
  accountId,
  onHover,
  onPick,
}: {
  data: CashflowRow[];
  active: string | undefined;
  current: string | undefined;
  granularity: Granularity;
  accountId: string;
  onHover: (label: string | undefined) => void;
  onPick: (label: string) => void;
}) {
  const scope = useStripeScope();
  const flowAxis = niceDomain(data.flatMap((d) => [d.entradas + d.areceber, d.saidas + d.apagar]));
  const balanceAxis = niceDomain(data.map((d) => d.saldo));
  // One gutter for both charts, so the columns line up.
  const yWidth = Math.max(yAxisWidth(flowAxis.ticks), yAxisWidth(balanceAxis.ticks));
  const last = data[data.length - 1]!;
  // Room beside the last column for the series names and for the final balance ("R$ 62.980,09").
  const margin = { left: 0, right: Math.max(DIRECT_LABEL_GUTTER, formatMoney(last.saldo).length * 7 + 16), top: 12, bottom: 6 };
  const byLabel = new Map(data.map((d) => [d.label, d]));
  const notes = current ? { [current]: 'em curso' } : undefined;

  const labels: DirectLabel[] = [];
  if (last.entradas) labels.push({ key: 'e', label: 'Entradas', value: last.entradas / 2 });
  if (last.areceber) labels.push({ key: 'r', label: 'a receber', value: last.entradas + last.areceber / 2, tone: 'muted' });
  labels.push({ key: 'res', label: 'Resultado', value: last.resultado });
  if (last.saidas) labels.push({ key: 's', label: 'Saídas', value: last.saidas / 2 });
  if (last.apagar) labels.push({ key: 'p', label: 'a pagar', value: last.saidas + last.apagar / 2, tone: 'muted' });

  // The balloon opens on click (it holds a link); the hover highlight comes from `HoverBands`.
  const events = {
    onMouseLeave: () => onHover(undefined),
    onClick: (s: { activeLabel?: string | number }) => {
      if (s?.activeLabel !== undefined) onPick(String(s.activeLabel));
    },
  };
  const tooltip = (
    <Tooltip
      cursor={false}
      {...clickableTooltipProps}
      content={
        <MoneyTooltip
          names={{ entradas: 'Entradas', areceber: 'a receber', saidas: 'Saídas', apagar: 'a pagar' }}
          colors={{ entradas: CHART_COLORS.income, areceber: CHART_COLORS.income, saidas: CHART_COLORS.expense, apagar: CHART_COLORS.expense }}
          hideZero
          results={['resultado', 'saldo']}
          signed={['resultado']}
          extraRows={(p) => [
            { key: 'resultado', label: 'Resultado', value: Number(p?.resultado ?? 0), result: true },
            { key: 'saldo', label: granularity === 'month' ? 'Saldo no fim do mês' : 'Saldo no fim do período', value: Number(p?.saldo ?? 0), result: true, color: CHART_COLORS.ink },
          ]}
          link={(label) => {
            const row = byLabel.get(String(label));
            if (!row) return null;
            return { to: statementHref(row, granularity, accountId || undefined), label: granularity === 'month' ? undefined : `Ver lançamentos de ${row.label}` };
          }}
        />
      }
    />
  );

  return (
    <div className="mt-4">
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={margin} stackOffset="sign" {...events}>
            <StripeDefs scope={scope} />
            <CartesianGrid {...gridProps} />
            <MonthHighlight at={active} />
            <XAxis dataKey="label" {...periodAxisProps(data.length)} height={notes ? 34 : 24} tick={<MonthTick active={active} notes={notes} />} />
            <YAxis {...axisProps} domain={flowAxis.domain} ticks={flowAxis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={yWidth} />
            <ReferenceLine {...zeroLineProps} />
            {tooltip}
            <Bar dataKey="entradas" stackId="flow" fill={CHART_COLORS.income} maxBarSize={24} {...chartMotion()} />
            <Bar dataKey="areceber" stackId="flow" fill={stripeFill('income', scope)} radius={[2, 2, 0, 0]} maxBarSize={24} {...chartMotion()} />
            <Bar dataKey="saidas" stackId="flow" fill={CHART_COLORS.expense} maxBarSize={24} {...chartMotion()} />
            <Bar dataKey="apagar" stackId="flow" fill={stripeFill('expense', scope)} radius={[0, 0, 2, 2]} maxBarSize={24} {...chartMotion()} />
            <ResultMarker data={data} category={(d) => d.label} value={(d) => d.resultado} />
            <DirectLabels labels={labels} />
            <HoverBands onHover={onHover} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-4 border-t border-border pt-4">
        <h3 className="text-body-sm font-semibold text-fg">{granularity === 'month' ? 'Saldo no fim do mês' : 'Saldo no fim do período'}</h3>
        <div className="mt-2 h-40">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={margin} {...events}>
              <CartesianGrid {...gridProps} />
              <MonthHighlight at={active} overshoot={0} />
              {/* Band scale, like the bars above: each point sits in the middle of its month's column. */}
              <XAxis dataKey="label" hide scale="band" />
              <YAxis {...axisProps} domain={balanceAxis.domain} ticks={balanceAxis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={yWidth} />
              <ReferenceLine {...zeroLineProps} />
              {tooltip}
              <Line
                type="linear"
                dataKey="saldo"
                stroke={CHART_COLORS.ink}
                strokeWidth={2}
                dot={(props: { cx?: number; cy?: number; index?: number; payload?: CashflowRow }) => {
                  const { cx, cy, index, payload } = props;
                  const show = index === data.length - 1 || (payload && payload.label === active);
                  if (!show || cx === undefined || cy === undefined) return <g key={`d${index}`} />;
                  const end = index === data.length - 1 && payload?.label !== active;
                  return (
                    <circle
                      key={`d${index}`}
                      cx={cx}
                      cy={cy}
                      r={end ? 3 : 4}
                      fill={end ? CHART_COLORS.ink : 'var(--app-surface)'}
                      stroke={CHART_COLORS.ink}
                      strokeWidth={end ? 0 : 2}
                    />
                  );
                }}
                activeDot={false}
                {...chartMotion()}
              />
              <DirectLabels labels={[{ key: 'saldo', label: formatMoney(last.saldo), value: last.saldo }]} />
              <HoverBands onHover={onHover} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

/**
 * Invisible column per period, above the marks, that reports the period under the mouse (the
 * highlight of both charts and of the table row). Clicks go through to the chart (the balloon).
 */
function HoverBands({ onHover }: { onHover: (label: string | undefined) => void }) {
  const xScale = useXAxisScale();
  const domain = useXAxisDomain();
  const plot = usePlotArea();
  if (!xScale || !plot || !domain) return null;
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <g className="recharts-hover-bands">
        {domain.map((c) => {
          const start = xScale(c, { position: 'start' });
          const end = xScale(c, { position: 'end' });
          if (start === undefined || end === undefined || !Number.isFinite(start) || !Number.isFinite(end)) return null;
          return (
            <rect
              key={String(c)}
              x={start}
              y={plot.y}
              width={Math.max(0, end - start)}
              height={plot.height}
              fill="transparent"
              onMouseEnter={() => onHover(String(c))}
            />
          );
        })}
      </g>
    </ZIndexLayer>
  );
}

function CashflowTable({
  title,
  column,
  rows,
  current,
  active,
  idleText,
  totals,
  onExport,
}: {
  title: string;
  column: string;
  rows: CashflowRow[];
  current: string | undefined;
  active: string | undefined;
  idleText: string | null;
  totals: { in: number; out: number; net: number; closing: number };
  onExport: () => void;
}) {
  const num = 'px-3 py-3 text-right align-middle';
  const signed = (v: number) => (
    <span className="tabular inline-flex items-center justify-end gap-2">
      {v < 0 ? <NegativeMark /> : null}
      {formatMoney(v, { plus: true })}
    </span>
  );
  const plain = (v: number) => <span className={cn('tabular', v === 0 && 'text-subtle')}>{v === 0 ? '—' : formatMoney(v)}</span>;
  const tag = (label: string) => (label === current ? <Badge className="ml-2 border border-border bg-surface font-medium text-fg">em curso</Badge> : null);
  return (
    <Card className="p-5">
      <CardHeader
        title={title}
        action={
          <Button variant="outline" size="sm" onClick={onExport}>
            <Download /> Exportar CSV
          </Button>
        }
      />
      <table className="mt-4 hidden w-full text-body-sm md:table">
        <thead className="text-caption text-muted">
          <tr className="border-b border-border">
            <th className="py-3 pr-3 text-left font-medium">{column}</th>
            <th className="px-3 py-3 text-right font-medium">Entradas</th>
            <th className="px-3 py-3 text-right font-medium">Saídas</th>
            <th className="px-3 py-3 text-right font-medium">Resultado</th>
            <th className="py-3 pl-3 text-right font-medium">{column === 'Mês' ? 'Saldo no fim do mês' : 'Saldo no fim do período'}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((p) => (
            <tr key={p.key} className={cn(p.label === active && 'bg-surface-muted')}>
              <td className="py-3 pr-3 font-semibold whitespace-nowrap text-fg">
                {p.label}
                {tag(p.label)}
              </td>
              <td className={num}>
                {plain(p.entradas)}
                {p.areceber ? <span className="tabular block text-caption text-muted">{`+${formatMoney(p.areceber)} a receber`}</span> : null}
              </td>
              <td className={num}>
                {plain(p.saidas)}
                {p.apagar ? <span className="tabular block text-caption text-muted">{`+${formatMoney(-p.apagar)} a pagar`}</span> : null}
              </td>
              <td className={cn(num, 'font-semibold text-fg')}>{signed(p.resultado)}</td>
              <td className="py-3 pl-3 text-right font-semibold text-fg">
                <span className="tabular inline-flex items-center gap-2">
                  {p.saldo < 0 ? <NegativeMark /> : null}
                  {formatMoney(p.saldo)}
                </span>
              </td>
            </tr>
          ))}
          {idleText ? (
            <tr>
              <td colSpan={5} className="py-3 text-muted">
                {idleText}
              </td>
            </tr>
          ) : null}
        </tbody>
        <tfoot className="border-t border-border-strong font-semibold text-fg">
          <tr>
            <td className="py-3 pr-3">Total</td>
            <td className={num}>{formatMoney(totals.in)}</td>
            <td className={num}>{formatMoney(-totals.out)}</td>
            <td className={num}>{signed(totals.net)}</td>
            <td className="py-3 pl-3 text-right">
              <span className="tabular inline-flex items-center gap-2">
                {totals.closing < 0 ? <NegativeMark /> : null}
                {formatMoney(totals.closing)}
              </span>
            </td>
          </tr>
        </tfoot>
      </table>

      {/* Phones: one block per period. */}
      <ul className="mt-4 divide-y divide-border border-t border-border md:hidden">
        {rows.map((p) => (
          <li key={p.key} className="flex flex-col gap-1 py-3 text-body-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-fg">
                {p.label}
                {tag(p.label)}
              </span>
              <span className="font-semibold text-fg">{signed(p.resultado)}</span>
            </div>
            <MobileLine label="Entradas" value={plain(p.entradas)} note={p.areceber ? `+${formatMoney(p.areceber)} a receber` : undefined} />
            <MobileLine label="Saídas" value={plain(p.saidas)} note={p.apagar ? `+${formatMoney(-p.apagar)} a pagar` : undefined} />
            <MobileLine label="Saldo no fim" value={<span className="tabular">{formatMoney(p.saldo)}</span>} />
          </li>
        ))}
        {idleText ? <li className="py-3 text-body-sm text-muted">{idleText}</li> : null}
        <li className="flex flex-col gap-1 py-3 text-body-sm">
          <div className="flex items-center justify-between gap-2 font-semibold text-fg">
            <span>Total</span>
            {signed(totals.net)}
          </div>
          <MobileLine label="Entradas" value={<span className="tabular">{formatMoney(totals.in)}</span>} />
          <MobileLine label="Saídas" value={<span className="tabular">{formatMoney(-totals.out)}</span>} />
        </li>
      </ul>
    </Card>
  );
}

function MobileLine({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-caption">
      <span className="text-muted">{label}</span>
      <span className="text-right text-fg">
        {value}
        {note ? <span className="tabular block text-micro text-muted">{note}</span> : null}
      </span>
    </div>
  );
}
