import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, DefaultZIndexes, Tooltip, usePlotArea, useXAxisScale, XAxis, YAxis, ZIndexLayer } from 'recharts';
import { CalendarClock } from 'lucide-react';
import { formatBRL, formatMonthKey, type DelinquencyClient, type DelinquencyMonth, type MonthKey } from '@effinance/shared';
import { axisProps, CHART_COLORS, CHART_TEXT, ChartBox, gridProps, LegendDot, moneyAxisFormatter, periodAxisProps, StripeDefs, stripeFill, useStripeScope } from '@/components/charts/chart-utils';
import { MonthHighlight, MonthTick } from '@/components/charts/month-highlight';
import { niceDomain, trimLeadingEmpty, yAxisWidth } from '@/components/charts/chart-scale';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useElementSize } from '@/lib/use-element-size';
import { pluralize } from '@/lib/utils';
import { formatDays, lateFinding, lateRateRow, monthBars, type BarMode, type MonthBar } from '../delinquency-view';

const ON_TIME = CHART_COLORS.success;
const PAID_LATE = CHART_COLORS.red;
const OPEN_LATE = CHART_COLORS.danger;

const wholePercent = (ratio: number) => `${Math.round(ratio * 100)}%`;

interface Point extends MonthBar {
  /** "Out/26" (the axis value; "parcial" goes on a second line). */
  tick: string;
  source: DelinquencyMonth;
  /** Days since the oldest receivable of the month still open (from the clients' overdue lists). */
  openAge: number | null;
}

/** Oldest open receivable of each due month, in days (the tooltip says "vencida há N dias"). */
function openAges(clients: readonly DelinquencyClient[]): Map<MonthKey, number> {
  const ages = new Map<MonthKey, number>();
  for (const c of clients) {
    for (const item of c.overdue) {
      const month = item.date.slice(0, 7) as MonthKey;
      ages.set(month, Math.max(ages.get(month) ?? 0, item.daysLate));
    }
  }
  return ages;
}

/**
 * "Como cada mês foi pago": one stacked bar per due month (no prazo · pago com atraso · vencido em
 * aberto, listrado), by count or by value, the current month lighter and marked as partial. The late
 * share goes in a "Com atraso" row under the axis; the days late live in the balloon.
 */
export function DelinquencyChart({ monthly, clients, lateRate }: { monthly: DelinquencyMonth[]; clients: readonly DelinquencyClient[]; lateRate: number }) {
  const [mode, setMode] = useState<BarMode>('count');
  const [hover, setHover] = useState<string>();
  const scope = useStripeScope();
  const box = useElementSize();
  // Phones: no label column on the left ("Com atraso" goes under the row), so the months get the width.
  const narrow = box.width > 0 && box.width < 480;
  const ages = useMemo(() => openAges(clients), [clients]);
  // Leading months without receivables say nothing (a new office): start at the first one, 4 at least.
  const data = useMemo<Point[]>(() => {
    const bars = monthBars(monthly, mode).map((bar, i) => ({ ...bar, tick: formatMonthKey(bar.month, 'short'), source: monthly[i]!, openAge: ages.get(bar.month) ?? null }));
    return bars.slice(trimLeadingEmpty(monthly.map((m) => m.dueCount)));
  }, [monthly, mode, ages]);
  const hasData = data.some((d) => d.onTime + d.paidLate + d.openLate > 0);
  const axis = niceDomain(data.map((d) => d.onTime + d.paidLate + d.openLate));
  const tick = mode === 'count' ? (v: number) => String(v).replace('.', ',') : moneyAxisFormatter;
  const width = yAxisWidth(axis.ticks, tick);
  const row = lateRateRow(data);
  const partial = data.find((d) => d.partial);
  const modeControl = (
    <SegmentedControl<BarMode>
      size="sm"
      ariaLabel="Medida do gráfico"
      value={mode}
      onChange={setMode}
      options={[
        { value: 'count', label: 'Quantidade' },
        { value: 'amount', label: 'Valor' },
      ]}
    />
  );

  return (
    <Card className="@container flex h-full min-w-0 flex-col p-4 sm:p-5">
      <CardHeader title="Como cada mês foi pago" action={<span className="hidden @[480px]:block">{modeControl}</span>} />
      {/* Narrow cards: the control under the title, so the title keeps its width. */}
      <div className="mt-3 @[480px]:hidden">{modeControl}</div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <LegendDot size="sm" color={ON_TIME} label="No prazo" />
        <LegendDot size="sm" color={PAID_LATE} label="Pago com atraso" />
        <LegendDot size="sm" color={OPEN_LATE} label="Vencido em aberto" striped />
      </div>
      {hasData ? (
        <div
          ref={box.ref}
          className="mt-2 flex min-h-72 flex-1 flex-col sm:min-h-80"
          role="img"
          aria-label={`${lateFinding(monthly, lateRate)}. ${data.map((d) => `${d.tick}: ${d.rate === null ? 'sem taxa' : `${wholePercent(d.rate)} com atraso`}`).join('; ')}.`}
        >
          <ChartBox>
            <BarChart
              data={data}
              margin={{ top: 8, right: 4, left: narrow ? 0 : Math.max(0, RATE_LABEL_WIDTH - width), bottom: RATE_ROW_HEIGHT + (narrow ? 16 : 0) }}
              barCategoryGap="30%"
              accessibilityLayer={false}
              onMouseMove={(st) => setHover(st?.activeLabel === undefined ? undefined : String(st.activeLabel))}
              onMouseLeave={() => setHover(undefined)}
            >
              <StripeDefs scope={scope} />
              <CartesianGrid {...gridProps} />
              <MonthHighlight at={hover} />
              <XAxis dataKey="tick" {...periodAxisProps(data.length)} height={30} tick={<MonthTick active={hover} partial={partial?.tick} />} />
              <YAxis {...axisProps} domain={axis.domain} ticks={axis.ticks} interval={0} allowDecimals={mode === 'count'} tickFormatter={tick} width={width} />
              <Tooltip cursor={false} content={<PaidTooltip mode={mode} />} />
              {SEGMENTS.map((seg, i) => (
                <Bar
                  key={seg}
                  dataKey={seg}
                  name={SEGMENT_NAMES[seg]}
                  stackId="paid"
                  fill={seg === 'openLate' ? stripeFill('danger', scope) : SEGMENT_FILL[seg]}
                  maxBarSize={24}
                  radius={i === SEGMENTS.length - 1 ? [2, 2, 0, 0] : undefined}
                  stroke="var(--app-surface)"
                  strokeWidth={seg === 'onTime' ? 0 : 1}
                  isAnimationActive={false}
                >
                  {data.map((d) => (
                    <Cell key={d.month} fillOpacity={d.partial ? 0.55 : 1} />
                  ))}
                </Bar>
              ))}
              <RateRow narrow={narrow} cells={row.cells.map((c, i) => ({ ...c, tick: data[i]!.tick }))} />
            </BarChart>
          </ChartBox>
        </div>
      ) : (
        <EmptyState compact className="mt-4" icon={<CalendarClock />} title="Nenhuma mensalidade vencida no período" />
      )}
    </Card>
  );
}

/** Room on the left for "Com atraso" and below the axis for the row. */
const RATE_LABEL_WIDTH = 78;
const RATE_ROW_HEIGHT = 34;

/**
 * "Com atraso" under the axis: each month's late share in ink, a red square on the months above the
 * period's average, "—" for the partial month (pattern: one axis, the rate is not drawn on the bars).
 */
function RateRow({ cells, narrow }: { cells: { tick: string; rate: number | null; high: boolean }[]; narrow: boolean }) {
  const xScale = useXAxisScale();
  const plot = usePlotArea();
  if (!xScale || !plot) return null;
  const y = plot.y + plot.height + 30 + RATE_ROW_HEIGHT / 2 + 2;
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <g className="recharts-rate-row" style={{ fontVariantNumeric: 'tabular-nums' }}>
        <line x1={0} x2={plot.x + plot.width} y1={y - RATE_ROW_HEIGHT / 2 + 2} y2={y - RATE_ROW_HEIGHT / 2 + 2} stroke={CHART_COLORS.grid} />
        <text x={narrow ? plot.x : 0} y={narrow ? y + 17 : y} dy="0.35em" fontSize={CHART_TEXT.axis} fill="var(--app-muted)">
          Com atraso
        </text>
        {cells.map((c) => {
          const x = xScale(c.tick, { position: 'middle' });
          if (x === undefined || !Number.isFinite(x)) return null;
          const text = c.rate === null ? '—' : wholePercent(c.rate);
          // Narrow bands (phones): the square goes above the number instead of before it.
          const square = c.high ? (narrow ? <rect x={x - 3.5} y={y - 15} width={7} height={7} rx={2} fill={CHART_COLORS.redStrong} /> : <rect x={x - 21} y={y - 4} width={8} height={8} rx={2} fill={CHART_COLORS.redStrong} />) : null;
          return (
            <g key={c.tick}>
              {square}
              <text x={c.high && !narrow ? x + 5 : x} y={y} dy="0.35em" textAnchor="middle" fontSize={narrow ? CHART_TEXT.axis : CHART_TEXT.value} fontWeight={c.rate === null ? 400 : 600} fill={c.rate === null ? 'var(--app-subtle)' : CHART_COLORS.ink}>
                {text}
              </text>
            </g>
          );
        })}
      </g>
    </ZIndexLayer>
  );
}

const SEGMENTS = ['onTime', 'paidLate', 'openLate'] as const;
type Segment = (typeof SEGMENTS)[number];
const SEGMENT_NAMES: Record<Segment, string> = { onTime: 'No prazo', paidLate: 'Pago com atraso', openLate: 'Vencido em aberto' };
const SEGMENT_FILL: Record<Segment, string> = { onTime: ON_TIME, paidLate: PAID_LATE, openLate: OPEN_LATE };

function PaidTooltip({ active, payload, mode }: { active?: boolean; payload?: readonly { payload?: Point }[]; mode: BarMode }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const m = p.source;
  const value = (count: number, amount: number) => (mode === 'count' ? String(count) : formatBRL(amount));
  return (
    <div className="w-max min-w-[236px] max-w-[320px] rounded-xl border border-border bg-surface px-3 py-2.5 text-caption shadow-lg">
      <p className="mb-1.5 font-semibold text-muted">{`${formatMonthKey(m.month)} · ${pluralize(m.dueCount, 'mensalidade', 'mensalidades')}${m.partial ? ' · parcial' : ''}`}</p>
      {m.dueCount === 0 ? (
        <p className="text-muted">Nenhuma mensalidade vencida.</p>
      ) : (
        <div className="flex flex-col gap-1">
          <Row color={ON_TIME} label="No prazo" value={value(m.onTimeCount, m.onTimeAmount)} />
          <Row color={PAID_LATE} label="Pagas com atraso" value={value(m.paidLateCount, m.paidLateAmount)} />
          {m.paidLateAvgDays !== null ? <p className="-mt-0.5 pl-3.5 text-micro text-subtle">{`média de ${formatDays(m.paidLateAvgDays)} de atraso`}</p> : null}
          <Row color={OPEN_LATE} striped label="Vencidas em aberto" value={value(m.openLateCount, m.openLateAmount)} />
          {m.openLateCount > 0 && p.openAge !== null ? <p className="-mt-0.5 pl-3.5 text-micro text-subtle">{`a mais antiga vencida há ${formatDays(p.openAge)}`}</p> : null}
          <div className="mt-0.5 flex justify-between gap-3 border-t border-border pt-1.5 text-muted">
            <span className="whitespace-nowrap">{p.rate === null ? 'mês parcial, sem taxa' : `${wholePercent(p.rate)} com atraso`}</span>
            {m.lateAmount > 0 ? <span className="tabular font-semibold whitespace-nowrap text-fg">{`${formatBRL(m.lateAmount)} em atraso`}</span> : null}
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ color, label, value, striped }: { color: string; label: string; value: string; striped?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <LegendDot size="sm" color={color} label={label} striped={striped} />
      <span className="tabular font-semibold whitespace-nowrap text-fg">{value}</span>
    </div>
  );
}
