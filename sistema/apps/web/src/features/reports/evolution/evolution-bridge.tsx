import { useState } from 'react';
import { formatBRL, INACTIVATION_REASON_LABELS, type EvolutionChurnRef, type EvolutionClientRef, type EvolutionMonth } from '@effinance/shared';
import { Card, CardHeader } from '@/components/ui/card';
import { Bridge, type BridgeStep } from '@/components/charts/bridge';
import { CHART_COLORS, formatMoney, Swatch } from '@/components/charts/chart-utils';
import { cn, initials, pluralize } from '@/lib/utils';
import { feeBridge, monthName, type BridgeRow } from './evolution-logic';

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

/** "1 cliente entrou, ninguém saiu" / "2 entraram, 1 saiu". */
function movesSummary(current: EvolutionMonth): string {
  const ins = current.newClients;
  const outs = current.churnedClients;
  if (ins === 0 && outs === 0) return 'ninguém entrou ou saiu';
  const inText = ins === 0 ? 'ninguém entrou' : `${pluralize(ins, 'cliente', 'clientes')} ${ins === 1 ? 'entrou' : 'entraram'}`;
  const outText = outs === 0 ? 'ninguém saiu' : `${outs} ${outs === 1 ? 'saiu' : 'saíram'}`;
  return `${inText}, ${outText}`;
}

/**
 * "Honorário mensal: outubro → novembro" (spec §4.3): the bridge as a list with signs and proportional
 * bars (not a waterfall chart), then who came in and who left (name, fee, reason), 5 of each with "+ N".
 */
export function EvolutionBridgeView({ current, previous, className }: { current: EvolutionMonth; previous: EvolutionMonth | undefined; className?: string }) {
  const rows = feeBridge(current, previous);
  const month = monthName(current.month);
  if (!rows || !previous) {
    return (
      <Card className={cn('flex min-w-0 flex-col p-4 sm:p-5', className)}>
        <CardHeader title={`Honorário mensal de ${month}`} subtitle={formatBRL(current.recurringFees)} />
        <p className="mt-4 text-body-sm text-muted">Sem o mês anterior na janela</p>
      </Card>
    );
  }
  return (
    <Card className={cn('flex min-w-0 flex-col p-4 sm:p-5', className)}>
      <CardHeader
        title={`Honorário mensal: ${monthName(previous.month)} → ${month}`}
        subtitle={`${formatBRL(previous.recurringFees)} → ${formatBRL(current.recurringFees)} · ${movesSummary(current)}`}
      />
      <Bridge className="mt-4" steps={bridgeSteps(rows)} ariaLabel="Ponte do honorário mensal" labelWidth="9rem" />
      <div className="mt-4 flex flex-col gap-3 border-t border-border pt-3">
        {current.newClients === 0 && current.churnedClients === 0 ? (
          <p className="text-body-sm text-muted">{`Nenhum cliente entrou ou saiu em ${month}.`}</p>
        ) : (
          <>
            <PeopleList title="Quem entrou" items={current.newList} empty={`Ninguém entrou em ${month}.`} kind="new" month={month} />
            <PeopleList title="Quem saiu" items={current.churnedList} empty={`Ninguém saiu em ${month}.`} kind="churned" month={month} />
          </>
        )}
      </div>
    </Card>
  );
}

function PeopleList({
  title,
  items,
  empty,
  kind,
  month,
}: {
  title: string;
  items: readonly (EvolutionClientRef | EvolutionChurnRef)[];
  empty: string;
  kind: 'new' | 'churned';
  month: string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, LIST_LIMIT);
  const more = items.length - shown.length;
  return (
    <div>
      <p className="text-caption font-medium text-muted">{`${title} (${items.length})`}</p>
      {items.length === 0 ? (
        <p className="mt-1 text-body-sm text-muted">{empty}</p>
      ) : (
        <ul className="mt-1.5 flex flex-col gap-2">
          {shown.map((c) => (
            <li key={c.id} className="flex items-center gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-micro font-bold text-primary-soft-fg" aria-hidden>
                {initials(c.name)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body-sm text-fg">{c.name}</span>
                <span className="block truncate text-micro text-muted">{'reason' in c ? INACTIVATION_REASON_LABELS[c.reason] : `contrato iniciado em ${month}`}</span>
              </span>
              <span className={cn('tabular flex shrink-0 items-center gap-1.5 text-body-sm font-semibold whitespace-nowrap text-fg', c.fee === 0 && 'font-normal text-muted')}>
                {c.fee === 0 ? null : <Swatch color={kind === 'new' ? CHART_COLORS.income : CHART_COLORS.negative} />}
                {c.fee === 0 ? 'sem vigência' : `${kind === 'new' ? '+' : '−'}${formatBRL(c.fee)}/mês`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {more > 0 ? (
        <button type="button" onClick={() => setAll(true)} className="mt-1.5 text-caption font-medium text-brand-text hover:underline">
          {`+ ${more}`}
        </button>
      ) : null}
    </div>
  );
}
