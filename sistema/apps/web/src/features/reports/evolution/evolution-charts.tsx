import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Bar, CartesianGrid, Cell, ComposedChart, LabelList, Line, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts';
import { formatMonthKey, type EvolutionMonth, type MonthKey } from '@effinance/shared';
import {
  axisProps,
  CHART_COLORS,
  CHART_TEXT,
  ChartBox,
  clickableTooltipProps,
  gridProps,
  LegendDot,
  moneyAxisFormatter,
  MoneyTooltip,
  periodAxisProps,
  StripeDefs,
  stripeFill,
  Swatch,
  useStripeScope,
  zeroLineProps,
} from '@/components/charts/chart-utils';
import { countAxisFormatter, longMonthLabel } from '@/components/charts/chart-axis';
import { niceDomain, yAxisWidth } from '@/components/charts/chart-scale';
import { DIRECT_LABEL_GUTTER, DirectLabels } from '@/components/charts/direct-labels';
import { MonthHighlight, MonthTick } from '@/components/charts/month-highlight';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { setActiveMonth } from '@/lib/active-month';
import { useElementSize } from '@/lib/use-element-size';
import { cn } from '@/lib/utils';
import { evolutionFinding, moneyFinding, monthName, noBillingLabel, signedCount } from './evolution-logic';

const NEW = CHART_COLORS.income;
const CHURNED = CHART_COLORS.negative;
const ACTIVE = CHART_COLORS.ink;
const BILLED = 'var(--app-chart-blue-6)';
const RECEIVED = CHART_COLORS.income;
const FEES = CHART_COLORS.incomeStrong;

export const REACTIVATION_NOTE = 'Reativações reescrevem o histórico: o cliente conta como ativo desde o início do contrato.';

interface Point {
  month: MonthKey;
  label: string;
  partial: boolean;
  source: EvolutionMonth;
}

const pointOf = (m: EvolutionMonth): Point => ({ month: m.month, label: formatMonthKey(m.month, 'short'), partial: m.partial, source: m });
const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/**
 * Count axis with whole steps (1, 2, 3, 5, 10, 20, 25, 50…) holding the data and zero in 3 to
 * `maxTicks` marks.
 */
export function countAxis(values: readonly number[], maxTicks = 6): { domain: [number, number]; ticks: number[] } {
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  if (min === 0 && max === 0) return { domain: [0, 3], ticks: [0, 1, 2, 3] };
  for (let scale = 1; ; scale *= 10) {
    for (const m of [1, 2, 3, 5]) {
      const step = m * scale;
      const lo = Math.floor(min / step);
      const hi = Math.ceil(max / step);
      if (hi - lo + 1 <= maxTicks && hi - lo + 1 >= 3) return { domain: [lo * step, hi * step], ticks: Array.from({ length: hi - lo + 1 }, (_, i) => (lo + i) * step) };
      if (hi - lo + 1 < 3) return { domain: [lo * step, Math.max(hi, lo + 2) * step], ticks: Array.from({ length: Math.max(hi, lo + 2) - lo + 1 }, (_, i) => (lo + i) * step) };
    }
  }
}

/** Axis of "Entradas e saídas de clientes": symmetric around zero with a step of headroom for the labels. */
export function movesAxis(values: readonly number[]): { domain: [number, number]; ticks: number[] } {
  const top = Math.max(1, ...values.map((v) => Math.abs(v))) + 1;
  return countAxis([-top, top], 5);
}

/** Picks the month under a click on the chart (recharts gives the index of the hovered category). */
function pickFrom(points: readonly Point[], onPick: (m: MonthKey) => void) {
  return (state: { activeTooltipIndex?: number | string | null }) => {
    const point = points[Number(state?.activeTooltipIndex)];
    if (point) onPick(point.month);
  };
}

const labelOf = (state: { activeLabel?: unknown } | null | undefined) => (state?.activeLabel === undefined ? undefined : String(state.activeLabel));

interface PortfolioProps {
  months: readonly EvolutionMonth[];
  active: MonthKey;
  /** "Dez/26" under the mouse (shared by both charts), and its setter. */
  hover: string | undefined;
  onHover: (label: string | undefined) => void;
  onPick: (month: MonthKey) => void;
  className?: string;
}

/**
 * "Carteira mês a mês" (pattern §4: one axis per chart): two small charts on the same months, one
 * over the other. "Clientes ativos" is a step line with the count at each change and "8 ativos" at the
 * end; "Entradas e saídas de clientes" has the new clients above zero (navy) and the churned below
 * (soft red), each with its own count axis. The reference month is highlighted; a click picks another.
 */
export function PortfolioChart({ months, active, hover, onHover, onPick, className }: PortfolioProps) {
  const box = useElementSize();
  const data = useMemo(
    () => months.map((m) => ({ ...pointOf(m), newClients: m.newClients, churned: -m.churnedClients, activeClients: m.activeClients })),
    [months],
  );
  const activeAxis = countAxis(data.map((d) => d.activeClients), 4);
  const moves = movesAxis(data.flatMap((d) => [d.newClients, d.churned]));
  const signed = (v: number) => countAxisFormatter(v, true);
  const width = Math.max(yAxisWidth(activeAxis.ticks, String), yAxisWidth(moves.ticks, signed));
  const activeLabel = data.find((d) => d.month === active)?.label;
  const highlight = hover ?? activeLabel;
  const partial = data.find((d) => d.partial)?.label;
  const narrow = box.width > 0 && box.width < 520;
  const margin = { top: 18, right: narrow ? 8 : DIRECT_LABEL_GUTTER, left: 0, bottom: 0 };
  const last = data.at(-1);
  const common = {
    data,
    syncId: 'evolution-portfolio',
    accessibilityLayer: false,
    onClick: pickFrom(data, onPick),
    onMouseMove: (s: { activeLabel?: unknown }) => onHover(labelOf(s)),
    onMouseLeave: () => onHover(undefined),
    className: 'cursor-pointer',
  };
  const changed = (i: number) => i === 0 || data[i]!.activeClients !== data[i - 1]!.activeClients;
  return (
    <Card className={cn('flex min-w-0 flex-col p-4 sm:p-5 print:break-inside-avoid', className)}>
      <CardHeader title="Carteira mês a mês" />
      <div ref={box.ref} role="img" aria-label={`${evolutionFinding(months, active)}. ${data.map((d) => `${d.label}: ${d.activeClients} ativos, ${signedCount(d.newClients)} novos, ${d.churned === 0 ? 0 : signedCount(d.churned)} encerrados`).join('; ')}.`}>
        <h3 className="mt-3 text-body-sm font-semibold text-fg">Clientes ativos</h3>
        <div className="mt-1 flex h-[150px] flex-col sm:h-[184px]">
          <ChartBox>
            <ComposedChart {...common} margin={{ ...margin, bottom: 8 }}>
              <CartesianGrid {...gridProps} />
              <MonthHighlight at={highlight} />
              {/* Band scale (as the bars below): the same month centres and the highlight band. */}
              <XAxis dataKey="label" hide scale="band" />
              <YAxis {...axisProps} domain={activeAxis.domain} ticks={activeAxis.ticks} interval={0} allowDecimals={false} tickFormatter={String} width={width} />
              <Line dataKey="activeClients" type="step" stroke={ACTIVE} strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false}>
                <LabelList
                  dataKey="activeClients"
                  content={(p: { x?: number | string; y?: number | string; index?: number; value?: unknown }) =>
                    p.index !== undefined && changed(p.index) && !(narrow && p.index === data.length - 1) ? (
                      <text x={Number(p.x ?? 0)} y={Number(p.y ?? 0) - 7} textAnchor="middle" fontSize={CHART_TEXT.axis} fontWeight={600} fill={CHART_COLORS.ink}>
                        {String(p.value)}
                      </text>
                    ) : null
                  }
                />
              </Line>
              {/* The last point, with "8 ativos" written beside it. */}
              <Line dataKey={(d: { label: string; activeClients: number }) => (d.label === last?.label ? d.activeClients : null)} stroke="none" dot={{ r: 3, fill: ACTIVE, strokeWidth: 0 }} activeDot={false} isAnimationActive={false} legendType="none" tooltipType="none" />
              {!narrow && last ? <DirectLabels labels={[{ key: 'active', label: `${last.activeClients} ativos`, value: last.activeClients }]} dx={4} /> : null}
            </ComposedChart>
          </ChartBox>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border pt-3">
          <h3 className="text-body-sm font-semibold text-fg">Entradas e saídas de clientes</h3>
          {narrow ? (
            <span className="flex items-center gap-3">
              <LegendDot size="sm" color={NEW} label="Novos" />
              <LegendDot size="sm" color={CHURNED} label="Encerrados" />
            </span>
          ) : null}
        </div>
        <div className="mt-1 flex h-[140px] flex-col sm:h-[150px]">
          <ChartBox>
            <ComposedChart {...common} stackOffset="sign" margin={{ ...margin, top: 8 }} barCategoryGap="30%">
              <CartesianGrid {...gridProps} />
              <MonthHighlight at={highlight} overshoot={2} />
              <XAxis dataKey="label" {...periodAxisProps(data.length)} height={30} tick={<MonthTick active={highlight} partial={partial} />} />
              <YAxis {...axisProps} domain={moves.domain} ticks={moves.ticks} interval={0} allowDecimals={false} tickFormatter={signed} width={width} />
              <ReferenceLine {...zeroLineProps} />
              <Tooltip cursor={false} content={<CountTooltip />} />
              <Bar dataKey="newClients" stackId="moves" fill={NEW} maxBarSize={24} radius={[2, 2, 0, 0]} isAnimationActive={false}>
                {data.length <= 13 ? (
                  <LabelList dataKey="newClients" position="top" formatter={(v: unknown) => (typeof v === 'number' && v > 0 ? signedCount(v) : '')} style={{ fontSize: CHART_TEXT.axis, fill: CHART_COLORS.ink, fontWeight: 600 }} />
                ) : null}
              </Bar>
              <Bar dataKey="churned" stackId="moves" fill={CHURNED} maxBarSize={24} radius={[2, 2, 0, 0]} isAnimationActive={false}>
                {data.length <= 13 ? (
                  <LabelList dataKey="churned" position="bottom" formatter={(v: unknown) => (typeof v === 'number' && v < 0 ? signedCount(v) : '')} style={{ fontSize: CHART_TEXT.axis, fill: CHART_COLORS.ink, fontWeight: 600 }} />
                ) : null}
              </Bar>
              {!narrow ? (
                <DirectLabels
                  labels={[
                    { key: 'new', label: 'Novos', value: 0.5 },
                    { key: 'churned', label: 'Encerrados', value: -0.5 },
                  ]}
                  dx={4}
                />
              ) : null}
            </ComposedChart>
          </ChartBox>
        </div>
      </div>
    </Card>
  );
}

/** Balloon of "Carteira mês a mês" in the reports' one layout (counts instead of money). */
function CountTooltip({ active, payload, label }: { active?: boolean; label?: string | number; payload?: readonly { payload?: Point }[] }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const m = p.source;
  const row = (key: string, name: string, value: string, mark: React.ReactNode) => (
    <div key={key} className="flex items-center justify-between gap-4">
      <span className="flex items-center gap-1.5 text-muted">
        {mark}
        {name}
      </span>
      <span className="tabular font-semibold text-fg">{value}</span>
    </div>
  );
  return (
    <div className="min-w-[190px] rounded-xl border border-border bg-surface px-3 py-2.5 text-caption shadow-lg">
      <p className="mb-1.5 font-semibold text-muted">{`${longMonthLabel(label)}${m.partial ? ` · até ${dayMonth(m.asOf)}` : ''}`}</p>
      <div className="flex flex-col gap-1">
        {row('new', 'Novos', signedCount(m.newClients), <Swatch color={NEW} />)}
        {row('churned', 'Encerrados', m.churnedClients === 0 ? '0' : signedCount(-m.churnedClients), <Swatch color={CHURNED} />)}
      </div>
      <div className="mt-1.5 border-t border-border pt-1.5">
        {row('active', 'Clientes ativos', String(m.activeClients), <span className="h-[3px] w-2.5 rounded-full" style={{ backgroundColor: ACTIVE }} />)}
      </div>
    </div>
  );
}

interface MoneyProps {
  months: readonly EvolutionMonth[];
  active: MonthKey;
  onPick: (month: MonthKey) => void;
  className?: string;
}

/**
 * "Faturado e recebido por mês": billed (light navy) and received (navy) side by side, and the monthly
 * fee as a step line on the same R$ axis; the partial month's received is hatched. Series are named
 * beside the last month; the balloon (on click) links to the month's receipts.
 */
export function MoneyChart({ months, active, onPick, className }: MoneyProps) {
  const scope = useStripeScope();
  const box = useElementSize();
  const [hover, setHover] = useState<string>();
  const data = useMemo(() => months.map((m) => ({ ...pointOf(m), billed: m.billed, received: m.received, recurringFees: m.recurringFees })), [months]);
  const axis = niceDomain(data.flatMap((d) => [d.billed, d.received, d.recurringFees]));
  const activeLabel = data.find((d) => d.month === active)?.label;
  const highlight = hover ?? activeLabel;
  const partialPoint = data.find((d) => d.partial);
  const last = data.at(-1);
  const narrow = box.width > 0 && box.width < 640;
  const chip = noBillingLabel(months);
  const byLabel = new Map(data.map((d) => [d.label, d]));
  return (
    <Card className={cn('flex min-w-0 flex-col p-4 sm:p-5 print:break-inside-avoid', className)}>
      <CardHeader title="Faturado e recebido por mês" action={chip && !narrow ? <Badge size="md">{chip}</Badge> : undefined} />
      {narrow ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          {chip ? <Badge size="md">{chip}</Badge> : null}
          <LegendDot size="sm" color={BILLED} label="Faturado" />
          <LegendDot size="sm" color={RECEIVED} label="Recebido" />
          <span className="flex items-center gap-1.5 text-caption font-medium text-muted">
            <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: FEES }} aria-hidden />
            Honorário mensal
          </span>
        </div>
      ) : null}
      <div ref={box.ref} className="mt-3 flex h-[240px] flex-col sm:h-[300px]" role="img" aria-label={moneyFinding(months, active)}>
        <ChartBox>
          <ComposedChart
            data={data}
            margin={{ top: 12, right: narrow ? 8 : DIRECT_LABEL_GUTTER + 36, left: 0, bottom: 0 }}
            barCategoryGap="24%"
            barGap={3}
            accessibilityLayer={false}
            onClick={pickFrom(data, onPick)}
            onMouseMove={(s) => setHover(labelOf(s))}
            onMouseLeave={() => setHover(undefined)}
            className="cursor-pointer"
          >
            <StripeDefs scope={scope} />
            <CartesianGrid {...gridProps} />
            <MonthHighlight at={highlight} />
            <XAxis dataKey="label" {...periodAxisProps(data.length)} height={30} tick={<MonthTick active={highlight} partial={partialPoint?.label} />} />
            <YAxis {...axisProps} domain={axis.domain} ticks={axis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={yAxisWidth(axis.ticks, moneyAxisFormatter)} />
            <Tooltip
              cursor={false}
              {...clickableTooltipProps}
              content={
                <MoneyTooltip
                  names={{ billed: 'Faturado', received: 'Recebido', recurringFees: 'Honorário mensal' }}
                  colors={{ billed: BILLED, received: RECEIVED, recurringFees: FEES }}
                  results={['recurringFees']}
                  labelFormatter={(l) => {
                    const point = byLabel.get(String(l));
                    return `${longMonthLabel(l)}${point?.partial ? ` · até ${dayMonth(point.source.asOf)}` : ''}`;
                  }}
                  footer={(payload) => <MoneyFooter point={payload[0]?.payload as (Point & { source: EvolutionMonth }) | undefined} />}
                />
              }
            />
            <Bar dataKey="billed" fill={BILLED} maxBarSize={24} radius={[2, 2, 0, 0]} isAnimationActive={false} />
            <Bar dataKey="received" fill={RECEIVED} maxBarSize={24} radius={[2, 2, 0, 0]} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.month} fill={d.partial ? stripeFill('income', scope) : RECEIVED} />
              ))}
            </Bar>
            <Line dataKey="recurringFees" type="step" stroke={FEES} strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />
            {!narrow && last ? (
              <DirectLabels
                dx={4}
                labels={[
                  { key: 'billed', label: 'Faturado', value: last.billed },
                  { key: 'fees', label: 'Honorário mensal', value: last.recurringFees, color: FEES },
                  { key: 'received', label: 'Recebido', value: last.received },
                  ...(last.partial ? [{ key: 'until', label: `até ${dayMonth(last.source.asOf)}`, value: last.received, tone: 'muted' as const }] : []),
                ]}
              />
            ) : null}
          </ComposedChart>
        </ChartBox>
      </div>
    </Card>
  );
}

/** Below the money: the active clients of the month and the link to its receipts. */
function MoneyFooter({ point }: { point: (Point & { source: EvolutionMonth }) | undefined }) {
  if (!point) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-4">
        <span className="pl-4 text-muted">Clientes ativos</span>
        <span className="tabular font-semibold text-fg">{point.source.activeClients}</span>
      </div>
      <Link
        to="/relatorios?aba=recebimentos"
        onClick={() => setActiveMonth(point.month)}
        className="border-t border-border pt-1.5 font-semibold text-brand-text hover:underline"
      >
        {`Ver recebimentos de ${monthName(point.month)}`}
      </Link>
    </div>
  );
}
