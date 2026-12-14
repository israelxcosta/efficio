import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { CalendarDays, ClipboardCheck, Copy, Ellipsis, ExternalLink, Eye, Pencil, Power, Repeat, Search, SearchX, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  RECURRENCE_FREQUENCY_LABELS,
  RECURRENCE_PERIOD_LABELS,
  TAX_REGIME_LABELS,
  TAX_REGIMES,
  todayISO,
  type RecurrencePeriod,
  type RecurringTask,
  type RegimeGroupRegime,
  type TaskOptionsResponse,
  type TaxRegime,
} from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { useClientGroups } from '@/features/client-groups/api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CategoryIcon } from '@/components/ui/category-icon';
import { ConfirmDialog } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/input';
import { AvatarStack, MemberAvatar } from '@/components/ui/member-avatar';
import { ErrorState, PageHeader } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonRows } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { ADMIN_ONLY_REASON, usePermissions, WriteGate } from '@/features/auth/permissions';
import { ApiRequestError } from '@/lib/api';
import { toastError } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { recurringInputOf, useDeleteRecurring, useRecurringTask, useRecurringTasks, useSaveRecurring, useTaskOptions, useUpdateTask } from '../api';
import { repeatShortText } from '../repeat-rules';
import { useTaskSheetLinks } from '../task-links';
import { shortName } from '../due';
import { recurringActions } from '../actions';
import { competenceName } from '../occurrence';
import {
  appliesToItems,
  appliesToText,
  distributionTip,
  dueRuleText,
  endedLabel,
  parseRecurringFilters,
  recurringFilterCount,
  toRecurringQuery,
  writeRecurringFilters,
  type RecurringFilters,
  recurringDeadlineText,
} from '../recurring-rules';
import { NeutralIcon } from '../components/neutral-icon';
import { MemberPicker } from '../components/pickers';
import { EndRecurringDialog, RecurringTaskSheet } from '../components/recurring-sheet';
import { RegimeGroupsView } from '../components/regime-groups-view';
import { TasksHub } from '../components/tasks-hub';
import { parseRecurringView, writeRecurringView } from '../regime-groups-logic';

const CALENDAR_HREF = '/tarefas?escopo=todas&tipo=recorrentes&visao=calendario';

/** Tarefas recorrentes (spec §10): the office's obligations, who does them and how the month is going. */
export default function RecurringTasksPage() {
  const [params, setParams] = useSearchParams();
  const options = useTaskOptions();
  const today = options.data?.today ?? todayISO();
  const month = today.slice(0, 7);
  const filters = parseRecurringFilters(params);
  const view = parseRecurringView(params);
  const list = useRecurringTasks(toRecurringQuery(filters, month));
  const { can, canManage, subscriptionReason } = usePermissions();
  // Texts and the registry follow `registry`; deleting a recurring task, `deleteRegistry`.
  const isAdmin = can('registry');
  const [ending, setEnding] = useState<RecurringTask | null>(null);
  const [reactivating, setReactivating] = useState<RecurringTask | null>(null);
  const [deleting, setDeleting] = useState<RecurringTask | null>(null);
  const [duplicating, setDuplicating] = useState<RecurringTask | null>(null);
  const [stopping, setStopping] = useState<RecurringTask | null>(null);
  // "Incluir tarefa › Nova tarefa recorrente" of a regime group: the registry opens with the regime.
  const [newInRegime, setNewInRegime] = useState<RegimeGroupRegime | null>(null);
  const { openTask } = useTaskSheetLinks();
  const updateTask = useUpdateTask();
  const save = useSaveRecurring();
  const remove = useDeleteRecurring();
  const data = list.data;
  const count = recurringFilterCount(filters);
  // The registry open from the URL: from the list when there, else fetched (a link from elsewhere).
  const openId = filters.open && filters.open !== 'nova' ? filters.open : null;
  const fromList = data?.items.find((r) => r.id === openId);
  const fetched = useRecurringTask(openId && !fromList ? openId : null, month);
  const candidate = fromList ?? fetched.data ?? null;
  // A repetition is edited in its task (spec §10.6): `?recorrente=<id>` of one opens the task instead.
  const openRecurring = candidate?.origin === 'task' ? null : candidate;
  useEffect(() => {
    if (candidate?.origin !== 'task') return;
    if (candidate.nextTaskId) openTask(candidate.nextTaskId);
    else update({ open: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate?.id, candidate?.origin]);

  function update(patch: Partial<RecurringFilters>) {
    setParams(writeRecurringFilters(params, patch), { replace: true });
  }

  const monthName = competenceName(month).split(' ')[0];
  // Revision 4: the permission note left the top (it lives in the read-only registry's footer).
  const description = data
    ? `${data.summary.active} ${data.summary.active === 1 ? 'ativa' : 'ativas'} · ${monthName}: ${data.summary.occurrences.done} de ${data.summary.occurrences.total - data.summary.occurrences.canceled} concluídas`
    : undefined;

  const emptyAll = data && data.items.length === 0 && count === 0 && data.summary.active + data.summary.ended === 0;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={view.view === 'regimes' ? 'Grupos por regime' : 'Tarefas recorrentes'}
        description={description}
        actions={<TasksHub />}
        actionsClassName="max-sm:w-full"
      />

      {view.view === 'regimes' ? (
        <RegimeGroupsView
          regime={view.regime}
          onRegime={(r) => setParams(writeRecurringView(params, { view: 'regimes', regime: r }), { replace: true })}
          onOpenRecurring={(id) => update({ open: id })}
          onNewRecurring={setNewInRegime}
        />
      ) : (
        <>
          {emptyAll ? null : (
            <RecurringFiltersBar filters={filters} options={options.data} counts={data?.summary} onChange={update} />
          )}

          <Card className="@container overflow-hidden">
            {emptyAll ? null : (
              <div className="hidden items-center gap-3 border-b border-border px-5.5 py-2.5 text-mini font-medium text-muted @xl:flex">
                <span className="w-10" aria-hidden />
                <span className="flex-1">Tarefa recorrente</span>
                <span className="hidden w-32 @3xl:block">Departamento</span>
                <span className="hidden w-44 @4xl:block">Aplica-se a</span>
                <span className="hidden w-36 @2xl:block">Responsáveis</span>
                <span className="w-40">{monthName!.charAt(0).toUpperCase() + monthName!.slice(1)}</span>
                <span className="w-52 text-right">Prazo</span>
                <span className="w-8" aria-hidden />
              </div>
            )}
            <div className="p-1.5">
              {list.isPending ? (
                <SkeletonRows rows={6} className="p-3" />
              ) : list.isError && !data ? (
                <ErrorState error={list.error} onRetry={() => list.refetch()} className="m-3" />
              ) : data!.items.length === 0 ? (
                emptyAll ? (
                  <EmptyState
                    className="m-3"
                    icon={<Repeat />}
                    title="Nenhuma tarefa recorrente"
                    description={`${isAdmin ? 'Cadastre' : 'Os administradores cadastram'} as obrigações que se repetem (DAS, DCTFWeb, folha), o departamento que cuida delas e a quais clientes se aplicam. Elas aparecem na auditoria mensal e nas tarefas de cada responsável.`}
                    action={
                      <WriteGate scope="admin">
                        <Button variant="outline" onClick={() => update({ open: 'nova' })}>
                          Nova tarefa recorrente
                        </Button>
                      </WriteGate>
                    }
                  />
                ) : count > 0 ? (
                  <EmptyState
                    className="m-3"
                    icon={<SearchX />}
                    title="Nenhuma tarefa recorrente com esses filtros"
                    action={
                      <Button variant="outline" onClick={() => update({ search: '', period: '', department: '', assignee: '', regime: '', group: '', kind: '' })}>
                        Limpar filtros
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState className="m-3" icon={<Repeat />} title={filters.status === 'ended' ? 'Nenhuma tarefa recorrente encerrada.' : 'Nenhuma tarefa recorrente ativa.'} />
                )
              ) : (
                <ul className={cn(list.isPlaceholderData && 'opacity-60 transition-opacity')}>
                  {data!.items.map((r) => (
                    <li key={r.id}>
                      {r.origin === 'task' ? (
                        <RepetitionRow recurring={r} monthName={monthName!} onOpen={() => r.nextTaskId && openTask(r.nextTaskId)} onStop={() => setStopping(r)} />
                      ) : (
                      <RecurringRow
                        recurring={r}
                        monthName={monthName!}
                        canEdit={canManage}
                        canDelete={can('deleteRegistry')}
                        onOpen={() => update({ open: r.id })}
                        onDuplicate={() => setDuplicating(r)}
                        onEnd={() => setEnding(r)}
                        onReactivate={() => setReactivating(r)}
                        onDelete={() => setDeleting(r)}
                      />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </>
      )}

      <RecurringTaskSheet
        open={Boolean(filters.open) || duplicating !== null || newInRegime !== null}
        onOpenChange={(o) => {
          if (o) return;
          setDuplicating(null);
          setNewInRegime(null);
          if (filters.open) update({ open: '' });
        }}
        recurring={duplicating ?? (filters.open === 'nova' || newInRegime ? null : openRecurring)}
        initialRegimes={newInRegime ? [newInRegime] : undefined}
        duplicate={duplicating !== null}
        loading={Boolean(openId) && !openRecurring && !duplicating}
        options={options.data}
        canEdit={canManage}
        readOnlyReason={(isAdmin && subscriptionReason) || ADMIN_ONLY_REASON}
      />
      <EndRecurringDialog recurring={ending} current={month} onOpenChange={(o) => !o && setEnding(null)} />
      <ConfirmDialog
        open={stopping !== null}
        onOpenChange={(o) => !o && setStopping(null)}
        title={`Parar de repetir “${stopping?.name ?? ''}”?`}
        description="Esta tarefa continua. As próximas não serão criadas."
        confirmLabel="Parar de repetir"
        loading={updateTask.isPending}
        onConfirm={async () => {
          if (!stopping?.nextTaskId) return;
          try {
            await updateTask.mutateAsync({ id: stopping.nextTaskId, patch: { recurrence: null } });
            toast.success('Não repete mais.');
            setStopping(null);
          } catch (error) {
            toastError(error);
          }
        }}
      />
      <ConfirmDialog
        open={reactivating !== null}
        onOpenChange={(o) => !o && setReactivating(null)}
        tone="primary"
        title={`Reativar “${reactivating?.name ?? ''}”?`}
        description={`Ela volta a gerar tarefas a partir de ${competenceName(month)}.`}
        confirmLabel="Reativar"
        loading={save.isPending}
        onConfirm={async () => {
          if (!reactivating) return;
          try {
            await save.mutateAsync({ id: reactivating.id, input: recurringInputOf(reactivating, { endCompetence: null }) });
            toast.success(`${reactivating.name} reativada.`);
            setReactivating(null);
          } catch (error) {
            toastError(error);
          }
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Excluir “${deleting?.name ?? ''}”?`}
        description="Ela ainda não gerou tarefas. Esta ação não pode ser desfeita."
        confirmLabel="Excluir tarefa recorrente"
        loading={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
            toast.success('Tarefa recorrente excluída.');
            setDeleting(null);
          } catch (error) {
            if (error instanceof ApiRequestError && error.status === 409) toast.error('Esta tarefa recorrente já gerou tarefas. Encerre em vez de excluir.');
            else toastError(error);
          }
        }}
      />
    </div>
  );
}

function RecurringFiltersBar({
  filters,
  options,
  counts,
  onChange,
}: {
  filters: RecurringFilters;
  options: TaskOptionsResponse | undefined;
  counts: { active: number; ended: number; byOrigin?: Record<'registry' | 'task', number> } | undefined;
  onChange: (patch: Partial<RecurringFilters>) => void;
}) {
  // Tipo appears when there are both origins (or one is already chosen).
  const showKind = Boolean(filters.kind) || Boolean(counts?.byOrigin && counts.byOrigin.task > 0 && counts.byOrigin.registry > 0);
  const groups = useClientGroups().data?.data;
  const [search, setSearch] = useState(filters.search);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      if (search.trim() !== filters.search) onChange({ search });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  useEffect(() => {
    if (!filters.search) setSearch('');
  }, [filters.search]);
  const count = recurringFilterCount(filters);
  const clear = () => {
    setSearch('');
    onChange({ search: '', period: '', department: '', assignee: '', regime: '', group: '', kind: '' });
  };
  const kindSelect = (sm: boolean) => (
    <Select size_={sm ? 'sm' : 'md'} aria-label="Tipo" value={filters.kind} onChange={(e) => onChange({ kind: e.target.value as RecurringFilters['kind'] })}>
      <option value="">Todos os tipos</option>
      <option value="obligations">Obrigações</option>
      <option value="repetitions">Repetições</option>
    </Select>
  );
  const status = (
    <SegmentedControl<'active' | 'ended'>
      size="sm"
      ariaLabel="Situação"
      value={filters.status}
      onChange={(s) => onChange({ status: s })}
      options={[
        { value: 'active', label: `Ativas${counts ? ` (${counts.active})` : ''}` },
        { value: 'ended', label: `Encerradas${counts ? ` (${counts.ended})` : ''}` },
      ]}
    />
  );
  const periodSelect = (sm: boolean) => (
    <Select size_={sm ? 'sm' : 'md'} aria-label="Periodicidade" value={filters.period} onChange={(e) => onChange({ period: e.target.value as RecurrencePeriod | '' })}>
      <option value="">Todas as periodicidades</option>
      {(Object.keys(RECURRENCE_PERIOD_LABELS) as RecurrencePeriod[]).map((p) => (
        <option key={p} value={p}>
          {RECURRENCE_PERIOD_LABELS[p]}
        </option>
      ))}
    </Select>
  );
  const departmentSelect = (sm: boolean) => (
    <Select size_={sm ? 'sm' : 'md'} aria-label="Departamento" value={filters.department} onChange={(e) => onChange({ department: e.target.value })}>
      <option value="">Todos os departamentos</option>
      {(options?.departments ?? []).map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </Select>
  );
  const assigneePicker = (sm: boolean) => (
    <MemberPicker
      size_={sm ? 'sm' : 'md'}
      value={filters.assignee}
      onChange={(assignee) => onChange({ assignee })}
      members={options?.members ?? []}
      allowAll
      meFirst
      aria-label="Responsável"
    />
  );
  // Groups and regimes in one select, each with its tag after the name (owner, 14/12/2026).
  const regimeSelect = (sm: boolean) => (
    <Select
      size_={sm ? 'sm' : 'md'}
      aria-label="Regime ou grupo"
      value={filters.group ? `grupo:${filters.group}` : filters.regime}
      onChange={(e) => {
        const v = e.target.value;
        onChange(v.startsWith('grupo:') ? { group: v.slice(6), regime: '' } : { regime: v as TaxRegime | '', group: '' });
      }}
    >
      <option value="">Todos os regimes e grupos</option>
      {(groups ?? []).map((g) => (
        <option key={g.id} value={`grupo:${g.id}`}>
          {g.name} (grupo)
        </option>
      ))}
      {TAX_REGIMES.map((r) => (
        <option key={r} value={r}>
          {TAX_REGIME_LABELS[r]} (regime)
        </option>
      ))}
    </Select>
  );
  return (
    <Card className="p-4">
      <div
        className={cn(
          'hidden gap-2 sm:grid sm:grid-cols-2 lg:grid-cols-3',
          showKind ? 'xl:grid-cols-[minmax(0,1.4fr)_repeat(5,minmax(0,1fr))_auto_auto]' : 'xl:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))_auto_auto]',
        )}
      >
        <div className="relative sm:col-span-2 lg:col-span-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar tarefa recorrente" aria-label="Buscar tarefa recorrente" className="h-9 rounded-[10px] pl-9 text-caption" />
        </div>
        {periodSelect(true)}
        {departmentSelect(true)}
        {assigneePicker(true)}
        {regimeSelect(true)}
        {showKind ? kindSelect(true) : null}
        <div className="flex items-center">{status}</div>
        {count > 0 ? (
          <Button variant="ghost" size="sm" className="h-9" onClick={clear}>
            <X /> Limpar
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 sm:hidden">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar" aria-label="Buscar tarefa recorrente" className="h-9 rounded-[10px] pl-9 text-caption" />
          </div>
          <Button variant="outline" size="sm" className="h-9" onClick={() => setSheet(true)}>
            <SlidersHorizontal /> Filtros{count - (filters.search ? 1 : 0) > 0 ? ` (${count - (filters.search ? 1 : 0)})` : ''}
          </Button>
        </div>
        {status}
      </div>
      <Sheet
        open={sheet}
        onOpenChange={setSheet}
        title="Filtros"
        footer={
          <>
            <Button variant="ghost" onClick={clear}>
              Limpar
            </Button>
            <Button onClick={() => setSheet(false)}>Ver tarefas recorrentes</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="Periodicidade">{periodSelect(false)}</Field>
          <Field label="Departamento">{departmentSelect(false)}</Field>
          <Field label="Responsável">{assigneePicker(false)}</Field>
          <Field label="Regime ou grupo">{regimeSelect(false)}</Field>
          {showKind ? <Field label="Tipo">{kindSelect(false)}</Field> : null}
        </div>
      </Sheet>
    </Card>
  );
}

interface RecurringRowProps {
  recurring: RecurringTask;
  monthName: string;
  canEdit: boolean;
  canDelete: boolean;
  onOpen: () => void;
  onDuplicate: () => void;
  onEnd: () => void;
  onReactivate: () => void;
  onDelete: () => void;
}

/** A recurring task (spec §10.2): rule, department, who it applies to, responsibles, month, deadlines. */
/** "Empresas com empregados [grupo]" · "Simples Nacional [regime]" · 23 clientes (owner, 14/12/2026). */
function AppliesTo({ recurring: r }: { recurring: RecurringTask }) {
  const items = appliesToItems(r);
  if (items.length === 0) {
    return <span className="line-clamp-2 block text-body-sm leading-snug text-fg">{appliesToText(r)}</span>;
  }
  const shown = items.slice(0, 2);
  const more = items.length - shown.length + r.clientIds.length;
  return (
    <span className="block text-body-sm leading-snug text-fg" title={appliesToText(r)}>
      {shown.map((i) => (
        <span key={`${i.kind}:${i.label}`} className="flex min-w-0 items-center gap-1">
          <span className="truncate">{i.label}</span>
          <Badge tone="neutral">{i.kind}</Badge>
        </span>
      ))}
      <span className="block truncate text-mini text-muted">
        {more > 0 ? `e mais ${more} · ` : ''}
        {r.clientCount} {r.clientCount === 1 ? 'cliente' : 'clientes'}
      </span>
    </span>
  );
}

function RecurringRow({ recurring: r, monthName, canEdit, canDelete, onOpen, onDuplicate, onEnd, onReactivate, onDelete }: RecurringRowProps) {
  const navigate = useNavigate();
  const m = r.month;
  const live = m.total - m.canceled;
  const names = r.distribution.filter((d) => d.assignee).map((d) => d.assignee!.name);
  const subtitle = [
    !r.active && r.endCompetence ? null : r.startCompetence > m.competence ? `Começa em ${competenceName(r.startCompetence)}` : null,
    r.active && r.endCompetence ? `Encerra em ${competenceName(r.endCompetence)}` : null,
  ].filter(Boolean);
  const head = [r.department.name, r.category?.name].filter(Boolean).join(' · ');
  const actions = recurringActions(r, { canEdit, canDelete });
  const deadline = recurringDeadlineText(r);

  return (
    <div className="@container">
      <div className="group flex items-center gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-surface-muted @lg:px-4">
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left">
          {r.category ? <CategoryIcon icon={r.category.icon} color={r.category.color} /> : <NeutralIcon icon={Repeat} />}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn('min-w-0 truncate text-body-sm font-semibold', r.active ? 'text-fg' : 'text-muted')}>{r.name}</span>
              {r.period !== 'monthly' ? <Badge tone="neutral">{RECURRENCE_FREQUENCY_LABELS[r.period]}</Badge> : null}
              {!r.active && r.endCompetence ? <Badge tone="neutral">{endedLabel(r.endCompetence)}</Badge> : null}
            </span>
            <span className="mt-0.5 block truncate text-mini text-muted">
              <span className="@3xl:hidden">{head}</span>
              <span className="hidden @3xl:inline">{subtitle.length ? subtitle.join(' · ') : (r.description ?? r.category?.name ?? '')}</span>
              {subtitle.length ? <span className="@3xl:hidden">{head ? ' · ' : ''}{subtitle.join(' · ')}</span> : null}
            </span>
            <span className="mt-0.5 block truncate text-mini text-muted @xl:hidden">
              {m.occurs ? `${m.done} de ${live}` : `Não ocorre em ${monthName}`} · {dueRuleText(r)}
              {r.targetDaysBefore ? `, meta ${r.targetDaysBefore} ${r.targetDaysBefore === 1 ? 'dia' : 'dias'} antes` : ''}
            </span>
          </span>
        </button>
        <div className="hidden w-32 min-w-0 @3xl:block">
          <span className="block truncate text-body-sm text-fg">{r.department.name}</span>
        </div>
        <div className="hidden w-44 min-w-0 @4xl:block">
          <AppliesTo recurring={r} />
        </div>
        <div className="hidden w-36 min-w-0 @2xl:block">
          {/* The default responsible is required (migration 0024). */}
          <Tooltip content={distributionTip(r) || `Padrão: ${r.assignee.name}`}>
            <span className="inline-flex" tabIndex={-1}>
              {names.length ? <AvatarStack names={names} max={3} /> : <MemberAvatar name={r.assignee.name} userId={r.assignee.id} />}
            </span>
          </Tooltip>
          <span className="mt-0.5 block truncate text-mini text-muted">Padrão: {shortName(r.assignee.name)}</span>
        </div>
        <div className="hidden w-40 @xl:block">
          {m.occurs && live > 0 ? (
            <>
              <span className="tabular text-caption font-medium text-fg">
                {m.done} de {live}
              </span>
              {m.overdue > 0 ? <span className="text-mini text-danger"> · {m.overdue} {m.overdue === 1 ? 'atrasada' : 'atrasadas'}</span> : null}
              <span className="mt-1 block h-1.5 w-28 overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
                <span className="block h-full rounded-full bg-data" style={{ width: `${(m.done / live) * 100}%` }} />
              </span>
            </>
          ) : (
            <span className="text-mini text-subtle">{m.occurs ? 'Nenhum cliente' : `Não ocorre em ${monthName}`}</span>
          )}
        </div>
        <div className="hidden w-52 text-right @xl:block">
          <p className="tabular text-caption font-medium text-fg">{deadline.line1}</p>
          <p className="line-clamp-2 text-mini text-muted">{deadline.line2}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted opacity-70 transition-[background-color,color,opacity] hover:bg-bg-subtle hover:text-fg group-hover:opacity-100 pointer-coarse:opacity-100"
              aria-label={`Ações de ${r.name}`}
            >
              <Ellipsis className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem icon={actions.includes('edit') ? <Pencil /> : <Eye />} onSelect={onOpen}>
              {actions.includes('edit') ? 'Editar' : 'Ver'}
            </DropdownMenuItem>
            <DropdownMenuItem icon={<ClipboardCheck />} onSelect={() => navigate(`/tarefas/auditoria?visao=tarefa&recorrente=${r.id}`)}>
              Ver na auditoria
            </DropdownMenuItem>
            <DropdownMenuItem icon={<CalendarDays />} onSelect={() => navigate(CALENDAR_HREF)}>
              Ver no calendário
            </DropdownMenuItem>
            {actions.includes('duplicate') ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem icon={<Copy />} onSelect={onDuplicate}>
                  Duplicar
                </DropdownMenuItem>
              </>
            ) : null}
            {actions.includes('end') ? (
              <DropdownMenuItem icon={<Power />} onSelect={onEnd}>
                Encerrar…
              </DropdownMenuItem>
            ) : null}
            {actions.includes('reactivate') ? (
              <DropdownMenuItem icon={<Repeat />} onSelect={onReactivate}>
                Reativar
              </DropdownMenuItem>
            ) : null}
            {actions.includes('delete') ? (
              <DropdownMenuItem icon={<Trash2 />} tone="danger" onSelect={onDelete}>
                Excluir
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/**
 * A repetition (origin task, spec §10.2): the same skeleton as an obligation; the rule in the subtitle,
 * its client (or Interna), its responsible, the month's occurrences and the rule as the Prazo. The click
 * opens the next open occurrence, where the repetition is edited.
 */
function RepetitionRow({ recurring: r, monthName, onOpen, onStop }: { recurring: RecurringTask; monthName: string; onOpen: () => void; onStop: () => void }) {
  const navigate = useNavigate();
  const m = r.month;
  const live = m.total - m.canceled;
  const deadline = recurringDeadlineText(r);
  const rule = r.recurrence ? repeatShortText(r.recurrence) : '';
  const client = r.client?.name ?? 'Interna';
  return (
    <div className="@container">
      <div className="group flex items-center gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-surface-muted @lg:px-4">
        <button type="button" onClick={onOpen} disabled={!r.nextTaskId} className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left">
          {r.category ? <CategoryIcon icon={r.category.icon} color={r.category.color} /> : <NeutralIcon icon={Repeat} />}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn('min-w-0 truncate text-body-sm font-semibold', r.active ? 'text-fg' : 'text-muted')}>{r.name}</span>
            </span>
            <span className="mt-0.5 block truncate text-mini text-muted">
              <Repeat className="mr-1 inline size-3 align-[-2px]" aria-hidden />
              {rule}
              <span className="@4xl:hidden"> · {client}</span>
            </span>
            <span className="mt-0.5 block truncate text-mini text-muted @xl:hidden">
              {m.occurs ? `${m.done} de ${live}` : `Não ocorre em ${monthName}`} · {deadline.line1}
            </span>
          </span>
        </button>
        <div className="hidden w-32 min-w-0 @3xl:block">
          <span className="block truncate text-body-sm text-fg">{r.department.name}</span>
        </div>
        <div className="hidden w-44 min-w-0 @4xl:block">
          <span className={cn('block truncate text-body-sm', r.client ? 'text-fg' : 'text-subtle')}>{client}</span>
        </div>
        <div className="hidden w-36 min-w-0 items-center gap-2 @2xl:flex">
          <MemberAvatar name={r.assignee.name} userId={r.assignee.id} />
          <span className="truncate text-body-sm text-fg">{shortName(r.assignee.name)}</span>
        </div>
        <div className="hidden w-40 @xl:block">
          {m.occurs && live > 0 ? (
            <>
              <span className="tabular text-caption font-medium text-fg">
                {m.done} de {live}
              </span>
              {m.overdue > 0 ? <span className="text-mini text-danger"> · {m.overdue} {m.overdue === 1 ? 'atrasada' : 'atrasadas'}</span> : null}
              <span className="mt-1 block h-1.5 w-28 overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
                <span className="block h-full rounded-full bg-data" style={{ width: `${(m.done / live) * 100}%` }} />
              </span>
            </>
          ) : (
            <span className="text-mini text-subtle">{`Não ocorre em ${monthName}`}</span>
          )}
        </div>
        <div className="hidden w-52 text-right @xl:block">
          <p className="tabular text-caption font-medium text-fg">{deadline.line1}</p>
          {deadline.line2 ? <p className="line-clamp-2 text-mini text-muted">{deadline.line2}</p> : null}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted opacity-70 transition-[background-color,color,opacity] hover:bg-bg-subtle hover:text-fg group-hover:opacity-100 pointer-coarse:opacity-100"
              aria-label={`Ações de ${r.name}`}
            >
              <Ellipsis className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem icon={<ExternalLink />} disabled={!r.nextTaskId} onSelect={onOpen}>
              Abrir tarefa
            </DropdownMenuItem>
            <DropdownMenuItem icon={<CalendarDays />} onSelect={() => navigate(CALENDAR_HREF)}>
              Ver no calendário
            </DropdownMenuItem>
            {r.recurrence?.canEdit && r.active && r.nextTaskId ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem icon={<Power />} onSelect={onStop}>
                  Parar de repetir
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
