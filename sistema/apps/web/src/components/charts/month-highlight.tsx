import { DefaultZIndexes, usePlotArea, useXAxisScale, ZIndexLayer } from 'recharts';
import { CHART_COLORS, CHART_TEXT } from './chart-utils';

interface MonthHighlightProps {
  /** Category to highlight ("Dez/26"): the selected month or the one under the mouse. Nothing when undefined. */
  at: string | undefined;
  /** Px the band reaches above the plot (room for a value written over the bar). Default 6. */
  overshoot?: number;
  /** Px trimmed from each side of the band (keeps a gap between neighbouring bands). Default 2. */
  inset?: number;
  xAxisId?: string | number;
}

/**
 * The very light grey band behind a month's bars (pattern §7). Goes inside a Recharts chart, drawn
 * above the grid and below the bars. Pair with `MonthTick` (bold label) on the X axis. For the month
 * under the mouse, feed `at` from the chart's `onMouseMove` (`state.activeLabel`).
 */
export function MonthHighlight({ at, overshoot = 6, inset = 2, xAxisId }: MonthHighlightProps) {
  const xScale = useXAxisScale(xAxisId);
  const plot = usePlotArea();
  if (at === undefined || !xScale || !plot) return null;
  const start = xScale(at, { position: 'start' });
  const end = xScale(at, { position: 'end' });
  if (start === undefined || end === undefined || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  const width = Math.max(0, end - start - inset * 2);
  if (width <= 0) return null;
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.barBackground}>
      <rect
        className="recharts-month-highlight"
        x={start + inset}
        y={plot.y - overshoot}
        width={width}
        height={plot.height + overshoot}
        rx={8}
        fill={CHART_COLORS.highlight}
        pointerEvents="none"
      />
    </ZIndexLayer>
  );
}

export interface MonthTickProps {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string | number };
  /** The highlighted month: bold, in ink. */
  active?: string;
  /** Second line under some months: { 'Dez/26': 'em curso' } or 'parcial'. */
  notes?: Readonly<Record<string, string>>;
  /** Shortcut for `notes={{ [partial]: 'parcial' }}`. */
  partial?: string;
}

/**
 * Month on a chart's X axis ("Out/26"): the `active` one is bold, and a month in `notes` gets a second
 * line ("em curso", "parcial"), kept out of the tick value so Recharts measures only "Nov/26". Use as
 * `tick={<MonthTick active={…} notes={…} />}` with `height={30}` on the XAxis when there are notes.
 */
export function MonthTick({ x, y, payload, active, notes, partial }: MonthTickProps) {
  const value = String(payload?.value ?? '');
  const note = notes?.[value] ?? (partial !== undefined && partial === value ? 'parcial' : null);
  const bold = active !== undefined && active === value;
  return (
    <g transform={`translate(${Number(x ?? 0)},${Number(y ?? 0)})`}>
      {/* The class lets Recharts read the real font size when it decides which labels fit. */}
      <text className="recharts-cartesian-axis-tick-value" dy={10} textAnchor="middle" fontSize={CHART_TEXT.category} fontWeight={bold ? 600 : 400} fill={bold ? CHART_COLORS.ink : CHART_COLORS.axis}>
        {value}
      </text>
      {note ? (
        <text dy={22} textAnchor="middle" fontSize={CHART_TEXT.category} fill={CHART_COLORS.axis}>
          {note}
        </text>
      ) : null}
    </g>
  );
}
