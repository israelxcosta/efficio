import { useMemo, useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowUpRight, Download, Users } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Popover } from 'radix-ui';
import { formatBRL, formatDateBR, type Granularity, type ReportPeriod } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { MetricStrip, type MetricCell } from '@/components/ui/metric-strip';
import { ErrorState } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { axisProps, ChartBox, CHART_COLORS, formatMoney, gridProps, LegendDot, moneyAxisFormatter, MoneyTooltip, NegativeMark, periodAxisProps, zeroLineProps } from '@/components/charts/chart-utils';
import { chartMotion } from '@/components/charts/chart-motion';
import { niceDomain, trimLeadingEmpty, yAxisWidth } from '@/components/charts/chart-scale';
import { DeltaBar } from '@/components/charts/delta-bar';
import { MonthHighlight, MonthTick } from '@/components/charts/month-highlight';
import { ResultMarker } from '@/components/charts/result-marker';
import { saveBlob } from '@/lib/api';
import { csvMoney, toCsv } from '@/lib/csv';
import { cn } from '@/lib/utils';
import { useContactReport } from '../api';
import { contactFacts, contactTotals, sortContacts, type ContactRow, type ContactSort } from '../contacts-logic';
import { GRANULARITY_OPTIONS } from './categories-tab';

const SORT_OPTIONS: { value: ContactSort; label: string }[] = [
  { value: 'movement', label: 'Movimento' },
  { value: 'income', label: 'Receitas' },
  { value: 'expense', label: 'Despesas' },
  { value: 'net', label: 'Resultado' },
];
/** Rows shown before "Mostrar todos". */
const FIRST_ROWS = 15;

const percent1 = new Intl.NumberFormat('pt-BR', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** "−R$ 1.168,00" in the Despesas column; "—" in grey for zero. */
function Amount({ cents, negative }: { cents: number; negative?: boolean }) {
  if (!cents) return <span className="text-subtle">—</span>;
  return <>{formatMoney(negative ? -cents : cents)}</>;
}

/** Resultado in ink with "+R$"; a red square before a negative one. */
function Net({ cents }: { cents: number }) {
  return (
    <span className="inline-flex items-center justify-end gap-2">
      {cents < 0 ? <NegativeMark /> : null}
      {formatMoney(cents, { plus: true })}
    </span>
  );
}

/**
 * Receitas e despesas por contato: filters, 4 figures, the ranking (a two-sided bar per row in its own
 * column: despesas ← | → receitas, one scale) and the selected contact beside it (the cash-flow chart's
 * form and figures the table does not have).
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
    const csv = toCsv(
      ['Contato', 'Receitas', 'Despesas', 'Resultado', 'Lançamentos'],
      [
        ...rows.map((i) => [i.name, csvMoney(i.income), csvMoney(i.expense), csvMoney(i.net), i.count]),
        ['Total', csvMoney(totals.income), csvMoney(totals.expense), csvMoney(totals.net), totals.count],
      ],
    );
    saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `contatos-${from}-a-${to}.csv`);
  }

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;

  const unassignedTotal = (unassigned?.income ?? 0) + (unassigned?.expense ?? 0);
  const loading = !r;
  const cells: MetricCell[] = [
    { key: 'income', label: 'Receitas', value: formatMoney(totals.income), footer: <Count n={totals.incomeContacts} one="contato" many="contatos" />, loading },
    { key: 'expense', label: 'Despesas', value: formatMoney(totals.expense), footer: <Count n={totals.expenseContacts} one="contato" many="contatos" />, loading },
    {
      key: 'net',
      label: 'Resultado',
      hero: true,
      value: (
        <span className="inline-flex items-center gap-2.5">
          {totals.net < 0 ? <NegativeMark className="size-2.5" /> : null}
          {formatMoney(totals.net, { plus: true })}
        </span>
      ),
      footer: <Count n={rows.length} one="contato" many="contatos" />,
      loading,
    },
    {
      key: 'none',
      label: 'Sem contato',
      value: formatMoney(unassignedTotal),
      footer: unassigned ? (
        <span className="inline-flex flex-wrap items-center gap-x-3">
          <Count n={unassigned.count} one="lançamento" many="lançamentos" />
          <Link to="/extrato" className="font-semibold text-brand-text hover:underline">
            Vincular
          </Link>
        </span>
      ) : (
        <span className="text-subtle">nenhum lançamento</span>
      ),
      loading,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
      </div>

      <MetricStrip cells={cells} />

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
        <div className="grid items-start gap-4 xl:grid-cols-12">
          <Card className="overflow-hidden xl:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-3 sm:px-5 sm:pt-5">
              <h2 className="text-title-sm font-semibold tracking-tight text-fg">Contatos</h2>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="hidden items-center gap-3 sm:flex">
                  <LegendDot size="sm" color={CHART_COLORS.expense} label="Despesas" />
                  <LegendDot size="sm" color={CHART_COLORS.income} label="Receitas" />
                </span>
                <label className="flex items-center gap-2 text-caption text-muted">
                  Ordenar por
                  <Select size_="sm" aria-label="Ordenar por" value={sort} onChange={(e) => setSort(e.target.value as ContactSort)} wrapperClassName="w-36">
                    {SORT_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </label>
                <Button variant="outline" size="sm" onClick={exportCsv}>
                  <Download /> Exportar CSV
                </Button>
              </div>
            </div>
            <div className="px-1 pb-1 sm:px-2">
              <table className="w-full table-fixed text-body-sm">
                <thead className="text-caption font-medium text-muted">
                  <tr className="border-b border-border">
                    <th className="px-3 py-2 text-left font-medium">Contato</th>
                    <th className="hidden w-20 px-2 py-2 font-medium md:table-cell">
                      <span className="sr-only">Despesas e receitas</span>
                    </th>
                    <th className="hidden w-28 px-2 py-2 text-right font-medium sm:table-cell">Receitas</th>
                    <th className="hidden w-28 px-2 py-2 text-right font-medium sm:table-cell">Despesas</th>
                    <th className="w-32 px-2 py-2 text-right font-medium">Resultado</th>
                    <th className="hidden w-[6.5rem] px-3 py-2 text-right font-medium lg:table-cell">Lançamentos</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {shown.map((i) => {
                    const active = current?.contactId === i.contactId;
                    return (
                      <tr key={i.contactId} aria-selected={active} className={cn('tabular relative text-fg transition-colors hover:bg-surface-muted', active && 'bg-surface-muted')}>
                        <td className="relative px-3 py-2.5">
                          {active ? <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-primary" aria-hidden /> : null}
                          <button
                            type="button"
                            onClick={() => setSelected(i.contactId)}
                            className="block w-full truncate text-left font-medium text-fg after:absolute after:inset-0 after:content-[''] focus-visible:outline-none"
                            title={i.name}
                          >
                            {i.name}
                          </button>
                          <DeltaBar className="mt-1.5 md:hidden" left={i.expense} right={i.income} max={totals.maxSide} height={6} />
                        </td>
                        <td className="hidden px-2 py-2.5 md:table-cell">
                          <DeltaBar left={i.expense} right={i.income} max={totals.maxSide} className="min-w-0" />
                        </td>
                        <td className="hidden px-2 py-2.5 text-right whitespace-nowrap sm:table-cell">
                          <Amount cents={i.income} />
                        </td>
                        <td className="hidden px-2 py-2.5 text-right whitespace-nowrap sm:table-cell">
                          <Amount cents={i.expense} negative />
                        </td>
                        <td className="px-2 py-2.5 text-right font-semibold whitespace-nowrap">
                          <Net cents={i.net} />
                        </td>
                        <td className="hidden px-3 py-2.5 text-right text-muted lg:table-cell">{i.count}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="tabular border-t border-border-strong font-semibold text-fg">
                  <tr>
                    <td className="px-3 py-2.5">Total</td>
                    <td className="hidden md:table-cell" />
                    <td className="hidden px-2 py-2.5 text-right whitespace-nowrap sm:table-cell">{formatMoney(totals.income)}</td>
                    <td className="hidden px-2 py-2.5 text-right whitespace-nowrap sm:table-cell">{formatMoney(-totals.expense)}</td>
                    <td className="px-2 py-2.5 text-right whitespace-nowrap">
                      <Net cents={totals.net} />
                    </td>
                    <td className="hidden px-3 py-2.5 text-right lg:table-cell">{totals.count}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {rows.length > FIRST_ROWS ? (
              <div className="border-t border-border px-4 py-2">
                <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Mostrar menos' : `Mostrar todos (${rows.length})`}
                </Button>
              </div>
            ) : null}
          </Card>

          {current && r ? <ContactCard contact={current} periods={r.periods} totals={totals} granularity={granularity} /> : null}
        </div>
      )}
    </div>
  );
}

/** "10 contatos": the number in ink, the word muted. */
function Count({ n, one, many }: { n: number; one: string; many: string }) {
  return (
    <span>
      <b className="tabular font-semibold text-fg">{n}</b> {n === 1 ? one : many}
    </span>
  );
}

/**
 * The selected contact (the cash-flow chart's form): receitas above zero, despesas below and the
 * month's result as a dash; every period on the axis, the one under the mouse highlighted, the reports'
 * one balloon. Below, figures the table does not have.
 */
function ContactCard({
  contact,
  periods,
  totals,
  granularity,
}: {
  contact: ContactRow;
  periods: ReportPeriod[];
  totals: { income: number; expense: number };
  granularity: Granularity;
}) {
  const [hover, setHover] = useState<string>();
  const start = trimLeadingEmpty(periods.map((_, i) => (contact.incomeValues[i] ?? 0) + (contact.expenseValues[i] ?? 0)));
  const data = periods.slice(start).map((p, k) => ({
    label: p.label,
    projected: p.projected,
    receitas: contact.incomeValues[start + k] ?? 0,
    despesas: -(contact.expenseValues[start + k] ?? 0),
  }));
  const axis = niceDomain(data.flatMap((d) => [d.receitas, d.despesas]));
  const empty = data.every((d) => d.receitas === 0 && d.despesas === 0);
  const facts = contactFacts(contact, totals, granularity);
  // Months of one year fit the narrow card as "Mar", "Abr" (the balloon keeps "Março de 2026").
  const short = granularity === 'month' && new Set(data.map((d) => d.label.slice(4))).size === 1 && data.every((d) => /^\p{L}{3}\/\d{2}$/u.test(d.label));
  const tickText = (v: unknown) => (short ? String(v).slice(0, 3) : String(v));
  const list = facts.side === 'income' ? '/contas-a-receber' : '/contas-a-pagar';
  return (
    <Card className="flex min-w-0 flex-col p-4 sm:p-5 xl:sticky xl:top-4 xl:col-span-4">
      <CardHeader
        title={contact.name}
        action={
          <Link to={`${list}?contato=${contact.contactId}`} className="inline-flex shrink-0 items-center gap-1 text-caption font-semibold text-brand-text hover:underline">
            Lançamentos <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        }
      />
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <LegendDot size="sm" color={CHART_COLORS.income} label="Receitas" />
        <LegendDot size="sm" color={CHART_COLORS.expense} label="Despesas" />
        <span className="flex items-center gap-1.5 text-caption font-medium text-muted">
          <span className="h-[3px] w-2.5 rounded-full bg-fg" aria-hidden />
          Resultado
        </span>
      </div>
      {empty ? (
        <EmptyState compact framed={false} className="py-10" title="Sem lançamentos no período" />
      ) : (
        <ChartBox minHeight={260} className="mt-2">
          <ComposedChart
            data={data}
            margin={{ left: 0, right: 4, top: 8 }}
            stackOffset="sign"
            onMouseMove={(s) => setHover(s?.activeLabel === undefined ? undefined : String(s.activeLabel))}
            onMouseLeave={() => setHover(undefined)}
          >
            <CartesianGrid {...gridProps} />
            <MonthHighlight at={hover} />
            <XAxis dataKey="label" {...periodAxisProps(data.length)} height={30} tickFormatter={tickText} tick={<ShortMonthTick short={short} active={hover} />} />
            <YAxis {...axisProps} domain={axis.domain} ticks={axis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={yAxisWidth(axis.ticks)} />
            <ReferenceLine {...zeroLineProps} />
            <Tooltip
              cursor={false}
              content={
                <MoneyTooltip
                  names={{ receitas: 'Receitas', despesas: 'Despesas' }}
                  hideZero
                  results={['resultado']}
                  signed={['resultado']}
                  extraRows={(p) => [{ key: 'resultado', label: 'Resultado', value: Number(p?.receitas ?? 0) + Number(p?.despesas ?? 0), result: true }]}
                />
              }
            />
            <Bar dataKey="receitas" name="receitas" stackId="flow" fill={CHART_COLORS.income} radius={[2, 2, 0, 0]} maxBarSize={24} {...chartMotion()} />
            <Bar dataKey="despesas" name="despesas" stackId="flow" fill={CHART_COLORS.expense} radius={[2, 2, 0, 0]} maxBarSize={24} {...chartMotion()} />
            {contact.income && contact.expense ? <ResultMarker data={data} category={(d) => d.label} value={(d) => (d.receitas || d.despesas ? d.receitas + d.despesas : null)} barSize={20} /> : null}
          </ComposedChart>
        </ChartBox>
      )}
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border pt-4">
        <Fact label={facts.averageLabel} value={formatMoney(facts.average)} />
        <Fact label="Último lançamento" value={facts.lastDate ? formatDateBR(facts.lastDate) : null} />
        <Fact label={facts.shareLabel} value={facts.share === null ? null : percent1.format(facts.share)} />
        <Fact label="Em aberto" value={facts.open ? formatBRL(facts.open) : null} empty="nada" />
      </dl>
    </Card>
  );
}

/** `MonthTick` writing "Mar" for "Mar/26" when `short`. */
function ShortMonthTick({ short, active, payload, ...props }: React.ComponentProps<typeof MonthTick> & { short: boolean }) {
  const cut = (v: unknown) => (short && typeof v === 'string' ? v.slice(0, 3) : v === undefined ? undefined : String(v));
  return <MonthTick {...props} payload={{ value: cut(payload?.value) }} active={cut(active)} />;
}

function Fact({ label, value, empty = '—' }: { label: string; value: string | null; empty?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-muted">{label}</dt>
      <dd className={cn('tabular mt-0.5 text-title-sm font-semibold', value === null ? 'font-normal text-subtle' : 'text-fg')}>{value ?? empty}</dd>
    </div>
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
