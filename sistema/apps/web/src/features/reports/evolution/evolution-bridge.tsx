import { useState } from 'react';
import { formatBRL, type EvolutionMonth, type MonthKey } from '@effinance/shared';
import { Card, CardHeader } from '@/components/ui/card';
import { Bridge, type BridgeStep } from '@/components/charts/bridge';
import { CHART_COLORS, formatMoney, Swatch } from '@/components/charts/chart-utils';
import { cn } from '@/lib/utils';
import { periodBridge, type BridgeRow, type PeriodMove } from './evolution-logic';

const LIST_LIMIT = 5;

/** Bar colour of each line of the fee bridge (same grammar as Comparação). */
const COLOR: Record<BridgeRow['key'], string> = {
  previous: CHART_COLORS.neutral,
  new: CHART_COLORS.income,
  adjustment: 'var(--app-chart-blue-5)',
  churned: CHART_COLORS.negative,
  current: CHART_COLORS.incomeStrong,
};

/** The fee bridge rows as generic bridge steps: churned is a negative change. */
function bridgeSteps(rows: readonly BridgeRow[]): BridgeStep[] {
  return rows.map((r) => {
    const base = r.key === 'previous' || r.key === 'current';
    const amount = r.key === 'churned' ? -r.amount : r.amount;
    return {
      key: r.key,
      label: r.label,
      kind: base ? 'base' : 'change',
      amount,
      color: r.key === 'adjustment' && amount < 0 ? CHART_COLORS.negative : COLOR[r.key],
      valueText: !base && amount === 0 ? <span className="font-normal text-subtle">{formatMoney(0)}</span> : undefined,
    };
  });
}

/**
 * "Honorário mensal no período": the bridge from the base of the first month of the window to the
 * reference month (base → new → adjustments → churned → base), then who came in and who left in that
 * span (razão social, month, fee), 5 of each with "+ N".
 */
export function EvolutionBridgeView({ months, reference, className }: { months: readonly EvolutionMonth[]; reference: MonthKey; className?: string }) {
  const bridge = periodBridge(months, reference);
  const current = months.find((m) => m.month === reference);
  return (
    <Card className={cn('flex min-w-0 flex-col p-4 sm:p-5', className)}>
      <CardHeader title="Honorário mensal no período" />
      {!bridge ? (
        <div className="mt-4 flex items-baseline justify-between gap-3 text-body-sm">
          <span className="font-semibold text-fg">{current ? formatBRL(current.recurringFees) : '—'}</span>
          <span className="text-muted">Sem o mês anterior na janela</span>
        </div>
      ) : (
        <>
          <Bridge className="mt-3" steps={bridgeSteps(bridge.rows)} ariaLabel="Honorário mensal no período" labelWidth="8.5rem" />
          {bridge.joined.length || bridge.left.length ? (
            <div className="mt-3 flex flex-col gap-4">
              {bridge.joined.length ? <PeopleList title="Quem entrou" items={bridge.joined} kind="new" /> : null}
              {bridge.left.length ? <PeopleList title="Quem saiu" items={bridge.left} kind="churned" /> : null}
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}

function PeopleList({ title, items, kind }: { title: string; items: readonly PeriodMove[]; kind: 'new' | 'churned' }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, LIST_LIMIT);
  const more = items.length - shown.length;
  return (
    <div>
      <p className="pb-1 text-caption font-semibold text-muted">{title}</p>
      <ul className="flex flex-col">
        {shown.map((c) => (
          <li key={c.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-border py-2 text-body-sm sm:grid-cols-[minmax(0,1fr)_3.5rem_auto]">
            <span className="col-span-2 truncate font-medium text-fg sm:col-span-1" title={c.name}>
              {c.name}
            </span>
            <span className="tabular text-caption text-muted">{c.monthLabel}</span>
            <span className={cn('tabular flex items-center justify-end gap-1.5 font-semibold whitespace-nowrap text-fg', c.fee === 0 && 'font-normal text-muted')}>
              {c.fee === 0 ? 'sem vigência' : (
                <>
                  <Swatch color={kind === 'new' ? CHART_COLORS.income : CHART_COLORS.negative} />
                  {formatMoney(kind === 'new' ? c.fee : -c.fee, { plus: true })}
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <button type="button" onClick={() => setAll(true)} className="mt-1 text-caption font-medium text-brand-text hover:underline">
          {`+ ${more}`}
        </button>
      ) : null}
    </div>
  );
}
