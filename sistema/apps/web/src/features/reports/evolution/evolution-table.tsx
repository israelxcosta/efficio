import { useState, type ReactNode } from 'react';
import { Popover } from 'radix-ui';
import { formatBRL, formatDateBR, INACTIVATION_REASON_LABELS, type ISODate, type MonthKey } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { NegativeMark } from '@/components/charts/chart-utils';
import { cn } from '@/lib/utils';
import { popoverMotion } from '@/lib/motion';
import { monthName, signedCount, signedMoney, type EvolutionRow } from './evolution-logic';

const MOBILE_ROWS = 6;
const money = (cents: number) => (cents === 0 ? '—' : formatBRL(cents));

/** A count in the table: 0 in grey. */
function Count({ n }: { n: number }) {
  return <span className={n === 0 ? 'text-subtle' : undefined}>{n}</span>;
}

/** Change of the monthly fee: "igual" in grey, "+R$ 950,00", and a red square before a fall. */
function FeeChange({ value }: { value: number | null }) {
  if (value === null) return <span className="text-subtle">—</span>;
  if (value === 0) return <span className="text-subtle">igual</span>;
  return (
    <span className="inline-flex items-center gap-2 font-semibold text-fg">
      {value < 0 ? <NegativeMark label="caiu" /> : null}
      {signedMoney(value)}
    </span>
  );
}

/**
 * "Mês a mês": a semantic table, newest first, each row against the one below (the oldest shows "—"
 * in the change); the reference month is shaded and a row click makes it the reference. Novos and
 * Encerrados open the names. Below `md` it becomes a list by month.
 */
export function EvolutionTableView({
  rows,
  active,
  onPick,
  today,
  className,
}: {
  rows: readonly EvolutionRow[];
  active: MonthKey;
  onPick: (month: MonthKey) => void;
  /** "Dados de 15/12/2026". */
  today?: ISODate;
  className?: string;
}) {
  const [all, setAll] = useState(false);
  const mobileRows = all ? rows : rows.slice(0, MOBILE_ROWS);
  return (
    <Card className={cn('overflow-hidden print:break-inside-avoid', className)}>
      <div className="p-4 sm:p-5">
        <CardHeader title="Mês a mês" action={today ? <Badge size="md">{`Dados de ${formatDateBR(today)}`}</Badge> : undefined} />
      </div>

      <div className="hidden px-1 pb-2 md:block print:block">
        <table className="w-full text-body-sm">
          <caption className="sr-only">Evolução da carteira mês a mês</caption>
          <thead>
            <tr className="border-b border-border text-right text-caption font-medium text-muted">
              <th scope="col" className="px-4 py-2 text-left font-medium">Mês</th>
              <th scope="col" className="px-3 py-2 font-medium">Ativos</th>
              <th scope="col" className="px-3 py-2 font-medium">Novos</th>
              <th scope="col" className="px-3 py-2 font-medium">Encerrados</th>
              <th scope="col" className="px-3 py-2 font-medium">Honorário mensal</th>
              <th scope="col" className="px-3 py-2 font-medium">Variação do honorário</th>
              <th scope="col" className="hidden px-3 py-2 font-medium lg:table-cell">Ticket médio</th>
              <th scope="col" className="px-3 py-2 font-medium">Faturado</th>
              <th scope="col" className="px-4 py-2 font-medium">Recebido</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const current = r.month === active;
              return (
                <tr
                  key={r.month}
                  aria-current={current ? 'true' : undefined}
                  onClick={() => onPick(r.month)}
                  className={cn('tabular cursor-pointer border-b border-border text-right text-fg last:border-0 hover:bg-surface-muted/60', current && 'bg-surface-muted hover:bg-surface-muted')}
                >
                  <th scope="row" className="px-4 py-2.5 text-left font-semibold whitespace-nowrap text-fg">
                    <button type="button" onClick={(e) => (e.stopPropagation(), onPick(r.month))} className="rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-brand-500/25">
                      {r.label}
                    </button>
                    {r.partial ? (
                      <Badge size="sm" className="ml-2 border border-border bg-surface font-medium text-fg">
                        parcial
                      </Badge>
                    ) : null}
                    {current ? <span className="sr-only"> (referência)</span> : null}
                  </th>
                  <td className="px-3 py-2.5 font-semibold">{r.activeClients}</td>
                  <td className="px-3 py-2.5">
                    <NamesButton count={r.newClients} title={`Novos em ${monthName(r.month)}`} items={r.source.newList.map((c) => ({ id: c.id, name: c.name, detail: c.fee ? `${formatBRL(c.fee)}/mês` : 'sem vigência' }))} />
                  </td>
                  <td className="px-3 py-2.5">
                    <NamesButton
                      count={r.churnedClients}
                      title={`Encerrados em ${monthName(r.month)}`}
                      items={r.source.churnedList.map((c) => ({ id: c.id, name: c.name, detail: INACTIVATION_REASON_LABELS[c.reason] }))}
                    />
                  </td>
                  <td className="px-3 py-2.5 font-semibold whitespace-nowrap">{formatBRL(r.recurringFees)}</td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <FeeChange value={r.feesChange} />
                  </td>
                  <td className="hidden px-3 py-2.5 whitespace-nowrap lg:table-cell">{r.averageFee === null ? <span className="text-subtle">—</span> : formatBRL(r.averageFee)}</td>
                  <td className={cn('px-3 py-2.5 whitespace-nowrap', r.billed === 0 && 'text-subtle')}>{money(r.billed)}</td>
                  <td className={cn('px-4 py-2.5 whitespace-nowrap', r.received === 0 && 'text-subtle')}>{money(r.received)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Phones: one block per month (Ativos with the moves, Honorário with the change, Faturado and Recebido). */}
      <ul className="divide-y divide-border border-t border-border md:hidden print:hidden">
        {mobileRows.map((r) => {
          const current = r.month === active;
          return (
            <li key={r.month} className={cn(current && 'bg-surface-muted')}>
              <button type="button" onClick={() => onPick(r.month)} aria-current={current ? 'true' : undefined} className="flex w-full flex-col gap-1.5 px-4 py-3 text-left">
                <span className="flex items-center gap-2 text-body-sm font-semibold text-fg">
                  {r.label}
                  {r.partial ? (
                    <Badge size="sm" className="border border-border bg-surface font-medium text-fg">
                      parcial
                    </Badge>
                  ) : null}
                  {current ? <span className="sr-only"> (referência)</span> : null}
                </span>
                <MobileLine label="Ativos">
                  <span className="font-semibold text-fg">{r.activeClients}</span>
                  {r.newClients || r.churnedClients ? <span className="block text-micro text-muted">{`${signedCount(r.newClients)} novos · ${r.churnedClients ? signedCount(-r.churnedClients) : 0} encerrados`}</span> : null}
                </MobileLine>
                <MobileLine label="Honorário mensal">
                  <span className="font-semibold text-fg">{formatBRL(r.recurringFees)}</span>
                  {r.feesChange !== null && r.feesChange !== 0 ? (
                    <span className="flex items-center justify-end gap-1.5 text-micro text-muted">
                      {r.feesChange < 0 ? <NegativeMark label="caiu" /> : null}
                      {signedMoney(r.feesChange)}
                    </span>
                  ) : null}
                </MobileLine>
                <MobileLine label="Faturado">
                  <span className={r.billed === 0 ? 'text-subtle' : 'text-fg'}>{money(r.billed)}</span>
                </MobileLine>
                <MobileLine label="Recebido">
                  <span className={r.received === 0 ? 'text-subtle' : 'font-semibold text-fg'}>{money(r.received)}</span>
                </MobileLine>
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > MOBILE_ROWS && !all ? (
        <div className="border-t border-border px-4 py-2.5 md:hidden print:hidden">
          <button type="button" onClick={() => setAll(true)} className="text-caption font-medium text-brand-text hover:underline">
            {`+ ${rows.length - MOBILE_ROWS} meses`}
          </button>
        </div>
      ) : null}
    </Card>
  );
}

function MobileLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="tabular flex items-start justify-between gap-3 text-body-sm">
      <span className="text-muted">{label}</span>
      <span className="text-right">{children}</span>
    </span>
  );
}

/** The count of Novos/Encerrados; a button with the names when there is any. */
function NamesButton({ count, title, items }: { count: number; title: string; items: { id: string; name: string; detail: string }[] }) {
  if (count === 0 || items.length === 0) return <Count n={count} />;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          aria-label={`${title}: ${count}`}
          className="rounded-sm font-semibold text-fg underline decoration-border-strong underline-offset-4 outline-none hover:text-brand-text focus-visible:ring-[3px] focus-visible:ring-brand-500/25"
        >
          {count}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onClick={(e) => e.stopPropagation()}
          className={cn('z-50 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-border bg-surface p-3 text-left shadow-lg', popoverMotion)}
        >
          <p className="text-caption font-medium text-muted">{title}</p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {items.map((c) => (
              <li key={c.id} className="flex items-baseline justify-between gap-3 text-body-sm">
                <span className="truncate text-fg">{c.name}</span>
                <span className="tabular shrink-0 text-caption text-muted">{c.detail}</span>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
