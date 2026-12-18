import { cn } from '@/lib/utils';
import { CHART_COLORS } from './chart-utils';

interface DeltaBarProps {
  /**
   * One signed value (a difference): positive grows right, negative grows left. Use `left`/`right`
   * instead for two amounts side by side (despesas ← | → receitas).
   */
  value?: number;
  /** Amount drawn to the left of the centre line (≥ 0), e.g. despesas. */
  left?: number;
  /** Amount drawn to the right of the centre line (≥ 0), e.g. receitas. */
  right?: number;
  /** Shared scale: the largest |value| of the column, so every row reads on the same scale. */
  max: number;
  /** Colour of the left part (default soft red: saídas, piora). */
  leftColor?: string;
  /** Colour of the right part (default navy: entradas). */
  rightColor?: string;
  /** Bar thickness in px. Default 8. */
  height?: number;
  className?: string;
}

/** Share of `max` as a CSS width of one half (0–50%), with a 1.5% floor so a tiny non-zero value shows. */
export function deltaWidth(amount: number, max: number): number {
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(max) || max <= 0) return 0;
  return Math.max(1.5, Math.min(50, (amount / max) * 50));
}

/**
 * Two-sided bar for table columns (pattern: Contatos, Comparação): a thin centre line, one side to the
 * left and one to the right, every row on the same `max`. Decorative (`aria-hidden`): the figures beside
 * it carry the numbers. Give it a fixed width from the column (`className="w-32"`).
 */
export function DeltaBar({ value, left, right, max, leftColor = CHART_COLORS.expense, rightColor = CHART_COLORS.income, height = 8, className }: DeltaBarProps) {
  const l = value !== undefined ? Math.max(0, -value) : Math.max(0, left ?? 0);
  const r = value !== undefined ? Math.max(0, value) : Math.max(0, right ?? 0);
  const lw = deltaWidth(l, max);
  const rw = deltaWidth(r, max);
  return (
    <span aria-hidden className={cn('relative block w-full min-w-16', className)} style={{ height: height + 6 }}>
      <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border-strong" />
      {lw > 0 ? (
        <span className="absolute rounded-l-[2px]" style={{ right: '50%', marginRight: 1, top: 3, height, width: `calc(${lw}% - 1px)`, backgroundColor: leftColor }} />
      ) : null}
      {rw > 0 ? (
        <span className="absolute rounded-r-[2px]" style={{ left: '50%', marginLeft: 1, top: 3, height, width: `calc(${rw}% - 1px)`, backgroundColor: rightColor }} />
      ) : null}
    </span>
  );
}
