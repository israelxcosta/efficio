import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Download, Plus, Receipt, Search, HandCoins, SlidersHorizontal, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mergeEmployeeCharges, type MergedRow } from '../merge-employees';
import { formatBRL, todayISO, type Transaction, type TransactionListResponse } from '@effinance/shared';
import { api, saveBlob } from '@/lib/api';
import { toastError } from '@/lib/notify';
import { transactionsCsv } from '../transactions-csv';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState, MiniStat, MiniStatGroup, PageHeader } from '@/components/ui/misc';
import { Field, Input } from '@/components/ui/input';
import { PeriodNavigator } from '@/components/ui/period-navigator';
import { useScreenPeriod } from '@/lib/active-month';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonRows } from '@/components/ui/skeleton';
import { PERIOD_MODE_LABELS, periodRange, type PeriodMode } from '@/lib/period';
import { useAccounts } from '@/features/accounts/api';
import { useCards } from '@/features/cards/api';
import { useCategories } from '@/features/categories/api';
import { useContactOptions } from '@/features/contacts/api';
import { contactOptions } from '@/features/contacts/contact-options';
import { useTransactions } from '../api';
import { useTransactionActions } from '../transaction-actions';
import { TransactionRow } from './transaction-row';
import { BulkSettleDialog, SelectionBar, settleable } from './bulk-settle';
import { Checkbox } from '@/components/ui/checkbox';
import { DensityToggle } from '@/components/ui/density-toggle';
import { useListDensity } from '@/lib/list-density';
import { WriteGate } from '@/features/auth/permissions';
import { BILLS_ORIGIN, listViewOf, queryStatusOf } from '../list-status';
import { Switch } from '@/components/ui/switch';

const PAGE_SIZE = 50;
/** Rows in one CSV export (the filters narrow it down). */
const EXPORT_LIMIT = 5000;
const PERIOD_MODES: PeriodMode[] = ['day', 'week', 'month', 'year'];

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

interface TransactionListPageProps {
  type: 'expense' | 'income';
  /** Extra header actions, shown before "Nova despesa/receita" (e.g. "Gerar honorários"). */
  actions?: ReactNode;
}

export function TransactionListPage({ type, actions: extraActions }: TransactionListPageProps) {
  const [params, setParams] = useSearchParams();
  const actions = useTransactionActions();
  const [density] = useListDensity();
  const isExpense = type === 'expense';

  const { view, showPaid } = listViewOf(params);
  const status = queryStatusOf(view, showPaid);
  const categoryId = params.get('categoria') ?? '';
  const contactId = params.get('contato') ?? '';
  // `origem` (older) is the account/card.
  const source = params.get('origem') ?? '';
  const page = Number(params.get('pagina') ?? '1') || 1;
  // Ordem da lista (14/12/2026): ?ordem=description_asc etc.; padrão, vencimento crescente.
  const sort: ListSort = (['description_asc', 'description_desc', 'date_asc', 'date_desc', 'amount_asc', 'amount_desc'] as const).find((v) => v === params.get('ordem')) ?? 'date_asc';
  const [searchInput, setSearchInput] = useState(params.get('busca') ?? '');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const search = useDebounced(searchInput.trim());

  function update(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    if (!('pagina' in patch)) next.delete('pagina');
    setParams(next, { replace: true });
  }
  const { period, setPeriod } = useScreenPeriod(params, update);
  function changeSort(field: SortField) {
    const next: ListSort = sort === `${field}_asc` ? `${field}_desc` : `${field}_asc`;
    update({ ordem: next === 'date_asc' ? null : next });
  }

  useEffect(() => {
    if ((params.get('busca') ?? '') !== search) update({ busca: search || null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const range = periodRange(period);
  const [sourceKind, sourceId] = source.split(':');
  const query = useMemo(
    () => ({
      type,
      status,
      // "Vencidos" shows everything overdue up to today, regardless of period.
      from: status === 'overdue' ? undefined : range.from,
      to: status === 'overdue' ? todayISO() : range.to,
      categoryId: categoryId || undefined,
      contactId: contactId || undefined,
      accountId: sourceKind === 'account' ? sourceId : undefined,
      creditCardId: sourceKind === 'card' ? sourceId : undefined,
      search: search || undefined,
      origin: BILLS_ORIGIN,
      page,
      pageSize: PAGE_SIZE,
      sort,
    }),
    [type, status, range.from, range.to, categoryId, contactId, sourceKind, sourceId, search, page, sort],
  );
  const list = useTransactions(query);
  // The totals of the period (paid included) stay on the cards while the list shows only what is open.
  const periodTotals = useTransactions({ ...query, status: 'all', page: 1, pageSize: 1, sort: 'date_asc' }, { enabled: status === 'pending' });
  const [exporting, setExporting] = useState(false);
  // Bulk selection ("Selecionar"): only rows a settlement can take; cleared when the list changes.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [settleRows, setSettleRows] = useState<Transaction[] | null>(null);
  const pageRows = list.data?.items ?? [];
  const selectableRows = pageRows.filter(settleable);
  const selectedRows = selectableRows.filter((t) => selected.has(t.id));
  useEffect(() => setSelected(new Set()), [query]);
  const toggleRow = (id: string, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** Every row of the current filters (all pages, up to EXPORT_LIMIT) as a CSV download. */
  async function exportCsv() {
    setExporting(true);
    try {
      const items: Transaction[] = [];
      for (let p = 1; items.length < EXPORT_LIMIT; p++) {
        const res = await api<TransactionListResponse>('/transactions', { query: { ...query, page: p, pageSize: 200 } as Record<string, string | number | undefined> });
        items.push(...res.items);
        if (items.length >= res.total || res.items.length === 0) break;
      }
      const name = `${isExpense ? 'contas-a-pagar' : 'contas-a-receber'}-${query.from ?? 'vencidas'}-a-${query.to ?? ''}.csv`;
      saveBlob(new Blob([transactionsCsv(items.slice(0, EXPORT_LIMIT))], { type: 'text/csv;charset=utf-8' }), name);
    } catch (error) {
      toastError(error);
    } finally {
      setExporting(false);
    }
  }

  const categories = useCategories({ type });
  const contacts = useContactOptions();
  const accounts = useAccounts();
  const cards = useCards();

  const summary = status === 'pending' ? periodTotals.data?.summary : list.data?.summary;
  const hasFilters = Boolean(categoryId || contactId || source || search);
  // Phones: the selects live in the "Filtros" panel; the button counts the ones in use.
  const panelCount = [categoryId, contactId, source].filter(Boolean).length;
  const clearFilters = () => {
    setSearchInput('');
    update({ categoria: null, contato: null, origem: null, busca: null });
  };
  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;

  const labels = isExpense
    ? { title: 'Contas a pagar', paid: 'Pago', paidPlural: 'Pagos', pending: 'A pagar', new: 'Nova despesa', empty: 'Nenhuma conta a pagar neste período' }
    : { title: 'Contas a receber', paid: 'Recebido', paidPlural: 'Recebidos', pending: 'A receber', new: 'Nova receita', empty: 'Nenhuma conta a receber neste período' };

  // The same selects inline (from `sm` up) and in the phone panel; `sm` = the compact inline size.
  const categorySelect = (sm: boolean) => (
    <Select size_={sm ? 'sm' : 'md'} value={categoryId} onChange={(e) => update({ categoria: e.target.value })} aria-label={sm ? 'Categoria' : undefined}>
      <option value="">Todas as categorias</option>
      <option value="none">Sem categoria</option>
      {(categories.data ?? []).map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </Select>
  );
  const contactSelect = (sm: boolean) => (
    <Select
      size_={sm ? 'sm' : 'md'}
      value={contactId}
      onChange={(e) => update({ contato: e.target.value })}
      aria-label={sm ? (type === 'income' ? 'Cliente' : 'Fornecedor') : undefined}
    >
      <option value="">{type === 'income' ? 'Todos os clientes' : 'Todos os fornecedores'}</option>
      {contactOptions(contacts.data?.items ?? [], { type, selected: contactId })}
    </Select>
  );
  const sourceSelect = (sm: boolean) => (
    <Select size_={sm ? 'sm' : 'md'} value={source} onChange={(e) => update({ origem: e.target.value })} aria-label={sm ? 'Conta ou cartão' : undefined}>
      <option value="">Todas as contas</option>
      <optgroup label="Contas">
        {(accounts.data ?? []).map((a) => (
          <option key={a.id} value={`account:${a.id}`}>
            {a.name}
          </option>
        ))}
      </optgroup>
      {isExpense ? (
        <optgroup label="Cartões">
          {(cards.data ?? []).map((c) => (
            <option key={c.id} value={`card:${c.id}`}>
              {c.name}
            </option>
          ))}
        </optgroup>
      ) : null}
    </Select>
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={labels.title}
        actions={
          <>
            <Button variant="outline" onClick={exportCsv} disabled={exporting || !list.data || list.data.total === 0}>
              <Download /> {exporting ? 'Exportando…' : 'Exportar CSV'}
            </Button>
            {extraActions}
            <WriteGate>
              <Button onClick={() => actions.openTransaction({ type })}>
                <Plus /> {labels.new}
              </Button>
            </WriteGate>
          </>
        }
      />

      <MiniStatGroup className="lg:grid-cols-4">
        {/* Ink for the totals (an amount to pay or receive is not a problem); red only for overdue > 0; zero is grey. */}
        <MiniStat label="Total no período" value={summary ? formatBRL(summary.total) : '—'} amount={summary?.total} hint={summary ? `${summary.count} lançamentos` : undefined} />
        <MiniStat label={labels.paid} value={summary ? formatBRL(summary.paid) : '—'} amount={summary?.paid} />
        <MiniStat label={labels.pending} value={summary ? formatBRL(summary.pending) : '—'} amount={summary?.pending} />
        <MiniStat
          label="Vencido"
          value={summary ? formatBRL(summary.overdue) : '—'}
          amount={summary?.overdue}
          tone="danger"
          hint={summary?.overdueCount ? `${summary.overdueCount} em atraso` : 'Nada em atraso'}
          solid
          action={status === 'overdue' ? undefined : 'Ver'}
          onClick={status === 'overdue' ? undefined : () => update({ status: 'overdue' })}
        />
      </MiniStatGroup>

      {/* Phones (spec app-screens §12): month + "Hoje", the status in one scrollable row, then search
          and "Filtros (N)" with the selects and the period type in a panel, so the list starts on the
          first screen. From `sm` up, everything stays inline. */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {status === 'overdue' ? (
            <p className="text-body-sm font-semibold text-danger">Todas as vencidas até hoje</p>
          ) : (
            <PeriodNavigator
              value={period}
              modes={PERIOD_MODES}
              onChange={setPeriod}
              className="max-sm:flex-nowrap"
              modesClassName="max-sm:hidden"
            />
          )}
          <div className="flex items-center gap-3 max-sm:w-full">
          <SegmentedControl
            ariaLabel="Status"
            value={view}
            onChange={(v) => update({ status: v === 'overdue' ? 'overdue' : null })}
            className="max-sm:flex max-sm:w-full max-sm:overflow-x-auto max-sm:[scrollbar-width:none] max-sm:[&>button]:h-10 max-sm:[&>button]:flex-[1_0_auto] max-sm:[&>button]:px-2.5"
            options={[
              { value: 'open', label: 'Em aberto' },
              { value: 'overdue', label: 'Vencidos' },
            ]}
          />
          {view === 'open' ? (
            <label className="flex shrink-0 items-center gap-2 text-caption font-medium text-muted">
              <Switch checked={showPaid} onCheckedChange={(on) => update({ pagos: on ? '1' : null, status: null })} aria-label={`Mostrar ${labels.paidPlural.toLowerCase()}`} />
              {labels.paidPlural}
            </label>
          ) : null}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Buscar descrição ou observação"
              className="h-9 rounded-[10px] pl-9 text-caption max-sm:h-10"
              aria-label="Buscar"
            />
          </div>
          <div className="contents max-sm:hidden">
            {categorySelect(true)}
            {contactSelect(true)}
            {sourceSelect(true)}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-10 sm:hidden"
            onClick={() => setFiltersOpen(true)}
            aria-label={panelCount ? `Filtros, ${panelCount} em uso` : 'Filtros'}
            aria-haspopup="dialog"
          >
            <SlidersHorizontal aria-hidden /> Filtros{panelCount ? ` (${panelCount})` : ''}
          </Button>
          {hasFilters ? (
            <Button variant="ghost" size="sm" className="max-sm:hidden" onClick={clearFilters}>
              <X /> Limpar
            </Button>
          ) : null}
        </div>
      </Card>

      <Sheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        title="Filtros"
        description={labels.title}
        footer={
          <>
            <Button variant="ghost" onClick={clearFilters}>
              Limpar
            </Button>
            <Button onClick={() => setFiltersOpen(false)}>
              {list.data ? `Ver ${list.data.total} ${list.data.total === 1 ? 'lançamento' : 'lançamentos'}` : 'Ver lançamentos'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {status !== 'overdue' ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-caption font-medium text-fg">Período</legend>
              <SegmentedControl
                ariaLabel="Tipo de período"
                value={period.mode}
                onChange={(mode) => setPeriod({ mode, anchor: period.anchor })}
                options={PERIOD_MODES.map((m) => ({ value: m, label: PERIOD_MODE_LABELS[m] }))}
                fullWidth
                className="[&>button]:h-10"
              />
            </fieldset>
          ) : null}
          <Field label="Categoria">{categorySelect(false)}</Field>
          <Field label={type === 'income' ? 'Cliente' : 'Fornecedor'}>{contactSelect(false)}</Field>
          <Field label="Conta ou cartão">{sourceSelect(false)}</Field>
        </div>
      </Sheet>

      {/* overflow-clip (not hidden) keeps the column header sticky while the page scrolls. */}
      <Card className="@container overflow-clip">
        <div className="sticky top-[72px] z-[2] hidden items-center gap-3 border-b border-border bg-surface/95 px-5.5 py-2.5 text-mini font-medium text-muted backdrop-blur @xl:flex">
          {selecting ? (
            <Checkbox
              className="-mr-2 -ml-2.5"
              aria-label="Selecionar todos os pendentes da página"
              checked={selectableRows.length > 0 && selectedRows.length === selectableRows.length}
              onCheckedChange={(on) => setSelected(on ? new Set(selectableRows.map((t) => t.id)) : new Set())}
            />
          ) : null}
          <span className="w-9">Status</span>
          <span className="flex flex-1 items-center gap-3">
            <SortButton label="Descrição" field="description" sort={sort} onSort={changeSort} />
            <WriteGate>
              <Button
                variant={selecting ? 'soft' : 'ghost'}
                size="xs"
                className="ml-auto"
                onClick={() => {
                  setSelecting((v) => !v);
                  setSelected(new Set());
                }}
              >
                {selecting ? 'Cancelar seleção' : 'Selecionar'}
              </Button>
            </WriteGate>
            <DensityToggle className="mr-2" />
          </span>
          <span className="hidden w-44 @3xl:block">Conta / Cartão</span>
          <span className="flex w-36 justify-end">
            <SortButton label="Vencimento" field="date" sort={sort} onSort={changeSort} />
          </span>
          <span className="flex w-32 justify-end">
            <SortButton label="Valor" field="amount" sort={sort} onSort={changeSort} />
          </span>
          <span className="w-8" />
        </div>
        <div className="p-1.5">
          {list.isPending ? (
            <SkeletonRows rows={6} className="p-3" />
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} className="m-3" />
          ) : list.data.items.length === 0 ? (
            <EmptyState
              className="m-3"
              icon={isExpense ? <Receipt /> : <HandCoins />}
              title={hasFilters || status !== 'all' ? 'Nenhum lançamento com esses filtros' : labels.empty}
              description={
                isExpense
                  ? 'Cadastre aluguel, assinaturas, boletos e parcelas para prever o mês com precisão.'
                  : 'Cadastre salário, aluguéis recebidos e outras entradas recorrentes.'
              }
              action={
                <WriteGate>
                  <Button variant="outline" onClick={() => actions.openTransaction({ type })}>
                    {labels.new}
                  </Button>
                </WriteGate>
              }
            />
          ) : (
            <div data-density={density} className={list.isPlaceholderData ? 'opacity-60 transition-opacity' : undefined}>
              {(type === 'income' ? mergeEmployeeCharges(list.data.items) : list.data.items.map((tx) => ({ tx }) as MergedRow)).map(({ tx, employees }) => {
                const shown = employees ? tx.amount + employees.amount : undefined;
                return selecting ? (
                  <div key={tx.id} className="flex items-center gap-1 pl-2">
                    <Checkbox
                      aria-label={`Selecionar ${tx.description}`}
                      checked={selected.has(tx.id)}
                      disabled={!settleable(tx)}
                      onCheckedChange={(on) => toggleRow(tx.id, on)}
                    />
                    <div className="min-w-0 flex-1">
                      <TransactionRow tx={tx} amount={shown} employees={employees} neutralAmount />
                    </div>
                  </div>
                ) : (
                  <TransactionRow key={tx.id} tx={tx} amount={shown} employees={employees} neutralAmount />
                );
              })}
            </div>
          )}
        </div>
        {selecting ? (
          <SelectionBar
            count={selectedRows.length}
            total={selectedRows.reduce((a, t) => a + t.amount, 0)}
            income={!isExpense}
            onSettle={() => setSettleRows(selectedRows)}
            onClear={() => setSelected(new Set())}
          />
        ) : null}
        <BulkSettleDialog
          rows={settleRows}
          income={!isExpense}
          onClose={() => setSettleRows(null)}
          onDone={() => {
            setSettleRows(null);
            setSelected(new Set());
          }}
        />
        {list.data && list.data.total > PAGE_SIZE ? (
          <div className="flex items-center justify-between border-t border-border px-4 py-3 text-body-sm text-muted">
            <span>
              Página {page} de {totalPages} · {list.data.total} lançamentos
            </span>
            <div className="flex gap-1">
              <Button variant="outline" size="icon-sm" disabled={page <= 1} onClick={() => update({ pagina: String(page - 1) })} aria-label="Página anterior">
                <ChevronLeft />
              </Button>
              <Button variant="outline" size="icon-sm" disabled={page >= totalPages} onClick={() => update({ pagina: String(page + 1) })} aria-label="Próxima página">
                <ChevronRight />
              </Button>
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
}

type SortField = 'description' | 'date' | 'amount';
type ListSort = `${SortField}_${'asc' | 'desc'}`;

/** Header with ↑/↓ (14/12/2026): click sorts by the column; again, the other way. */
function SortButton({ label, field, sort, onSort }: { label: string; field: SortField; sort: ListSort; onSort: (field: SortField) => void }) {
  const active = sort.startsWith(`${field}_`);
  const Icon = !active ? ArrowUpDown : sort.endsWith('_asc') ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(field)}
      className={cn('inline-flex items-center gap-1 rounded hover:text-fg', active && 'text-fg')}
      aria-label={`Ordenar por ${label.toLowerCase()}`}
      aria-sort={undefined}
    >
      {label}
      <Icon className={cn('size-3', !active && 'opacity-50')} aria-hidden />
    </button>
  );
}
