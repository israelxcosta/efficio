import { DefaultZIndexes, usePlotArea, useXAxisDomain, useXAxisScale, useYAxisScale, ZIndexLayer } from 'recharts';
import { CHART_COLORS, CHART_TEXT } from './chart-utils';
import { spreadLabels } from './chart-scale';

/** Right margin to give a chart (`margin={{ right: DIRECT_LABEL_GUTTER }}`) so the names fit beside the last bar. */
export const DIRECT_LABEL_GUTTER = 84;

export interface DirectLabel {
  /** Series key (React key). */
  key: string;
  /** Name written beside the bar: "Receitas", "Saídas", "a pagar". */
  label: string;
  /**
   * Where the name sits, in data units of the Y axis (cents): the top of a simple bar, the middle of a
   * stacked part (`start + value / 2`), the value of a line's last point.
   */
  value: number;
  /** `muted` for secondary names ("a pagar", "parcial"); default ink and semibold. */
  tone?: 'ink' | 'muted';
  /** Short leader tick in this colour between the bar and the name (the series colour). */
  color?: string;
}

interface DirectLabelsProps {
  labels: readonly DirectLabel[];
  /** Category the names go beside. Default: the last one of the X axis. */
  at?: string;
  /** Extra px after the band's end (grouped bars narrower than the band need less). Default 8. */
  dx?: number;
  /** Minimum px between two names (they are pushed apart, never stacked). Default 14. */
  gap?: number;
  xAxisId?: string | number;
  yAxisId?: string | number;
}

/**
 * Series names written beside the last bar (pattern §6), instead of a loose legend. Goes inside a
 * Recharts chart (it reads the axes); names that would overlap are pushed apart (`spreadLabels`) and
 * stay inside the plot. Give the chart `margin.right = DIRECT_LABEL_GUTTER`.
 */
export function DirectLabels({ labels, at, dx = 8, gap = 14, xAxisId, yAxisId }: DirectLabelsProps) {
  const xScale = useXAxisScale(xAxisId);
  const yScale = useYAxisScale(yAxisId);
  const domain = useXAxisDomain(xAxisId);
  const plot = usePlotArea();
  if (!xScale || !yScale || !plot || labels.length === 0) return null;
  const category = at ?? (domain && domain.length ? domain[domain.length - 1] : undefined);
  if (category === undefined) return null;
  const end = xScale(category, { position: 'end' });
  if (end === undefined || !Number.isFinite(end)) return null;
  const x = end + dx;
  const wanted = labels.map((l) => yScale(l.value) ?? plot.y + plot.height);
  const ys = spreadLabels(wanted, gap, plot.y + 6, plot.y + plot.height - 2);
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <g className="recharts-direct-labels">
        {labels.map((l, i) => {
          const y = ys[i]!;
          const leader = l.color ? <line x1={end + 2} x2={x - 2} y1={wanted[i]} y2={y} stroke={l.color} strokeWidth={1.5} /> : null;
          return (
            <g key={l.key}>
              {leader}
              <text
                x={x + (l.color ? 2 : 0)}
                y={y}
                dy="0.35em"
                fontSize={CHART_TEXT.value}
                fontWeight={l.tone === 'muted' ? 500 : 600}
                fill={l.tone === 'muted' ? 'var(--app-muted)' : CHART_COLORS.ink}
              >
                {l.label}
              </text>
            </g>
          );
        })}
      </g>
    </ZIndexLayer>
  );
}
