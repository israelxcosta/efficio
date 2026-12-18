import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { CHART_COLORS, formatMoney } from './chart-utils';

/**
 * One line of a bridge (base → changes → base):
 * - `base`: a total that starts at zero (the first and the last line; a base in the middle restarts).
 * - `change`: a signed amount floating from the running total (+ grows right, − grows left).
 * - `same`: lines that did not move, grouped in one muted line ("4 categorias sem mudança") with "igual".
 */
export interface BridgeStep {
  key: string;
  label: ReactNode;
  kind: 'base' | 'change' | 'same';
  /** Cents. `base`: the total; `change`: the signed difference; `same`: ignored. */
  amount: number;
  /** Bar colour. Defaults: first base grey, last base navy, + navy, − soft red. */
  color?: string;
  /** Small status chip after the label ("novo"). */
  badge?: ReactNode;
  /** Text in the value column instead of the formatted amount. */
  valueText?: ReactNode;
}

export interface BridgeBar extends BridgeStep {
  /** Running total before and after this line (cents). */
  from: number;
  to: number;
  /** The closing base: bold, a rule above it, a thicker bar. */
  strong: boolean;
}

/** Running totals of each line and the scale's ends (always holding zero). Pure; unit-tested. */
export function bridgeLayout(steps: readonly BridgeStep[]): { bars: BridgeBar[]; min: number; max: number } {
  let running = 0;
  const lastBase = steps.reduce((idx, s, i) => (s.kind === 'base' ? i : idx), -1);
  const bars = steps.map((s, i) => {
    let from = running;
    let to = running;
    if (s.kind === 'base') {
      from = 0;
      to = s.amount;
    } else if (s.kind === 'change') {
      to = running + s.amount;
    }
    running = to;
    return { ...s, from, to, strong: s.kind === 'base' && i === lastBase && i > 0 };
  });
  const values = bars.flatMap((b) => [b.from, b.to]);
  return { bars, min: Math.min(0, ...values), max: Math.max(0, ...values) };
}

function defaultColor(bar: BridgeBar): string {
  if (bar.kind === 'base') return bar.strong ? CHART_COLORS.income : CHART_COLORS.neutral;
  return bar.amount < 0 ? CHART_COLORS.negative : CHART_COLORS.income;
}

function defaultValue(bar: BridgeBar): ReactNode {
  if (bar.kind === 'same') return 'igual';
  if (bar.kind === 'base') return formatMoney(bar.amount);
  return formatMoney(bar.amount, { plus: true });
}

interface BridgeProps {
  steps: readonly BridgeStep[];
  /** Accessible name of the list ("Ponte do honorário mensal"). */
  ariaLabel: string;
  /** Width of the label column from `sm` (CSS length). Default "12rem". On phones the bar goes under the label. */
  labelWidth?: string;
  className?: string;
}

/**
 * Bridge as floating horizontal bars on one scale (pattern: Comparação "De novembro para dezembro",
 * Evolução "Honorário mensal no período"): label · bar · value per line; each change starts where the
 * running total stands, with a thin connector at its start. Text stays in ink; the colour is on the bars.
 */
export function Bridge({ steps, ariaLabel, labelWidth = '12rem', className }: BridgeProps) {
  const { bars, min, max } = bridgeLayout(steps);
  const span = max - min || 1;
  const pos = (v: number) => ((v - min) / span) * 100;
  return (
    <ul aria-label={ariaLabel} className={cn('flex flex-col', className)} style={{ '--bridge-label': labelWidth } as CSSProperties}>
      {bars.map((b) => {
        const base = b.kind === 'base';
        const muted = b.kind === 'same';
        const lo = Math.min(b.from, b.to);
        const width = Math.abs(b.to - b.from);
        return (
          <li
            key={b.key}
            className={cn(
              'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-1.5 sm:grid-cols-[var(--bridge-label)_minmax(0,1fr)_auto]',
              b.strong && 'mt-1 border-t border-border-strong pt-2.5',
            )}
          >
            <span className={cn('flex min-w-0 items-center gap-1.5 text-body-sm', base ? 'font-semibold text-fg' : muted ? 'text-muted' : 'font-medium text-fg')}>
              <span className="truncate">{b.label}</span>
              {b.badge ? <span className="shrink-0 rounded-full border border-border bg-surface-muted px-2 text-micro leading-5 font-semibold text-fg">{b.badge}</span> : null}
            </span>
            <span aria-hidden className="relative col-span-2 row-start-2 h-3.5 sm:col-span-1 sm:row-start-auto">
              {muted ? (
                <span className="absolute inset-y-0 w-px bg-border-strong" style={{ left: `${pos(b.from)}%` }} />
              ) : (
                <>
                  <span
                    className="absolute rounded-[2px]"
                    style={{
                      left: `${pos(lo)}%`,
                      width: width === 0 ? 0 : `max(${(width / span) * 100}%, 2.5px)`,
                      top: base ? 0 : 2,
                      height: base ? 14 : 10,
                      backgroundColor: b.color ?? defaultColor(b),
                    }}
                  />
                  {!base ? <span className="absolute -inset-y-1.5 w-px bg-border-strong" style={{ left: `${pos(b.from)}%` }} /> : null}
                </>
              )}
            </span>
            <span className={cn('tabular text-right text-body-sm whitespace-nowrap', muted ? 'font-medium text-muted' : 'font-semibold text-fg')}>
              {b.valueText ?? defaultValue(b)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
