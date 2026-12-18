import type { ReactNode } from 'react';
import { NegativeMark, TrendMark, type TrendDirection, type TrendTone } from '@/components/charts/chart-utils';
import { cn, displayFigure } from '@/lib/utils';

/**
 * A cell of the figures strip (`MiniStatGroup`) of the redesigned reports (pattern §10): label, figure
 * in ink and one comparison line. `hero` is the highlighted figure of the strip (Resultado), larger.
 */
export function ReportStat({
  label,
  value,
  amount,
  hint,
  hero,
  className,
}: {
  label: string;
  value: ReactNode;
  /** Raw number behind `value`: zero is grey, a negative one gets the red square (the figure stays in ink). */
  amount?: number | null;
  hint?: ReactNode;
  hero?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0 bg-surface px-4 py-3 sm:px-5 sm:py-4', className)}>
      <p className="truncate text-caption font-medium text-muted">{label}</p>
      <p
        className={cn(
          'tabular mt-1 flex items-center gap-2 leading-tight font-semibold tracking-tight sm:mt-1.5',
          hero ? 'text-kpi sm:text-[32px] sm:leading-[38px]' : 'text-lg sm:text-kpi',
          amount === 0 ? 'text-subtle' : 'text-fg',
        )}
      >
        {amount != null && amount < 0 ? <NegativeMark className={hero ? 'size-2.5' : undefined} /> : null}
        <span className="min-w-0 truncate">{displayFigure(value)}</span>
      </p>
      {hint ? <div className="mt-1 text-caption text-muted">{hint}</div> : null}
    </div>
  );
}

/** "▲ 59,4% vs novembro": the change in ink and semibold, the colour only on the triangle. */
export function ChangeLine({
  trend,
  text,
  label,
}: {
  trend: { direction: TrendDirection; tone: TrendTone } | null;
  text: ReactNode;
  label?: ReactNode;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      {trend ? <TrendMark {...trend} /> : null}
      <b className="tabular font-semibold text-fg">{text}</b>
      {label ? <span>{label}</span> : null}
    </span>
  );
}
