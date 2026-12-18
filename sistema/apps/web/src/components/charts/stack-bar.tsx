import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { stackSegments } from './chart-scale';
import { formatMoney } from './chart-utils';

export interface StackSegment {
  value: number;
  /** Fill class (`bg-data`, `bg-chart-red-strong`, `bg-data/45`, `bg-border-strong`…). */
  className?: string;
  /** Fill colour (CSS, e.g. `SERIES_PALETTE[0]`, `CHART_COLORS.expense`) instead of `className`. */
  color?: string;
  /** Hatched fill (open/forecast) in this CSS colour instead of `className`. */
  hatch?: string;
  label?: string;
  /** Row only: text between the name and the value ("3 recebimentos", a link "Classificar"). */
  detail?: ReactNode;
  /** Row only: stable key (default: the label). */
  key?: string;
}

interface StackBarProps {
  segments: StackSegment[];
  /** Reference mark (0–1) with a short label under the bar ("dia 5", "mês anterior"; '' = no label). */
  marker?: { at: number; label: string };
  /** `sm` 6px and `md` 10px pills; `lg` 12px with 2px corners (parts of the whole, pattern §5). */
  size?: 'sm' | 'md' | 'lg';
  /**
   * Parts of the whole: one line per segment under the bar (square, name, detail, value and %, the %
   * adding up to 100). Segments with value 0 are listed too unless `hideZeroRows`.
   */
  rows?: boolean;
  hideZeroRows?: boolean;
  /** Value of a row. Default "R$ 1.234,56". */
  format?: (value: number) => ReactNode;
  className?: string;
}

/**
 * Proportional stacked bar (6px `sm`, 10px `md`): exact widths from `stackSegments`, 2px between
 * segments, full radius. Decorative (`aria-hidden`): the text beside it carries the numbers.
 */
export function StackBar({ segments, marker, size = 'md', rows, hideZeroRows, format = formatMoney, className }: StackBarProps) {
  const parts = stackSegments(segments.map((s) => s.value));
  const bar = <Bar segments={segments} parts={parts} marker={marker} size={size} />;
  if (!rows) return <div className={className}>{bar}</div>;
  return (
    <div className={className}>
      {bar}
      <ul className="mt-3">
        {segments.map((s, i) => {
          if (hideZeroRows && !(s.value > 0)) return null;
          return (
            <li key={s.key ?? s.label ?? i} className="flex items-center gap-2.5 border-t border-border py-2 text-body-sm">
              <SegmentSwatch segment={s} />
              <span className="min-w-0 flex-1 truncate font-medium text-fg">{s.label}</span>
              {s.detail ? <span className="shrink-0 text-caption text-muted">{s.detail}</span> : null}
              <span className={cn('tabular shrink-0 font-semibold', s.value === 0 ? 'text-subtle' : 'text-fg')}>{format(s.value)}</span>
              <span className="tabular w-10 shrink-0 text-right text-muted">{`${parts[i]!.pct}%`}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const hatchBackground = (color: string) =>
  `repeating-linear-gradient(135deg, ${color} 0 2px, color-mix(in oklab, ${color} 30%, transparent) 2px 5px)`; // taste-skill-ignore

function SegmentSwatch({ segment: s }: { segment: StackSegment }) {
  return (
    <span
      aria-hidden
      className={cn('size-2.5 shrink-0 rounded-[2px]', !s.hatch && !s.color && s.className)}
      style={s.hatch ? { background: hatchBackground(s.hatch), boxShadow: `inset 0 0 0 1px ${s.hatch}` } : s.color ? { backgroundColor: s.color } : undefined}
    />
  );
}

function Bar({
  segments,
  parts,
  marker,
  size,
}: {
  segments: StackSegment[];
  parts: { width: number }[];
  marker?: { at: number; label: string };
  size: 'sm' | 'md' | 'lg';
}) {
  const height = size === 'sm' ? 'h-1.5' : size === 'lg' ? 'h-3' : 'h-2.5';
  const flat = size === 'lg';
  const at = marker ? Math.max(0, Math.min(1, Number.isFinite(marker.at) ? marker.at : 0)) : 0;
  return (
    <div aria-hidden className={cn('relative w-full', marker?.label && 'pb-4')}>
      <div className={cn('flex w-full gap-0.5 overflow-hidden', flat ? 'rounded-[2px]' : 'rounded-full bg-bg-subtle', height)}>
        {segments.map((s, i) => {
          const w = parts[i]!.width;
          if (w <= 0) return null;
          return (
            <span
              key={i}
              title={s.label}
              className={cn('h-full min-w-1', flat ? 'rounded-[2px]' : 'rounded-full', !s.hatch && !s.color && s.className)}
              style={{
                flexGrow: w * 100,
                flexBasis: 0,
                ...(s.hatch ? { background: hatchBackground(s.hatch) } : s.color ? { backgroundColor: s.color } : {}),
              }}
            />
          );
        })}
      </div>
      {marker && (
        <>
          <span
            className={cn('absolute top-[-3px] w-0.5 -translate-x-1/2 rounded-full bg-fg', size === 'sm' ? 'h-3' : 'h-4')}
            style={{ left: `${at * 100}%` }}
          />
          {marker.label ? (
          <span
            className={cn(
              'absolute bottom-0 whitespace-nowrap text-micro text-muted',
              at < 0.12 ? 'translate-x-0' : at > 0.88 ? '-translate-x-full' : '-translate-x-1/2',
            )}
            style={{ left: `${at * 100}%` }}
          >
            {marker.label}
          </span>
          ) : null}
        </>
      )}
    </div>
  );
}
