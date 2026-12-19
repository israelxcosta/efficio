import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { ArrowDown, ArrowUp, Download, FileText } from 'lucide-react';
import { formatDateBR, formatDocument, todayISO } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { MetricStrip } from '@/components/ui/metric-strip';
import { ErrorState } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { SortButton } from '@/components/ui/sort-button';
import { CHART_COLORS, formatMoney, NegativeMark, Swatch } from '@/components/charts/chart-utils';
import { StackBar } from '@/components/charts/stack-bar';
import { stackSegments } from '@/components/charts/chart-scale';
import { saveBlob } from '@/lib/api';
import { toastError } from '@/lib/notify';
import { toCsv } from '@/lib/csv';
import { cn, pluralize } from '@/lib/utils';
import { downloadClientTotalsPdf, useClientTotalsReport } from '../api';
import {
  clientSituation,
  clientTotalsSummary,
  conferenciaRows,
  dueDatesLabel,
  monthParts,
  nextClientTotalsSort,
  parseClientTotalsSort,
  situationLabel,
  CLIENT_TOTALS_FILTER_LABELS,
  CLIENT_TOTALS_FILTERS,
  CLIENT_TOTALS_SORT_FIELDS,
  CLIENT_TOTALS_SORT_LABELS,
  DEFAULT_CLIENT_TOTALS_SORT,
  type ClientSituation,
  type ClientTotalsFilter,
  type ClientTotalsItem,
  type ClientTotalsSort,
  type ClientTotalsSortField,
} from '../client-totals-logic';

// Conferência por cliente (14/12/2026; redesign 18/12/2026): who paid what was billed in the period, by due date.

/** "05/12/2026 · 12 clientes" (the due-date filter's options). */
export function dueDateOptionLabel(d: { date: string; clients: number }): string {
  return `${formatDateBR(d.date)} · ${pluralize(d.clients, 'cliente', 'clientes')}`;
}

/** Colour of each situation: the same in the month bar, the badges and the legend. */
const SITUATION_COLOR: Record<ClientSituation['kind'], string> = {
  received: CHART_COLORS.success,
  overdue: CHART_COLORS.danger,
  today: CHART_COLORS.redSoft,
  upcoming: CHART_COLORS.neutral,
};

/** The same names the PDF prints. */
const FILTERS: { value: ClientTotalsFilter; label: string }[] = CLIENT_TOTALS_FILTERS.map((value) => ({ value, label: CLIENT_TOTALS_FILTER_LABELS[value] }));

/** Bold count + words, for the footers of the number strip ("3 de 7 clientes"). */
function Count({ n, children }: { n: ReactNode; children: ReactNode }) {
  return (
    <>
      <b className="tabular font-semibold text-fg">{n}</b> {children}
    </>
  );
}

/** Money cell: "—" in grey for zero. */
function Amount({ value, strong }: { value: number; strong?: boolean }) {
  if (!value) return <span className="text-subtle">—</span>;
  return <span className={cn('tabular', strong && 'font-semibold text-fg')}>{formatMoney(value)}</span>;
}

function SituationBadge({ situation }: { situation: ClientSituation }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 text-mini font-medium whitespace-nowrap text-fg">
      <Swatch color={SITUATION_COLOR[situation.kind]} />
      {situationLabel(situation)}
    </span>
  );
}

export function ClientTotalsTab({ from, to }: { from: string; to: string }) {
  // One due date of the period (owner, 14/12/2026); a day outside a new period is dropped.
  const [picked, setPicked] = useState('');
  const [filter, setFilter] = useState<ClientTotalsFilter>('all');
  // Order of the list (19/12/2026): ?ordem=name_asc etc. in the URL, like Contas a receber; default, due date.
  const [params, setParams] = useSearchParams();
  const sort = parseClientTotalsSort(params.get('ordem'));
  const [makingPdf, setMakingPdf] = useState(false);
  const dueDate = picked && picked >= from && picked <= to ? picked : '';
  const report = useClientTotalsReport({ from, to, dueDate: dueDate || undefined });
  const r = report.data;
  const today = todayISO();

  function changeSort(next: ClientTotalsSort) {
    const p = new URLSearchParams(params);
    if (next.field === DEFAULT_CLIENT_TOTALS_SORT.field && next.dir === DEFAULT_CLIENT_TOTALS_SORT.dir) p.delete('ordem');
    else p.set('ordem', `${next.field}_${next.dir}`);
    setParams(p, { replace: true });
  }
  const sortBy = (field: ClientTotalsSortField) => changeSort(nextClientTotalsSort(sort, field));

  async function exportPdf() {
    setMakingPdf(true);
    try {
      await downloadClientTotalsPdf({ from, to, dueDate: dueDate || undefined, filter, sort: sort.field, dir: sort.dir });
    } catch (error) {
      toastError(error);
    } finally {
      setMakingPdf(false);
    }
  }

  function exportCsv() {
    if (!r) return;
    const money = (v: number) => (v / 100).toFixed(2).replace('.', ',');
    const rows = conferenciaRows(r.items);
    const csv = toCsv(
      ['Cliente', 'CPF/CNPJ', 'Vencimento', 'Honorários', 'Empregados', 'Qtde empregados', 'Outros', 'Total', 'Recebido', 'Em aberto', 'Situação'],
      [
        ...rows.map((i) => [
          i.client.name,
          i.document ? formatDocument(i.document) : '',
          dueDatesLabel(i.dues.map((d) => d.date)),
          money(i.fees),
          money(i.employees),
          i.employeeCount || '',
          money(i.others),
          money(i.total),
          money(i.received),
          money(i.open),
          situationLabel(clientSituation(i.dues, today)),
        ]),
        ['Total', '', '', money(r.total.fees), money(r.total.employees), '', money(r.total.others), money(r.total.total), money(r.total.received), money(r.total.open), ''],
      ],
    );
    saveBlob(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      dueDate ? `conferencia-clientes-vencimento-${dueDate}.csv` : `conferencia-clientes-${from}-a-${to}.csv`,
    );
  }

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <Select size_="sm" aria-label="Vencimento" value={dueDate} onChange={(e) => setPicked(e.target.value)} className="min-w-48 flex-1 sm:flex-none">
        <option value="">Todos os vencimentos</option>
        {(r?.dueDates ?? []).map((d) => (
          <option key={d.date} value={d.date}>
            {dueDateOptionLabel(d)}
          </option>
        ))}
      </Select>
      <SegmentedControl ariaLabel="Situação" size="sm" value={filter} onChange={setFilter} options={FILTERS} />
      <div className="flex gap-2 sm:ml-auto">
        <Button variant="outline" size="toolbar" onClick={exportCsv} disabled={!r || r.items.length === 0}>
          <Download className="size-4" /> Exportar CSV
        </Button>
        <Button variant="outline" size="toolbar" onClick={exportPdf} loading={makingPdf} disabled={!r || r.items.length === 0}>
          {makingPdf ? null : <FileText className="size-4" />} PDF
        </Button>
      </div>
    </div>
  );

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;
  if (!r) {
    return (
      <div className="flex flex-col gap-5">
        {toolbar}
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
    );
  }
  if (r.items.length === 0) {
    return (
      <div className="flex flex-col gap-5">
        {toolbar}
        <Card className="p-5">
          <EmptyState title="Nenhum lançamento de cliente no período" />
        </Card>
      </div>
    );
  }

  const summary = clientTotalsSummary(r.items, today);
  const parts = monthParts(r.items, today);
  const rows = conferenciaRows(r.items, filter, sort, today);
  const oneMonth = from.slice(0, 7) === to.slice(0, 7);
  const totalLabel = dueDate ? `A receber em ${formatDateBR(dueDate)}` : oneMonth ? 'A receber no mês' : 'A receber no período';
  const clients = (n: number) => (n === 1 ? 'cliente' : 'clientes');

  return (
    <div className="flex flex-col gap-5">
      {toolbar}

      <MetricStrip
        cells={[
          {
            key: 'total',
            label: totalLabel,
            hero: true,
            value: formatMoney(summary.total),
            footer: <Count n={summary.clients}>{clients(summary.clients)}</Count>,
          },
          {
            key: 'received',
            label: 'Recebido',
            value: formatMoney(summary.received),
            footer: <Count n={`${summary.receivedClients} de ${summary.clients}`}>{clients(summary.clients)}</Count>,
          },
          {
            key: 'open',
            label: 'Em aberto',
            value: formatMoney(summary.open),
            footer: summary.openClients ? <Count n={summary.openClients}>{clients(summary.openClients)}</Count> : 'nenhum',
          },
          {
            key: 'overdue',
            label: 'Vencido',
            value: summary.overdue ? formatMoney(summary.overdue) : <span className="text-subtle">{formatMoney(0)}</span>,
            footer: summary.overdueSince ? (
              <span className="inline-flex items-center gap-1.5">
                <NegativeMark label="vencido" />
                <span>
                  <Count n={summary.overdueClients}>{clients(summary.overdueClients)}</Count> desde {formatDateBR(summary.overdueSince)}
                </span>
              </span>
            ) : (
              'nenhum'
            ),
          },
        ]}
      />

      <Card className={cn('overflow-hidden transition-opacity', report.isPlaceholderData && 'opacity-60')}>
        <div className="px-4 pt-5 sm:px-5">
          <CardHeader title="Clientes" />
          <MonthBar parts={parts} />
        </div>

        {rows.length === 0 ? (
          <EmptyState className="py-10" title={filter === 'open' ? 'Nenhum cliente em aberto' : 'Nenhum cliente recebido'} />
        ) : (
          <>
            <ClientsTable rows={rows} today={today} total={r.total} employeeCount={summary.employeeCount} filtered={filter !== 'all'} sort={sort} onSort={sortBy} />
            <MobileSort sort={sort} onChange={changeSort} />
            <ClientsList rows={rows} today={today} />
          </>
        )}
      </Card>
    </div>
  );
}

/** The month in four parts (received, overdue, due today, upcoming), each with its value and share. */
function MonthBar({ parts }: { parts: ReturnType<typeof monthParts> }) {
  const segments = [
    { key: 'received', label: 'Recebido', value: parts.received, color: SITUATION_COLOR.received },
    { key: 'overdue', label: 'Vencido', value: parts.overdue, color: SITUATION_COLOR.overdue },
    { key: 'today', label: 'Vence hoje', value: parts.dueToday, color: SITUATION_COLOR.today },
    { key: 'upcoming', label: 'A vencer', value: parts.upcoming, color: SITUATION_COLOR.upcoming },
  ];
  const shares = stackSegments(segments.map((s) => s.value));
  const shown = segments.map((s, i) => ({ ...s, pct: shares[i]!.pct })).filter((s) => s.value > 0);
  return (
    <div className="mt-4">
      <StackBar size="lg" segments={segments} />
      <ul className="mt-3 grid grid-cols-1 gap-x-10 gap-y-1.5 text-body-sm sm:flex sm:flex-wrap">
        {shown.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <Swatch color={s.color} />
            <span className="min-w-0 flex-1 truncate text-muted sm:flex-none">{s.label}</span>
            <span className="tabular font-semibold text-fg sm:ml-2">{formatMoney(s.value)}</span>
            <span className="tabular w-10 text-right text-muted sm:w-auto sm:text-left">{`${s.pct}%`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ClientName({ item }: { item: ClientTotalsItem }) {
  return (
    <>
      <span className="block truncate font-medium text-fg" title={item.client.name}>
        {item.client.name}
      </span>
      {item.document ? <span className="tabular block text-caption text-muted">{formatDocument(item.document)}</span> : null}
    </>
  );
}

function Employees({ value, count, total }: { value: number; count: number; total?: boolean }) {
  if (!value) return <span className="text-subtle">—</span>;
  return (
    <span className="block">
      <span className={cn('tabular block', total && 'font-semibold text-fg')}>{formatMoney(value)}</span>
      {count ? <span className="block text-caption font-normal text-muted">{pluralize(count, 'empregado', 'empregados')}</span> : null}
    </span>
  );
}

function ClientsTable({
  rows,
  today,
  total,
  employeeCount,
  filtered,
  sort,
  onSort,
}: {
  rows: ClientTotalsItem[];
  today: string;
  total: { fees: number; employees: number; others: number; total: number; received: number; open: number };
  employeeCount: number;
  filtered: boolean;
  sort: ClientTotalsSort;
  onSort: (field: ClientTotalsSortField) => void;
}) {
  // A filtered list totals what it shows; the whole list keeps the report's own total.
  const sum = (k: keyof typeof total) => (filtered ? rows.reduce((a, i) => a + i[k], 0) : total[k]);
  const employees = filtered ? rows.reduce((a, i) => a + i.employeeCount, 0) : employeeCount;
  const num = 'px-3 py-3 text-right align-middle';
  const head = (field: ClientTotalsSortField) => (
    <SortButton label={CLIENT_TOTALS_SORT_LABELS[field]} dir={sort.field === field ? sort.dir : null} onClick={() => onSort(field)} />
  );
  const ariaSort = (field: ClientTotalsSortField) => (sort.field === field ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined);
  return (
    <div className="mt-5 hidden overflow-x-auto px-5 pb-5 md:block">
      <table className="w-full min-w-[960px] text-body-sm">
        <thead className="text-caption text-muted">
          <tr className="border-b border-border">
            <th aria-sort={ariaSort('name')} className="py-3 pr-3 text-left font-medium">{head('name')}</th>
            <th aria-sort={ariaSort('due')} className="px-3 py-3 text-left font-medium">{head('due')}</th>
            {(['fees', 'employees', 'others', 'total', 'received', 'open'] as const).map((f) => (
              <th key={f} aria-sort={ariaSort(f)} className="px-3 py-3 text-right font-medium">
                {head(f)}
              </th>
            ))}
            <th aria-sort={ariaSort('situation')} className="py-3 pl-4 text-left font-medium">{head('situation')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((i) => (
            <tr key={i.client.id}>
              <td className="max-w-[300px] py-3 pr-3">
                <ClientName item={i} />
              </td>
              <td className="tabular px-3 py-3 whitespace-nowrap text-fg">{dueDatesLabel(i.dues.map((d) => d.date))}</td>
              <td className={num}>
                <Amount value={i.fees} />
              </td>
              <td className={num}>
                <Employees value={i.employees} count={i.employeeCount} />
              </td>
              <td className={num}>
                <Amount value={i.others} />
              </td>
              <td className={num}>
                <Amount value={i.total} strong />
              </td>
              <td className={num}>
                <Amount value={i.received} />
              </td>
              <td className={num}>
                <Amount value={i.open} strong />
              </td>
              <td className="py-3 pl-4">
                <SituationBadge situation={clientSituation(i.dues, today)} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-border-strong font-semibold text-fg">
          <tr>
            <td className="py-3 pr-3">Total</td>
            <td />
            <td className={num}>
              <Amount value={sum('fees')} strong />
            </td>
            <td className={num}>
              <Employees value={sum('employees')} count={employees} total />
            </td>
            <td className={num}>
              <Amount value={sum('others')} strong />
            </td>
            <td className={num}>
              <Amount value={sum('total')} strong />
            </td>
            <td className={num}>
              <Amount value={sum('received')} strong />
            </td>
            <td className={num}>
              <Amount value={sum('open')} strong />
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Phones (the list has no column heads): "Ordenar por" and the direction. */
function MobileSort({ sort, onChange }: { sort: ClientTotalsSort; onChange: (sort: ClientTotalsSort) => void }) {
  const asc = sort.dir === 'asc';
  return (
    <div className="mt-5 flex items-center gap-2 px-4 md:hidden">
      <Select
        size_="sm"
        aria-label="Ordenar por"
        value={sort.field}
        onChange={(e) => onChange({ field: e.target.value as ClientTotalsSortField, dir: 'asc' })}
        className="min-w-0 flex-1"
      >
        {CLIENT_TOTALS_SORT_FIELDS.map((f) => (
          <option key={f} value={f}>
            {`Ordenar por ${CLIENT_TOTALS_SORT_LABELS[f].toLowerCase()}`}
          </option>
        ))}
      </Select>
      <Button
        variant="outline"
        size="toolbar"
        onClick={() => onChange({ field: sort.field, dir: asc ? 'desc' : 'asc' })}
        aria-label={asc ? 'Crescente; inverter a ordem' : 'Decrescente; inverter a ordem'}
      >
        {asc ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
        {asc ? 'Crescente' : 'Decrescente'}
      </Button>
    </div>
  );
}

/** Phones: one block per client (name, due date and situation, then only the parts that are not zero). */
function ClientsList({ rows, today }: { rows: ClientTotalsItem[]; today: string }) {
  return (
    <ul className="mt-3 divide-y divide-border border-t border-border md:hidden">
      {rows.map((i) => {
        const lines: [string, ReactNode][] = [];
        if (i.fees) lines.push(['Honorários', formatMoney(i.fees)]);
        if (i.employees) lines.push([i.employeeCount ? `Empregados (${i.employeeCount})` : 'Empregados', formatMoney(i.employees)]);
        if (i.others) lines.push(['Outros', formatMoney(i.others)]);
        if (i.received && i.open) lines.push(['Recebido', formatMoney(i.received)]);
        if (i.open) lines.push(['Em aberto', <b key="o" className="font-semibold text-fg">{formatMoney(i.open)}</b>]);
        return (
          <li key={i.client.id} className="flex flex-col gap-2 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 text-body-sm">
                <ClientName item={i} />
              </div>
              <span className="tabular shrink-0 text-body-sm font-semibold text-fg">{formatMoney(i.total)}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
              <span className="tabular text-muted">Vencimento {dueDatesLabel(i.dues.map((d) => d.date))}</span>
              <SituationBadge situation={clientSituation(i.dues, today)} />
            </div>
            {lines.length > 1 || i.open ? (
              <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-caption">
                {lines.map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted">{label}</dt>
                    <dd className="tabular text-right text-fg">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
