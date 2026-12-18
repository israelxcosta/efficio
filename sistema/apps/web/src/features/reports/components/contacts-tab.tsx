import { useMemo, useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, Users } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Popover } from 'radix-ui';
import { formatBRL, type Granularity } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { ErrorState, MiniStat, MiniStatGroup, Money } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { StackedBar } from '@/components/ui/stacked-bar';
import { axisProps, ChartBox, CHART_COLORS, gridProps, LegendDot, moneyAxisFormatter, MoneyTooltip, NegativeMark, periodAxisProps, zeroLineProps } from '@/components/charts/chart-utils';
import { chartMotion } from '@/components/charts/chart-motion';
import { niceDomain, trimLeadingEmpty, yAxisWidth } from '@/components/charts/chart-scale';
import { ProjectionArea } from '@/components/charts/projection-area';
import { saveBlob } from '@/lib/api';
import { toCsv } from '@/lib/csv';
import { cn, pluralize } from '@/lib/utils';
import { useContactReport } from '../api';
import { contactTotals, sortContacts, type ContactRow, type ContactSort } from '../contacts-logic';
import { GRANULARITY_OPTIONS } from './categories-tab';

const SORT_OPTIONS: { value: ContactSort; label: string }[] = [
  { value: 'movement', label: 'Movimento' },
  { value: 'income', label: 'Receitas' },
  { value: 'expense', label: 'Despesas' },
  { value: 'net', label: 'Resultado' },
];
/** Rows shown before "Mostrar todos". */
const FIRST_ROWS = 15;

/**
 * Receitas e despesas por contato (redesign 14/12/2026, owner: "está péssimo"): totals on top, one ranking
 * table (an inline bar per row: receitas × despesas) and the evolution of the selected contact beside it.
 */
export function ContactsTab({ from, to }: { from: string; to: string }) {
  const navigate = useNavigate();
  const [granularity, setGranularity] = useState<Granularity>('month');
  const [status, setStatus] = useState<'all' | 'paid'>('all');
  const [sort, setSort] = useState<ContactSort>('movement');
  const [selected, setSelected] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  // Contatos escolhidos no filtro (14/12/2026); vazio = todos.
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const report = useContactReport({ from, to, granularity, status });
  const r = report.data;

  // Entries without a contact are a registration gap to fix, not a contact: kept out of the ranking.
  const everyone = useMemo(() => (r?.items ?? []).filter((i) => i.contactId), [r]);
  const unassigned = r?.items.find((i) => !i.contactId);
  const rows = useMemo(() => sortContacts(picked.size ? everyone.filter((i) => picked.has(i.contactId!)) : everyone, sort), [everyone, picked, sort]);
  const totals = contactTotals(rows);
  const current = rows.find((i) => i.contactId === selected) ?? rows[0];
  const shown = showAll ? rows : rows.slice(0, FIRST_ROWS);

  function exportCsv() {
    const money = (v: number) => (v / 100).toFixed(2).replace('.', ',');
    const csv = toCsv(
      ['Contato', 'Receitas', 'Despesas', 'Resultado', 'Lançamentos'],
      [
        ...rows.map((i) => [i.name, money(i.income), money(i.expense), money(i.net), i.count]),
        ['Total', money(totals.income), money(totals.expense), money(totals.net), totals.count],
      ],
    );
    saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `contatos-${from}-a-${to}.csv`);
  }

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl ariaLabel="Agrupar por" value={granularity} onChange={setGranularity} options={GRANULARITY_OPTIONS} />
          <ContactPicker options={everyone.map((i) => ({ id: i.contactId!, name: i.name }))} picked={picked} onChange={setPicked} />
        </div>
        <SegmentedControl
          ariaLabel="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'Realizado + previsto' },
            { value: 'paid', label: 'Somente realizado' },
          ]}
        />
      </Card>

      <MiniStatGroup className="lg:grid-cols-4">
        <MiniStat label="Receitas" value={r ? formatBRL(totals.income) : '—'} amount={r ? totals.income : undefined} hint={r ? pluralize(totals.incomeContacts, 'contato', 'contatos') : undefined} />
        <MiniStat label="Despesas" value={r ? formatBRL(totals.expense) : '—'} amount={r ? totals.expense : undefined} hint={r ? pluralize(totals.expenseContacts, 'contato', 'contatos') : undefined} />
        <MiniStat
          label="Resultado"
          value={r ? `${totals.net > 0 ? '+' : ''}${formatBRL(totals.net)}` : '—'}
          amount={r ? totals.net : undefined}
          tone={totals.net < 0 ? 'danger' : undefined}
        />
        <MiniStat
          label="Sem contato"
          value={r ? formatBRL((unassigned?.income ?? 0) + (unassigned?.expense ?? 0)) : '—'}
          amount={r ? (unassigned?.income ?? 0) + (unassigned?.expense ?? 0) : undefined}
          tone="warning"
          hint={
            unassigned ? (
              <>
                {pluralize(unassigned.count, 'lançamento', 'lançamentos')} ·{' '}
                <Link to="/extrato" className="font-medium text-brand-text hover:underline">
                  Vincular
                </Link>
              </>
            ) : undefined
          }
        />
      </MiniStatGroup>

      {report.isPending ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : rows.length === 0 ? (
        <Card className="p-5">
          <EmptyState
            icon={<Users />}
            title="Nenhum lançamento com contato no período"
            action={
              <Button variant="outline" size="sm" onClick={() => navigate('/extrato')}>
                Ir para o extrato
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-5">
          <Card className="overflow-hidden lg:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <p className="text-body-sm font-semibold text-fg">
                Contatos <span className="font-normal text-muted">· {rows.length}</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl size="sm" ariaLabel="Ordenar por" value={sort} onChange={setSort} options={SORT_OPTIONS} />
                <Button variant="outline" size="sm" onClick={exportCsv}>
                  <Download /> Exportar CSV
                </Button>
              </div>
            </div>
            <table className="w-full table-fixed text-body-sm">
              <thead className="bg-surface-muted text-mini font-medium text-muted">
                <tr>
                  <th className="px-4 py-2 text-left">Contato</th>
                  <th className="hidden w-32 px-3 py-2 text-right sm:table-cell">Receitas</th>
                  <th className="hidden w-32 px-3 py-2 text-right sm:table-cell">Despesas</th>
                  <th className="w-32 px-3 py-2 text-right">Resultado</th>
                  <th className="hidden w-16 px-4 py-2 text-right md:table-cell">Lanç.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {shown.map((i) => {
                  const active = current?.contactId === i.contactId;
                  return (
                    <tr key={i.contactId} aria-selected={active} className={cn('relative transition-colors hover:bg-surface-muted', active && 'bg-bg-subtle')}>
                      <td className="relative px-4 py-2.5">
                        {active ? <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary" aria-hidden /> : null}
                        <button
                          type="button"
                          onClick={() => setSelected(i.contactId)}
                          className="block w-full truncate text-left font-medium text-fg after:absolute after:inset-0 after:content-[''] focus-visible:outline-none"
                          title={i.name}
                        >
                          {i.name}
                        </button>
                        <StackedBar
                          className="mt-1.5 h-1.5"
                          max={totals.maxMovement}
                          parts={[
                            { value: i.income, className: 'bg-data' },
                            { value: i.expense, className: 'bg-chart-red' },
                          ]}
                        />
                      </td>
                      <td className="hidden px-3 py-2.5 text-right tabular sm:table-cell">{i.income ? formatBRL(i.income) : <span className="text-subtle">—</span>}</td>
                      <td className="hidden px-3 py-2.5 text-right tabular sm:table-cell">{i.expense ? formatBRL(i.expense) : <span className="text-subtle">—</span>}</td>
                      <td className="px-3 py-2.5 text-right">
                        <span className="inline-flex items-center gap-2">
                          {i.net < 0 ? <NegativeMark /> : null}
                          <Money value={i.net} signed showPlus />
                        </span>
                      </td>
                      <td className="hidden px-4 py-2.5 text-right tabular text-muted md:table-cell">{i.count}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-border-strong bg-surface-muted font-semibold text-fg">
                <tr>
                  <td className="px-4 py-2.5">Total</td>
                  <td className="hidden px-3 py-2.5 text-right tabular sm:table-cell">{formatBRL(totals.income)}</td>
                  <td className="hidden px-3 py-2.5 text-right tabular sm:table-cell">{formatBRL(totals.expense)}</td>
                  <td className="px-3 py-2.5 text-right">
                    <span className="inline-flex items-center gap-2">
                      {totals.net < 0 ? <NegativeMark /> : null}
                      <Money value={totals.net} signed showPlus />
                    </span>
                  </td>
                  <td className="hidden px-4 py-2.5 text-right tabular md:table-cell">{totals.count}</td>
                </tr>
              </tfoot>
            </table>
            {rows.length > FIRST_ROWS ? (
              <div className="border-t border-border px-4 py-2">
                <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Mostrar menos' : `Mostrar todos (${rows.length})`}
                </Button>
              </div>
            ) : null}
          </Card>

          {current && r ? <EvolutionCard contact={current} periods={r.periods} /> : null}
        </div>
      )}
    </div>
  );
}

/** Receitas up, despesas down, per period, of the selected contact (the cash-flow chart's form). */
function EvolutionCard({ contact, periods }: { contact: ContactRow; periods: { label: string; projected: boolean }[] }) {
  const start = trimLeadingEmpty(periods.map((_, i) => (contact.incomeValues[i] ?? 0) + (contact.expenseValues[i] ?? 0)));
  const data = periods.slice(start).map((p, k) => ({
    label: p.label,
    projected: p.projected,
    receitas: contact.incomeValues[start + k] ?? 0,
    despesas: -(contact.expenseValues[start + k] ?? 0),
  }));
  const projected = data.filter((d) => d.projected);
  const axis = niceDomain(data.flatMap((d) => [d.receitas, d.despesas]));
  const empty = data.every((d) => d.receitas === 0 && d.despesas === 0);
  return (
    <Card className="flex flex-col p-5 lg:sticky lg:top-4 lg:col-span-2">
      <CardHeader title={contact.name} />
      <div className="mt-2 flex flex-wrap gap-4">
        {contact.income ? <LegendDot color={CHART_COLORS.income} label="Receitas" /> : null}
        {contact.expense ? <LegendDot color={CHART_COLORS.expense} label="Despesas" /> : null}
      </div>
      {empty ? (
        <EmptyState compact framed={false} className="py-10" title="Sem lançamentos no período" />
      ) : (
        <ChartBox minHeight={260} className="mt-2">
          <ComposedChart data={data} margin={{ left: 0, right: 8, top: 8 }} stackOffset="sign">
            <CartesianGrid {...gridProps} />
            <XAxis dataKey="label" {...periodAxisProps(data.length)} />
            <YAxis {...axisProps} domain={axis.domain} ticks={axis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={yAxisWidth(axis.ticks)} />
            <ReferenceLine {...zeroLineProps} />
            {projected.length ? <ProjectionArea from={projected[0]!.label} to={projected[projected.length - 1]!.label} /> : null}
            <Tooltip cursor={{ fill: 'var(--app-bg-subtle)' }} content={<MoneyTooltip names={{ receitas: 'Receitas', despesas: 'Despesas' }} hideZero />} />
            <Bar dataKey="receitas" name="receitas" stackId="flow" fill={CHART_COLORS.income} radius={[3, 3, 0, 0]} maxBarSize={28} {...chartMotion()} />
            <Bar dataKey="despesas" name="despesas" stackId="flow" fill={CHART_COLORS.expense} radius={[3, 3, 0, 0]} maxBarSize={28} {...chartMotion()} />
          </ComposedChart>
        </ChartBox>
      )}
      <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-border pt-3 text-caption">
        <div>
          <dt className="text-muted">Receitas</dt>
          <dd className="tabular font-semibold text-fg">{formatBRL(contact.income)}</dd>
        </div>
        <div>
          <dt className="text-muted">Despesas</dt>
          <dd className="tabular font-semibold text-fg">{formatBRL(contact.expense)}</dd>
        </div>
        <div>
          <dt className="text-muted">Lançamentos</dt>
          <dd className="tabular font-semibold text-fg">{contact.count}</dd>
        </div>
      </dl>
    </Card>
  );
}

/** Choose which contacts the report shows (14/12/2026); none chosen = all. */
function ContactPicker({ options, picked, onChange }: { options: { id: string; name: string }[]; picked: Set<string>; onChange: (next: Set<string>) => void }) {
  const [query, setQuery] = useState('');
  const shown = options.filter((o) => o.name.toLowerCase().includes(query.trim().toLowerCase()));
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="outline" size="sm">
          <Users /> {picked.size ? `${picked.size} ${picked.size === 1 ? 'contato' : 'contatos'}` : 'Todos os contatos'}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-80 rounded-lg border border-border bg-surface p-2 shadow-lg">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar contato" autoFocus />
          <ul className="scrollbar-thin mt-2 max-h-72 overflow-y-auto">
            {shown.map((o) => (
              <li key={o.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-body-sm hover:bg-bg-subtle">
                  <Checkbox checked={picked.has(o.id)} onCheckedChange={() => toggle(o.id)} />
                  <span className="truncate">{o.name}</span>
                </label>
              </li>
            ))}
          </ul>
          {picked.size ? (
            <Button variant="ghost" size="sm" className="mt-1 w-full" onClick={() => onChange(new Set())}>
              Limpar seleção
            </Button>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
