import { useId, type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ResponsiveContainer } from 'recharts';
import { formatBRL } from '@effinance/shared';
import { cn } from '@/lib/utils';
import { longMonthLabel, MINUS, monthNameOf } from './chart-axis';

export const CHART_COLORS = {
  income: 'var(--app-chart-income)',
  incomeStrong: 'var(--app-chart-income-strong)',
  expense: 'var(--app-chart-expense)',
  expenseStrong: 'var(--app-chart-expense-strong)',
  /** Linha de despesa e resultado negativo do mês (vermelho pastel). */
  negative: 'var(--app-chart-negative)',
  /** Pastel red for marks only: expense bars (soft) · 31–60 days late, paid late (red) · open overdue, over 60 days (strong). */
  redSoft: 'var(--app-chart-red-soft)',
  red: 'var(--app-chart-red)',
  redStrong: 'var(--app-chart-red-strong)',
  neutral: 'var(--app-chart-neutral)',
  neutralStrong: 'var(--app-chart-neutral-strong)',
  grid: 'var(--app-chart-grid)',
  axis: 'var(--app-subtle)',
  brand: 'var(--app-primary)',
  /** On time / done (light blue R6); the success text stays green. */
  success: 'var(--app-chart-success)',
  /** Most urgent mark (open overdue): the strong pastel red, not the text red. */
  danger: 'var(--app-chart-red-strong)',
  /** The zero line of a value axis: one step stronger than the grid. */
  zero: 'var(--app-chart-zero)',
  /** Ink of the result marker and of the direct labels. */
  ink: 'var(--app-fg)',
  /** Background band of the highlighted month (`MonthHighlight`). */
  highlight: 'var(--app-chart-highlight)',
  /** Trend triangles (`TrendMark`): good / bad / flat. */
  markUp: 'var(--app-chart-mark-up)',
  markDown: 'var(--app-chart-mark-down)',
  markFlat: 'var(--app-chart-neutral-strong)',
} as const;

/**
 * Categorical series by rank: the navy ramp R1…R5 (largest first) then cool greys, so a chart reads
 * as one subject in one hue instead of a rainbow. Tokens, so the dark theme swaps them itself (no
 * `useTone`). Category colours stay for icons in their own editor.
 */
export const SERIES_PALETTE = Array.from({ length: 10 }, (_, i) => `var(--app-chart-series-${i + 1})`);

/** The grouped "Outras" series/slice. */
export const OTHERS_COLOR = 'var(--app-chart-others)';

/** Chart text sizes (px): small and fixed, whatever the size of the chart (11px floor). */
export const CHART_TEXT = { axis: 11, category: 11, value: 12 } as const;

/** Value axis (Y): 11px ticks. Pair with `niceDomain` (3–5 ticks) and `moneyAxisFormatter` ("R$ 10 mil"). */
export const axisProps = {
  tickLine: false,
  axisLine: false,
  tick: { fill: CHART_COLORS.axis, fontSize: CHART_TEXT.axis },
} as const;

/** Category axis (X): 11px labels, first and last always shown, the rest as space allows. */
export const categoryAxisProps = {
  tickLine: false,
  axisLine: false,
  tick: { fill: CHART_COLORS.axis, fontSize: CHART_TEXT.category },
  interval: 'preserveStartEnd',
  minTickGap: 8,
} as const;

/** Month axis (X) that always fits (up to 7 periods): every label, none skipped. */
export const monthAxisProps = {
  tickLine: false,
  axisLine: false,
  tick: { fill: CHART_COLORS.axis, fontSize: CHART_TEXT.category },
  interval: 0,
} as const;

/**
 * X-axis props for `count` periods: up to 7 every label is forced; past that every label that fits is
 * shown (all 12 months on a desktop card) and, only when the chart is too narrow (phones), Recharts
 * drops labels between the first and the last instead of overlapping them.
 */
export function periodAxisProps(count: number) {
  return count <= 7 ? monthAxisProps : ({ ...categoryAxisProps, minTickGap: 2 } as const);
}

/** `<CartesianGrid {...gridProps} />`: thin solid horizontal lines only (3–5 of them, from the Y ticks). */
export const gridProps = { vertical: false, stroke: CHART_COLORS.grid } as const;

/** `<ReferenceLine {...zeroLineProps} />`: the zero line, a step stronger than the grid, above the bars' base. */
export const zeroLineProps = { y: 0, stroke: CHART_COLORS.zero, strokeWidth: 1, ifOverflow: 'extendDomain' } as const;

/**
 * Takes all the height left in a flex column (the card body) and gives Recharts a definite size,
 * so charts grow with the card. The absolute inner box avoids the flex ↔ ResponsiveContainer
 * resize loop.
 */
export function ChartBox({ children, minHeight = 96, className }: { children: ReactElement; minHeight?: number; className?: string }) {
  return (
    <div className={cn('relative min-h-0 flex-1', className)} style={{ minHeight }}>
      <div className="absolute inset-0">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 1 }}>
          {children}
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export { moneyAxisFormatter } from './chart-axis';

/**
 * Diagonal stripe patterns (Graniq-style hatched bars). Render inside a chart's <defs>.
 * Use as `fill="url(#stripe-income)"`; ids and colors are listed in STRIPES.
 */
const STRIPES = {
  'stripe-income': CHART_COLORS.income,
  'stripe-expense': CHART_COLORS.expense,
  'stripe-neutral': CHART_COLORS.neutral,
  'stripe-brand': CHART_COLORS.incomeStrong,
  'stripe-success': CHART_COLORS.success,
  'stripe-danger': CHART_COLORS.danger,
} as const;

/** `scope` prefixes the ids (from `useStripeScope`) so several charts on one page never share them. */
export function StripeDefs({ scope = '' }: { scope?: string } = {}) {
  return (
    <defs>
      {Object.entries(STRIPES).map(([id, color]) => (
        <Stripe key={id} id={`${scope}${id}`} color={color} />
      ))}
    </defs>
  );
}

/** Unique, CSS-safe prefix for the stripe ids of one chart. */
export function useStripeScope(): string {
  return `s${useId().replace(/[^a-zA-Z0-9_-]/g, '')}-`;
}

/** `fill` for a striped series: `stripeFill('income', scope)` → `url(#<scope>stripe-income)`. */
export function stripeFill(name: 'income' | 'expense' | 'neutral' | 'brand' | 'success' | 'danger', scope = ''): string {
  return `url(#${scope}stripe-${name})`;
}

/** Solid color behind a series fill, resolving `url(#…stripe-…)` patterns (for tooltips). */
function seriesColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const pattern = /^url\(#[\w-]*?(stripe-[a-z]+)\)$/.exec(value);
  if (!pattern) return value;
  return STRIPES[pattern[1] as keyof typeof STRIPES];
}

function Stripe({ id, color }: { id: string; color: string }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width="8" height="8" patternTransform="rotate(45)">
      <rect width="8" height="8" fill={color} opacity="0.55" />
      <rect width="4" height="8" fill={color} />
    </pattern>
  );
}

interface TooltipRow {
  name?: string | number;
  value?: number | string | (number | string)[];
  color?: string;
  fill?: string;
  stroke?: string;
  dataKey?: string | number | ((obj: unknown) => unknown);
  payload?: Record<string, unknown>;
}

/** Money with a real minus ("−R$ 1.234,56"); `plus` writes "+R$" on positives (results, differences). */
export function formatMoney(cents: number, { plus = false }: { plus?: boolean } = {}): string {
  const text = formatBRL(Math.abs(cents));
  if (cents < 0) return `${MINUS}${text}`;
  return plus && cents > 0 ? `+${text}` : text;
}

/** Where the balloon's "Ver lançamentos de …" goes for the hovered label (null = no link). */
export type TooltipLink = (label: string | number | undefined, payload: readonly TooltipRow[]) => { to: string; label?: string } | null;

export interface MoneyTooltipProps {
  active?: boolean;
  label?: string | number;
  payload?: readonly TooltipRow[] | TooltipRow[];
  /** Map a series name (`dataKey`/`name`) to a friendly label. */
  names?: Record<string, string>;
  /** Swatch colour per series key, when the series fill is not a plain colour (overrides the payload). */
  colors?: Record<string, string>;
  /**
   * Series shown after a thin rule, below the others ("Resultado", "Saldo no fim do mês"), with a short
   * line as swatch. Listed order = shown order.
   */
  results?: readonly string[];
  /** Series written with "+R$" on positives (the result, a difference). */
  signed?: readonly string[];
  /** Rows that are not series of the chart (e.g. "a pagar"), taken from the hovered data point. */
  extraRows?: (point: Record<string, unknown> | undefined) => { key: string; label: string; value: number; color?: string; striped?: boolean; result?: boolean }[];
  footer?: (payload: readonly TooltipRow[]) => ReactNode;
  hideZero?: boolean;
  /** Adds a "Total" row when two or more series are shown. */
  total?: boolean;
  /** Title from the label. Default: "Ago/26" → "Agosto de 2026" (other labels as they are). */
  labelFormatter?: (label: string | number | undefined) => ReactNode;
  /** The last line: "Ver lançamentos de agosto" (see `TooltipLink`). */
  link?: TooltipLink;
}

/**
 * The one balloon of the reports (pattern §8): title with the month in full, one row per series with
 * its square and the value right-aligned, a rule before the result rows and, last, the link to the
 * entries. Pass as `content={<MoneyTooltip names={…} results={['resultado']} />}`. For the link to be
 * clickable give the `<Tooltip>` `{...clickableTooltipProps}`.
 */
export function MoneyTooltip({
  active,
  label,
  payload,
  names,
  colors,
  results,
  signed,
  extraRows,
  footer,
  hideZero,
  total,
  labelFormatter = longMonthLabel,
  link,
}: MoneyTooltipProps) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  const resultKeys = new Set(results ?? []);
  const signedKeys = new Set(signed ?? []);
  type Row = { key: string; label: string; value: number; color?: string; striped?: boolean; result: boolean };
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const p of payload) {
    if (p.value === null || p.value === undefined || Array.isArray(p.value)) continue;
    const key = String(p.dataKey ?? p.name ?? rows.length);
    if (seen.has(key)) continue;
    seen.add(key);
    const value = Number(p.value);
    if (!Number.isFinite(value) || (hideZero && value === 0)) continue;
    // Recharts sets `color` to a Bar's fill and to a Line's stroke (a Line's `fill` is the dot's white).
    const raw = [p.color, p.fill, p.stroke].find((c) => typeof c === 'string' && c !== 'none' && c !== 'transparent');
    rows.push({
      key,
      label: names?.[key] ?? names?.[String(p.name)] ?? String(p.name ?? key),
      value,
      color: colors?.[key] ?? seriesColor(raw),
      striped: typeof raw === 'string' && raw.includes('stripe-'),
      result: resultKeys.has(key),
    });
  }
  for (const extra of extraRows?.(point) ?? []) {
    if (hideZero && extra.value === 0) continue;
    rows.push({ ...extra, result: Boolean(extra.result) });
  }
  const order = (r: Row) => (r.result ? (results?.indexOf(r.key) ?? 0) + 1000 : 0);
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => order(a.r) - order(b.r) || a.i - b.i).map((x) => x.r);
  const plain = sorted.filter((r) => !r.result);
  const resultRows = sorted.filter((r) => r.result);
  const projected = Boolean(point?.projected);
  const sum = plain.reduce((acc, r) => acc + r.value, 0);
  const target = link?.(label, payload) ?? null;
  const line = (r: Row) => (
    <div key={r.key} className="flex items-center justify-between gap-4">
      <span className="flex min-w-0 items-center gap-1.5 text-muted">
        {r.result ? (
          <span className="h-[3px] w-2.5 shrink-0 rounded-full" style={{ backgroundColor: r.color ?? (r.value < 0 ? CHART_COLORS.redStrong : CHART_COLORS.ink) }} />
        ) : (
          <Swatch color={r.color ?? CHART_COLORS.income} striped={r.striped} />
        )}
        <span className="truncate">{r.label}</span>
      </span>
      <span className="tabular font-semibold whitespace-nowrap text-fg">{formatMoney(r.value, { plus: signedKeys.has(r.key) })}</span>
    </div>
  );
  return (
    <div className="min-w-[210px] rounded-xl border border-border bg-surface px-3 py-2.5 text-caption shadow-lg">
      <p className="mb-1.5 flex items-center gap-2 text-caption font-semibold text-muted">
        {labelFormatter(label)}
        {projected ? <span className="rounded-full bg-bg-subtle px-1.5 py-0.5 text-micro text-muted">Projeção</span> : null}
      </p>
      <div className="flex flex-col gap-1">{plain.map(line)}</div>
      {total && plain.length > 1 ? (
        <div className="mt-1.5 flex items-center justify-between gap-4 border-t border-border pt-1.5">
          <span className="text-muted">Total</span>
          <span className="tabular font-semibold whitespace-nowrap text-fg">{formatMoney(sum)}</span>
        </div>
      ) : null}
      {resultRows.length ? <div className="mt-1.5 flex flex-col gap-1 border-t border-border pt-1.5">{resultRows.map(line)}</div> : null}
      {footer ? <div className="mt-1.5 border-t border-border pt-1.5">{footer(payload)}</div> : null}
      {target ? (
        <div className="mt-1.5 border-t border-border pt-1.5">
          <Link to={target.to} className="font-semibold text-brand-text hover:underline">
            {target.label ?? `Ver lançamentos de ${monthNameOf(label)}`}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Spread on a `<Tooltip>` whose balloon has a link: the balloon opens on click and stays, and takes
 * the pointer. Without it the balloon follows the mouse and cannot be clicked.
 */
export const clickableTooltipProps = { trigger: 'click', wrapperStyle: { pointerEvents: 'auto' } } as const;

/** Colour square of a series (8px, 2px corners); `striped` = open / not happened yet. */
export function Swatch({ color, striped, size = 8, className }: { color: string; striped?: boolean; size?: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block shrink-0 rounded-[2px]', className)}
      style={{
        width: size,
        height: size,
        background: striped ? `repeating-linear-gradient(45deg, ${color} 0 2px, color-mix(in oklab, ${color} 35%, transparent) 2px 4.5px)` : color, // taste-skill-ignore
        boxShadow: striped ? `inset 0 0 0 1px ${color}` : undefined,
      }}
    />
  );
}

/**
 * The red square beside a negative figure (pattern §2): the text stays in ink, the square says
 * "negative / late". `show={false}` keeps the room (aligned columns) without the square.
 */
export function NegativeMark({ show = true, label = 'negativo', className }: { show?: boolean; label?: string; className?: string }) {
  return (
    <span
      role={show ? 'img' : undefined}
      aria-label={show ? label : undefined}
      aria-hidden={show ? undefined : true}
      className={cn('inline-block size-2 shrink-0 rounded-[2px]', className)}
      style={{ backgroundColor: show ? CHART_COLORS.redStrong : 'transparent' }}
    />
  );
}

export type TrendDirection = 'up' | 'down' | 'flat';
export type TrendTone = 'good' | 'bad' | 'neutral';

/**
 * Triangle ▲▼ (or "=" when flat) before a comparison: the only coloured part of the line
 * (green good, red bad, grey neutral). The words and the number beside it stay in ink.
 */
export function TrendMark({ direction, tone = 'neutral', label, className }: { direction: TrendDirection; tone?: TrendTone; label?: string; className?: string }) {
  const color = tone === 'good' ? CHART_COLORS.markUp : tone === 'bad' ? CHART_COLORS.markDown : CHART_COLORS.markFlat;
  const text = label ?? (direction === 'up' ? 'subiu' : direction === 'down' ? 'caiu' : 'igual');
  return (
    <svg viewBox="0 0 10 10" width={9} height={9} role="img" aria-label={text} className={cn('inline-block shrink-0', className)}>
      {direction === 'flat' ? (
        <path d="M1 3.5h8M1 6.5h8" stroke={color} strokeWidth={1.6} />
      ) : (
        <path d={direction === 'up' ? 'M5 1 9.5 9h-9z' : 'M5 9 9.5 1h-9z'} fill={color} />
      )}
    </svg>
  );
}

/**
 * Direction and tone of a change: `delta` > 0 is up; `higherIsBetter=false` for expenses and late
 * rates (a rise is bad). |delta| ≤ `epsilon` is flat and neutral.
 */
export function trendOf(delta: number | null | undefined, { higherIsBetter = true, epsilon = 0 }: { higherIsBetter?: boolean; epsilon?: number } = {}): {
  direction: TrendDirection;
  tone: TrendTone;
} {
  if (delta === null || delta === undefined || !Number.isFinite(delta) || Math.abs(delta) <= epsilon) return { direction: 'flat', tone: 'neutral' };
  const up = delta > 0;
  return { direction: up ? 'up' : 'down', tone: up === higherIsBetter ? 'good' : 'bad' };
}

/** `TrendMark` props from the dashboards' `ChangeParts` ({ text, tone, up }). */
export function trendFromChange(change: { tone: 'success' | 'danger' | 'muted'; up: boolean }): { direction: TrendDirection; tone: TrendTone } {
  if (change.tone === 'muted') return { direction: 'flat', tone: 'neutral' };
  return { direction: change.up ? 'up' : 'down', tone: change.tone === 'success' ? 'good' : 'bad' };
}

/** Legend entry (square + name): only where the name cannot be written beside the series (`DirectLabels`). */
export function LegendDot({ color, label, striped, size = 'md' }: { color: string; label: string; striped?: boolean; size?: 'sm' | 'md' }) {
  return (
    <span className={cn('flex items-center gap-1.5 font-medium text-muted', size === 'sm' ? 'text-caption' : 'text-mini')}>
      <Swatch color={color} striped={striped} size={size === 'sm' ? 8 : 10} />
      {label}
    </span>
  );
}
