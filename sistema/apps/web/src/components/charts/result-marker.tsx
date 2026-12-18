import { DefaultZIndexes, useXAxisScale, useYAxisScale, ZIndexLayer } from 'recharts';
import { CHART_COLORS } from './chart-utils';

interface ResultMarkerProps<T> {
  /** The chart's rows (the same `data` as the chart). */
  data: readonly T[];
  /** Category of a row, as on the X axis (`(d) => d.label`). */
  category: (row: T) => string;
  /** Result of the month in cents (`(d) => d.entradas + d.saidas`); null/undefined = no marker. */
  value: (row: T) => number | null | undefined;
  /** Marker width in px. Default: the bar width + 12 (`barSize`), at most 85% of the band. */
  width?: number;
  /** Bar width the marker overhangs by 6px each side. Default 24 (pattern §5). */
  barSize?: number;
  xAxisId?: string | number;
  yAxisId?: string | number;
}

/**
 * The month's result as a short thick dash across its bars (pattern, Fluxo de caixa): ink when ≥ 0,
 * strong pastel red when negative. Goes inside a Recharts chart, above the bars. It is not a series:
 * show the value in the balloon with `MoneyTooltip`'s `extraRows` (`result: true`).
 */
export function ResultMarker<T>({ data, category, value, width, barSize = 24, xAxisId, yAxisId }: ResultMarkerProps<T>) {
  const xScale = useXAxisScale(xAxisId);
  const yScale = useYAxisScale(yAxisId);
  if (!xScale || !yScale) return null;
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.line}>
      <g className="recharts-result-marker" pointerEvents="none">
        {data.map((row, i) => {
          const v = value(row);
          if (v === null || v === undefined || !Number.isFinite(v)) return null;
          const c = category(row);
          const start = xScale(c, { position: 'start' });
          const end = xScale(c, { position: 'end' });
          const y = yScale(v);
          if (start === undefined || end === undefined || y === undefined) return null;
          const band = end - start;
          const w = Math.max(4, Math.min(width ?? barSize + 12, band * 0.85));
          const cx = start + band / 2;
          return (
            <rect
              key={`${c}-${i}`}
              x={cx - w / 2}
              y={y - 1.5}
              width={w}
              height={3}
              rx={1.5}
              fill={v < 0 ? CHART_COLORS.redStrong : CHART_COLORS.ink}
            />
          );
        })}
      </g>
    </ZIndexLayer>
  );
}
