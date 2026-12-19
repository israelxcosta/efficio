import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useAuth } from '@/features/auth/auth-context';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { ChevronDown, CircleCheck, Copy, Ellipsis, Link2, ListChecks, Mail, MessageCircle, Pencil, Plus, RotateCcw, Send, Trash2, X, CircleX } from 'lucide-react';
import { formatDateBR, isoDateSchema, type DeliveryChannel, type OpenTaskStatus, type TaskLockedField } from '@effinance/shared';
import { toast } from 'sonner';
import {
  daysOverdue,
  isOpenTaskStatus,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  TASK_DEPARTMENT_REQUIRED_MESSAGE,
  taskInputSchema,
  todayISO,
  type ISODate,
  type TaskComment,
  type TaskDetail,
  type TaskInput,
  type TaskOptionsResponse,
  type TaskPriority,
  type TaskStatus,
  type TaskUpdateInput,
} from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/dialog';
import { DeliveryDialog } from '@/features/deliveries/components/delivery-dialog';
import { DeliveryHistory } from '@/features/deliveries/components/delivery-history';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Textarea } from '@/components/ui/input';
import { MemberAvatar } from '@/components/ui/member-avatar';
import { ErrorState } from '@/components/ui/misc';
import { ProgressBar } from '@/components/ui/progress-bar';
import { Select } from '@/components/ui/select';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { usePermissions, WriteGate } from '@/features/auth/permissions';
import { ApiRequestError, errorMessage } from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { toastError } from '@/lib/notify';
import { qk } from '@/lib/query-keys';
import { isUuid } from '@/lib/safe-url';
import { cn } from '@/lib/utils';
import {
  useAddComment,
  useAddSubtask,
  useCreateTask,
  useDeleteComment,
  useDeleteSubtask,
  useDeleteTask,
  useTask,
  useTaskOptions,
  useUpdateSubtask,
  useUpdateTask,
} from '../api';
import { daysText } from '../due';
import { commentTime, dateTimeBR } from '../format';
import { SHEET_PARAMS, statusFromParam, withSheetParams } from '../task-links';
import { useTaskStatusChange } from '../use-task-status';
import { assigneeSourceText, competenceName, referenceLabel } from '../occurrence';
import { conclusionBlockedReason, detailActions, primaryAction } from '../actions';
import { AttachmentList } from './attachments';
import { FlowStepper } from './flow-stepper';
import { INTERNAL, ClientPicker, MemberPicker } from './pickers';
import { ReopenDialog } from './reopen';
import { TaskDueLabel } from './task-status';
import { TaskTimeline } from './task-timeline';
import { RepeatFieldView } from './repeat-field';
import {
  defaultRepeatForm,
  patchFor,
  repeatErrors,
  repeatModeOf,
  repeatShortText,
  seriesLockedFields,
  toRecurrenceInput,
  withStartDate,
  type ApplyScope,
  type RepeatForm,
} from '../repeat-rules';
import { ApplyScopeControl, TaskRepeatField } from './task-repeat';

type Stamp = 'idle' | 'saving' | 'saved' | 'saved-series' | 'error';

/** "Salvando…", "Salvo", "Salvo nesta e nas próximas", "Não foi salvo" (announced politely). */
function SavedStamp({ state }: { state: Stamp }) {
  return (
    <span aria-live="polite" className={cn('mr-auto text-caption', state === 'error' ? 'font-medium text-danger' : 'text-subtle')}>
      {state === 'saving' ? 'Salvando…' : state === 'saved' ? 'Salvo' : state === 'saved-series' ? 'Salvo nesta e nas próximas' : state === 'error' ? 'Não foi salvo' : ''}
    </span>
  );
}

/**
 * Task sheet of the Gestão (spec §9), driven by the URL: `?tarefa=<id>` shows and edits a task (each
 * field saves on its own), `?nova=1` creates one and closes (owner, 03/12/2026: the toast offers "Abrir").
 * Mounted once by
 * the Gestão layout, so it opens over Início, Tarefas, Clientes and Cadastros.
 */
export function TaskSheetHost() {
  const [params, setParams] = useSearchParams();
  const rawId = params.get('tarefa');
  const isNew = params.get('nova') === '1' && rawId === null;
  const open = rawId !== null || isNew;

  function close() {
    const next = new URLSearchParams(params);
    for (const k of SHEET_PARAMS) next.delete(k);
    setParams(next, { replace: true });
  }

  return (
    <TaskSheet
      open={open}
      taskId={rawId}
      isNew={isNew}
      params={params}
      onClose={close}
      onCreated={close}
      onOpenCreated={(id) => setParams(withSheetParams(params, { tarefa: id }))}
    />
  );
}

interface TaskSheetProps {
  open: boolean;
  taskId: string | null;
  isNew: boolean;
  params: URLSearchParams;
  onClose: () => void;
  onCreated: (id: string) => void;
  /** The "Abrir" of the creation toast. */
  onOpenCreated: (id: string) => void;
}

function TaskSheet({ open, taskId, isNew, params, onClose, onCreated, onOpenCreated }: TaskSheetProps) {
  const options = useTaskOptions();
  const detail = useTask(isNew ? null : taskId);
  const { canWriteTasks } = usePermissions();
  const readOnly = !canWriteTasks;
  const [stamp, setStamp] = useState<Stamp>('idle');
  // "Só esta" or "Esta e as próximas" (occurrences of a repetition): back to "Só esta" on another task.
  const [scope, setScope] = useState<ApplyScope>('occurrence');
  useEffect(() => {
    setStamp('idle');
    setScope('occurrence');
  }, [taskId, isNew]);

  if (isNew) {
    return (
      <NewTaskSheet
        open={open}
        params={params}
        options={options.data}
        onClose={onClose}
        onCreated={onCreated}
        onOpenCreated={onOpenCreated}
      />
    );
  }

  const task = detail.data;
  const notFound =
    !isUuid(taskId) || (detail.error instanceof ApiRequestError && (detail.error.status === 404 || detail.error.status === 400));

  let title: ReactNode = task?.title ?? 'Tarefa';
  let body: ReactNode;
  let footer: ReactNode = null;
  if (notFound) {
    title = 'Tarefa';
    body = (
      <EmptyState
        icon={<ListChecks />}
        title="Tarefa não encontrada"
        description="Ela pode ter sido excluída."
        action={
          <Button variant="outline" onClick={onClose}>
            Voltar às tarefas
          </Button>
        }
      />
    );
  } else if (detail.isError && !task) {
    body = <ErrorState error={detail.error} onRetry={() => detail.refetch()} />;
  } else if (!task || !options.data) {
    body = <DetailSkeleton />;
  } else {
    // Someone else's task: only the owner changes it (comments and attachments stay open).
    const edit = editScopeOf(task, readOnly || !task.canEdit, scope);
    title = <TaskTitle task={task} readOnly={readOnly || !task.canEdit} onStamp={setStamp} scope={edit.scope} locked={edit.locked.has('title')} />;
    body = <TaskDetailBody task={task} options={options.data} readOnly={readOnly} onStamp={setStamp} scope={scope} onScope={setScope} />;
    footer = <DetailFooter task={task} stamp={stamp} readOnly={readOnly} onClose={onClose} />;
  }

  const description = task ? taskSheetDescription(task) : undefined;
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()} title={title} description={description} footer={footer} width="lg">
      {body}
    </Sheet>
  );
}

/**
 * "Pão Quente · Contábil", "Interna · Fiscal" or, for an occurrence, "Padaria Pão Dourado · Fiscal ·
 * DCTFWeb de outubro de 2026 (ref. 09/2026)".
 */
export function taskSheetDescription(task: Pick<TaskDetail, 'client' | 'department' | 'title' | 'occurrence'>): string {
  const head = `${task.client?.name ?? 'Interna'} · ${task.department.name}`;
  if (!task.occurrence) return head;
  return `${head} · ${task.title} de ${competenceName(task.occurrence.competence)} (${referenceLabel(task.occurrence.referenceMonth)})`;
}

/** Where the responsible of an occurrence comes from, in the words of the screen. */
export function assigneeSourceHint(task: Pick<TaskDetail, 'occurrence' | 'department'>): string | undefined {
  const text = assigneeSourceText(task.occurrence?.assigneeSource);
  return text ? `${text}.` : undefined;
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Carregando">
      <div className="grid gap-4 sm:grid-cols-2">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex flex-col gap-1.5">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-10 w-full" />
          </div>
        ))}
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3.5 w-3/5" />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Edit mode
// ---------------------------------------------------------------------------

/** The task with a field patch applied, for the optimistic cache update (refs from the options). */
export function applyTaskPatch(task: TaskDetail, patch: TaskUpdateInput, options: TaskOptionsResponse): TaskDetail {
  const next: TaskDetail = { ...task };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.description !== undefined) next.description = patch.description ?? null;
  if (patch.priority !== undefined) next.priority = patch.priority;
  if (patch.dueDate !== undefined) next.dueDate = patch.dueDate;
  if (patch.startDate !== undefined) next.startDate = patch.startDate;
  if (patch.startTime !== undefined) next.startTime = patch.startTime;
  if (patch.endTime !== undefined) next.endTime = patch.endTime;
  if (patch.clientId !== undefined) {
    const c = options.clients.find((x) => x.id === patch.clientId);
    next.client = c ? { id: c.id, name: c.name } : null;
  }
  if (patch.categoryId !== undefined) {
    const c = options.categories.find((x) => x.id === patch.categoryId);
    next.category = c ? { id: c.id, name: c.name, icon: c.icon, color: c.color } : null;
  }
  if (patch.departmentId !== undefined) {
    const d = options.departments.find((x) => x.id === patch.departmentId);
    if (d) next.department = d;
  }
  if (patch.assigneeId !== undefined) {
    const m = options.members.find((x) => x.id === patch.assigneeId);
    if (m) next.assignee = { id: m.id, name: m.name };
    // The department follows the responsible (the API keeps the current one when they have none).
    if (m?.department) next.department = m.department;
  }
  const today = options.today;
  next.overdue = isOpenTaskStatus(next.status) && next.dueDate !== null && next.dueDate < today;
  next.daysOverdue = next.overdue ? daysOverdue(next.dueDate, today) : 0;
  return next;
}

/**
 * What an edit may change on this task: on an occurrence of a repetition, the scope ("Só esta" unless
 * the person may edit the series) and the fields it locks; elsewhere, the API's locked fields.
 */
export function editScopeOf(task: TaskDetail, readOnly: boolean, chosen: ApplyScope): { scope: ApplyScope; canChoose: boolean; locked: Set<TaskLockedField> } {
  const mode = repeatModeOf(task);
  if (mode !== 'series') return { scope: 'occurrence', canChoose: false, locked: new Set(task.lockedFields) };
  const canChoose = !readOnly && Boolean(task.recurrence?.canEdit);
  const scope = canChoose ? chosen : 'occurrence';
  return { scope, canChoose, locked: new Set([...task.lockedFields, ...seriesLockedFields(scope)]) };
}

function useAutosave(task: TaskDetail, options: TaskOptionsResponse, onStamp: (s: Stamp) => void, scope: ApplyScope = 'occurrence') {
  const qc = useQueryClient();
  const update = useUpdateTask();
  return async (raw: TaskUpdateInput) => {
    // "Só esta" never sends a field of the series; "Esta e as próximas" always says `applyTo: 'series'`.
    const patch = patchFor(scope, repeatModeOf(task), raw);
    if (!patch) return false;
    const before = qc.getQueryData<TaskDetail>(qk.task(task.id)) ?? task;
    qc.setQueryData(qk.task(task.id), applyTaskPatch(before, patch, options));
    onStamp('saving');
    try {
      await update.mutateAsync({ id: task.id, patch });
      onStamp(patch.applyTo === 'series' ? 'saved-series' : 'saved');
      return true;
    } catch (error) {
      qc.setQueryData(qk.task(task.id), before);
      onStamp('error');
      toastError(error);
      return false;
    }
  };
}

function TaskTitle({ task, readOnly, onStamp, scope, locked }: { task: TaskDetail; readOnly: boolean; onStamp: (s: Stamp) => void; scope: ApplyScope; locked: boolean }) {
  const options = useTaskOptions();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(task.title);
  const save = useAutosave(task, options.data!, onStamp, scope);
  useEffect(() => setValue(task.title), [task.title]);

  if (readOnly || locked) return <span>{task.title}</span>;
  if (editing) {
    return (
      <Input
        autoFocus
        value={value}
        maxLength={200}
        aria-label="Nome da tarefa"
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setValue(task.title);
            setEditing(false);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const title = value.trim();
            setEditing(false);
            if (title && title !== task.title) void save({ title });
            else setValue(task.title);
          }
        }}
        className="h-10 text-lg font-semibold"
      />
    );
  }
  return (
    <button type="button" onClick={() => setEditing(true)} className="group/title -mx-1 flex max-w-full items-center gap-2 rounded-md px-1 text-left hover:bg-bg-subtle" aria-label={`${task.title}. Renomear`}>
      <span className="min-w-0 break-words">{task.title}</span>
      <Pencil className="size-4 shrink-0 text-muted opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-visible/title:opacity-100" aria-hidden />
    </button>
  );
}

function TaskDetailBody({
  task,
  options,
  readOnly,
  onStamp,
  scope: chosenScope,
  onScope,
}: {
  task: TaskDetail;
  options: TaskOptionsResponse;
  readOnly: boolean;
  onStamp: (s: Stamp) => void;
  scope: ApplyScope;
  onScope: (scope: ApplyScope) => void;
}) {
  // Fields, situation and subtasks: theirs only (`canEdit`); comments and attachments: any member.
  const fixed = readOnly || !task.canEdit;
  const edit = editScopeOf(task, fixed, chosenScope);
  const save = useAutosave(task, options, onStamp, edit.scope);
  const { can } = usePermissions();
  const mode = repeatModeOf(task);
  // A repetition's occurrence is a task like any other: due date and time, not the registry's Prazo block.
  const registryOccurrence = task.occurrence && task.occurrence.origin !== 'task' ? task.occurrence : null;
  const status = useTaskStatusChange();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [description, setDescription] = useState(task.description ?? '');
  const [reopenTo, setReopenTo] = useState<OpenTaskStatus | null>(null);
  useEffect(() => setDescription(task.description ?? ''), [task.description]);
  const locked = edit.locked;
  // A concluded occurrence is an audit record: reopening asks the reason (who concluded it or an administrator).
  const auditRecord = Boolean(registryOccurrence) && task.status === 'done';

  return (
    <div className="flex flex-col gap-6">
      {edit.canChoose ? <ApplyScopeControl value={edit.scope} onChange={onScope} /> : null}
      <TaskProperties
        values={{
          status: task.status,
          priority: task.priority,
          departmentId: task.department.id,
          assigneeId: task.assignee?.id ?? '',
          clientId: task.client?.id ?? '',
          dueDate: task.dueDate ?? '',
          categoryId: task.category?.id ?? '',
          startDate: task.startDate ?? '',
          startTime: task.startTime ?? '',
          endTime: task.endTime ?? '',
        }}
        options={options}
        readOnly={fixed}
        locked={locked}
        occurrence={registryOccurrence ? { targetDate: registryOccurrence.targetDate, legalDueDate: task.dueDate, task } : undefined}
        assigneeHint={assigneeSourceHint(task)}
        statusLockedReason={auditRecord && !task.canReopen ? 'Só quem concluiu ou um administrador pode reabrir.' : undefined}
        onOpenRecurring={registryOccurrence ? () => navigate(`/tarefas/recorrentes?recorrente=${registryOccurrence.recurringTaskId}`) : undefined}
        lockHint={mode === 'series' || mode === 'ended' ? (f) => (f === 'startDate' || f === 'dueDate' ? 'Vem da repetição.' : 'Mude em Esta e as próximas.') : undefined}
        repeat={<TaskRepeatField task={task} today={options.today} readOnly={fixed} canRegistry={can('registry') && can('page.recurring')} onSeriesSaved={() => onStamp('saved-series')} />}
        onStatus={(s) => {
          if (auditRecord && s !== 'done' && s !== 'canceled') setReopenTo(s as OpenTaskStatus);
          else void status.change(task, s, 'menu');
        }}
        onChange={(patch) => void save(patch)}
      />
      {task.flowProgress ? (
        <FlowStepper flow={task.flowProgress} today={options.today} currentTaskId={task.id} onOpenTask={(id) => setParams(withSheetParams(params, { tarefa: id }))} />
      ) : null}
      <Field label="Descrição">
        <Textarea
          value={description}
          disabled={fixed}
          rows={3}
          maxLength={5000}
          placeholder="Descreva o que precisa ser feito…"
          onChange={(e) => setDescription(e.target.value)}
          onBlur={() => {
            const next = description.trim();
            if (next !== (task.description ?? '')) void save({ description: next || null });
          }}
          className="field-sizing-content min-h-20"
        />
      </Field>
      <SubtaskList task={task} readOnly={fixed} />
      <AttachmentList task={task} readOnly={readOnly} today={options.today} />
      <DeliveryHistory taskId={task.id} readOnly={fixed} />
      <CommentThread task={task} me={options.me} readOnly={readOnly} />
      <TaskTimeline task={task} />
      <ReopenDialog
        open={reopenTo !== null}
        onOpenChange={(o) => !o && setReopenTo(null)}
        title={task.title}
        initialStatus={reopenTo ?? 'todo'}
        busy={status.savingId === task.id}
        onConfirm={async (reason, next) => {
          if (await status.change(task, next, 'menu', reason)) setReopenTo(null);
        }}
      />
    </div>
  );
}

interface PropertyValues {
  status: TaskStatus;
  priority: TaskPriority;
  departmentId: string;
  assigneeId: string;
  clientId: string;
  /** '' = internal / not informed. */
  dueDate: string;
  categoryId: string;
  startDate: string;
  startTime: string;
  endTime: string;
}

interface TaskPropertiesProps {
  values: PropertyValues;
  options: TaskOptionsResponse;
  readOnly: boolean;
  onStatus: (s: TaskStatus) => void;
  onChange: (patch: TaskUpdateInput) => void;
  errors?: Partial<Record<keyof PropertyValues, string>>;
  /** Fields that come from the recurring task (occurrences). */
  locked?: Set<TaskLockedField>;
  /** An occurrence: the target and the legal deadline replace the due date. */
  occurrence?: { targetDate: string; legalDueDate: string | null; task: TaskDetail };
  /** Where the responsible comes from (occurrences). */
  assigneeHint?: string;
  /** The status cannot change (a concluded occurrence the member did not conclude). */
  statusLockedReason?: string;
  onOpenRecurring?: () => void;
  /** Label of the due date: "Começa em" while the task repeats (spec §9.4). */
  dueLabel?: string;
  /** The "Repetição" field, on a whole row after the due date and the time. */
  repeat?: ReactNode;
  /** Hide "Início" (a repeating task takes its dates from the rule). */
  hideStartDate?: boolean;
  /** Hint of a locked field (default: "Vem da tarefa recorrente."). */
  lockHint?: (field: TaskLockedField) => string;
}

const FROM_RECURRING = 'Vem da tarefa recorrente.';

/**
 * Two-column grid of the task fields (§9.1). Every task has a responsible and a department (migration
 * 0024): the department follows the responsible, so it is only chosen (and then required) when the
 * responsible is in no department.
 */
function TaskProperties({
  values,
  options,
  readOnly,
  onStatus,
  onChange,
  errors = {},
  locked = new Set(),
  occurrence,
  assigneeHint,
  statusLockedReason,
  onOpenRecurring,
  dueLabel = 'Vencimento',
  repeat,
  hideStartDate,
  lockHint = () => FROM_RECURRING,
}: TaskPropertiesProps) {
  const today = options.today;
  const isLocked = (f: TaskLockedField) => locked.has(f);
  const hintOf = (f: TaskLockedField) => (isLocked(f) ? lockHint(f) : undefined);
  const timeLocked = isLocked('startTime') || isLocked('endTime');
  const assignee = options.members.find((m) => m.id === values.assigneeId);
  const derivedDepartment = assignee?.department ?? null;
  const [showTime, setShowTime] = useState(Boolean(values.startTime));
  const [timeDraft, setTimeDraft] = useState({ start: values.startTime, end: values.endTime });
  const [timeError, setTimeError] = useState<string | null>(null);
  const [more, setMore] = useState(Boolean(values.startDate));
  useEffect(() => {
    setTimeDraft({ start: values.startTime, end: values.endTime });
    if (values.startTime) setShowTime(true);
  }, [values.startTime, values.endTime]);

  const overdueDays = values.dueDate && isOpenTaskStatus(values.status) && values.dueDate < today ? daysOverdue(values.dueDate as ISODate, today) : 0;

  function commitTime(start: string, end: string) {
    if (!start && !end) return;
    if (!start) return setTimeError('Informe a hora de início.');
    if (end && end <= start) return setTimeError('A hora de término deve ser posterior à de início.');
    setTimeError(null);
    if (start !== values.startTime || end !== values.endTime) onChange({ startTime: start, endTime: end || null });
  }

  return (
    <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
      <Field label="Situação" hint={statusLockedReason}>
        <Select value={values.status} disabled={readOnly || Boolean(statusLockedReason)} onChange={(e) => onStatus(e.target.value as TaskStatus)}>
          {TASK_STATUSES.map((s) => (
            <option key={s} value={s}>
              {TASK_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Prioridade">
        <Select value={values.priority} disabled={readOnly} onChange={(e) => onChange({ priority: e.target.value as TaskPriority })}>
          {(['low', 'medium', 'high', 'urgent'] as const).map((p) => (
            <option key={p} value={p}>
              {TASK_PRIORITY_LABELS[p]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Responsável" hint={assigneeHint} error={errors.assigneeId}>
        <MemberPicker
          value={values.assigneeId}
          onChange={(v) => v && v !== values.assigneeId && onChange({ assigneeId: v })}
          members={options.members}
          meFirst
          // A concluded task of someone who left the office keeps no responsible (history).
          placeholder={values.assigneeId ? 'Responsável' : readOnly || values.status === 'done' || values.status === 'canceled' ? 'Ex-membro' : 'Escolha o responsável'}
          departmentId={values.departmentId || options.me.department?.id}
          disabled={readOnly}
        />
      </Field>
      {isLocked('departmentId') || derivedDepartment ? (
        <Field label="Departamento" hint={isLocked('departmentId') ? lockHint('departmentId') : undefined}>
          <Input
            readOnly
            disabled
            className="h-10"
            value={(isLocked('departmentId') ? options.departments.find((d) => d.id === values.departmentId)?.name : derivedDepartment?.name) ?? ''}
          />
        </Field>
      ) : (
        <Field
          label="Departamento"
          hint={values.assigneeId ? 'O responsável não está em nenhum departamento: escolha onde a tarefa fica.' : undefined}
          error={errors.departmentId ?? (options.departments.length ? undefined : 'Cadastre um departamento ou escolha um responsável que esteja em um.')}
        >
          <Select
            value={values.departmentId}
            disabled={readOnly || options.departments.length === 0}
            onChange={(e) => e.target.value && onChange({ departmentId: e.target.value })}
          >
            {values.departmentId ? null : <option value="">{options.departments.length ? 'Escolha o departamento' : 'Nenhum departamento cadastrado'}</option>}
            {options.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Cliente" hint={hintOf('clientId')}>
        <ClientPicker
          value={values.clientId || INTERNAL}
          onChange={(v) => onChange({ clientId: v === INTERNAL ? null : v })}
          clients={options.clients}
          allowInternal
          disabled={readOnly || isLocked('clientId')}
        />
      </Field>
      {occurrence ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-fg">Prazo</span>
          <div className="flex min-h-10 flex-col justify-center rounded-md border border-border bg-bg-subtle px-3 py-1.5">
            <span className="tabular text-body-sm text-fg">
              Meta {formatDateBR(occurrence.targetDate).slice(0, 5)}
              {occurrence.legalDueDate ? ` · prazo legal ${formatDateBR(occurrence.legalDueDate).slice(0, 5)}` : ''}
            </span>
            <TaskDueLabel task={occurrence.task} today={today} beside />
          </div>
          {onOpenRecurring ? (
            <Button variant="link" size="sm" className="self-start text-mini" onClick={onOpenRecurring}>
              Ver tarefa recorrente
            </Button>
          ) : null}
        </div>
      ) : null}
      {occurrence ? null : <Field
        label={dueLabel}
        error={errors.dueDate}
        hint={overdueDays ? <span className="font-medium text-danger">Venceu há {daysText(overdueDays)}</span> : hintOf('dueDate')}
      >
        <Input
          type="date"
          value={values.dueDate}
          disabled={readOnly || isLocked('dueDate')}
          className="h-10"
          onChange={(e) => {
            const v = e.target.value;
            if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
            // Without a due date the appointment time goes too (it lives on the due date).
            onChange(v ? { dueDate: v } : { dueDate: null, startTime: null, endTime: null });
            if (!v) setShowTime(false);
          }}
        />
      </Field>}
      <Field label="Categoria" hint={hintOf('categoryId')}>
        <Select value={values.categoryId} disabled={readOnly || isLocked('categoryId')} onChange={(e) => onChange({ categoryId: e.target.value || null })}>
          <option value="">Sem categoria</option>
          {options.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      {occurrence ? null : (
      <div className="flex flex-col gap-1.5">
        <span className="text-caption font-medium text-fg">Horário</span>
        {timeLocked && !showTime ? <span className="text-mini text-muted">{lockHint('startTime')}</span> : null}
        {showTime ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Input
                type="time"
                aria-label="Hora de início"
                value={timeDraft.start}
                disabled={readOnly || timeLocked}
                className="h-10 min-w-0 flex-1"
                onChange={(e) => setTimeDraft((d) => ({ ...d, start: e.target.value }))}
                onBlur={() => commitTime(timeDraft.start, timeDraft.end)}
              />
              <span className="text-body-sm text-muted">às</span>
              <Input
                type="time"
                aria-label="Hora de término"
                value={timeDraft.end}
                disabled={readOnly || timeLocked}
                className="h-10 min-w-0 flex-1"
                onChange={(e) => setTimeDraft((d) => ({ ...d, end: e.target.value }))}
                onBlur={() => commitTime(timeDraft.start, timeDraft.end)}
              />
            </div>
            {timeError || errors.endTime ? (
              <p role="alert" className="text-mini font-medium text-danger">
                {timeError ?? errors.endTime}
              </p>
            ) : null}
            {!readOnly && !timeLocked ? (
              <Button
                variant="ghost"
                size="xs"
                className="self-start"
                onClick={() => {
                  setShowTime(false);
                  setTimeError(null);
                  setTimeDraft({ start: '', end: '' });
                  if (values.startTime || values.endTime) onChange({ startTime: null, endTime: null });
                }}
              >
                <X /> Remover horário
              </Button>
            ) : null}
          </div>
        ) : (
          <Tooltip content={!values.dueDate ? 'Defina o vencimento antes do horário.' : null}>
            <span className="self-start">
              <Button
                variant="ghost"
                size="sm"
                className="h-10"
                disabled={readOnly || timeLocked || !values.dueDate}
                onClick={() => {
                  setShowTime(true);
                  setTimeDraft({ start: '09:00', end: '10:00' });
                  onChange({ startTime: '09:00', endTime: '10:00' });
                }}
              >
                <Plus /> Definir horário
              </Button>
            </span>
          </Tooltip>
        )}
      </div>
      )}
      {repeat}
      {occurrence || hideStartDate ? null : more ? (
        <Field label="Início" error={errors.startDate} hint={hintOf('startDate')}>
          <Input
            type="date"
            value={values.startDate}
            disabled={readOnly || isLocked('startDate')}
            className="h-10"
            onChange={(e) => onChange({ startDate: e.target.value || null })}
          />
        </Field>
      ) : (
        <div className="flex items-end">
          <Button variant="link" size="sm" onClick={() => setMore(true)}>
            Mais campos
          </Button>
        </div>
      )}
    </div>
  );
}

function SubtaskList({ task, readOnly }: { task: TaskDetail; readOnly: boolean }) {
  const add = useAddSubtask(task.id);
  const update = useUpdateSubtask(task.id);
  const remove = useDeleteSubtask(task.id);
  const [text, setText] = useState('');
  const done = task.subtasks.filter((s) => s.done).length;

  async function submit() {
    const title = text.trim();
    if (!title) return;
    try {
      await add.mutateAsync(title);
      setText('');
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="task-subtasks">
      <div className="flex items-center gap-3">
        <h3 id="task-subtasks" className="text-body-sm font-semibold text-fg">
          Subtarefas
        </h3>
        {task.subtasks.length ? (
          <>
            <span className="tabular text-body-sm text-muted">
              {done} de {task.subtasks.length}
            </span>
            <ProgressBar size="sm" value={done / task.subtasks.length} className="max-w-40" label="Subtarefas concluídas" />
          </>
        ) : null}
      </div>
      {task.subtasks.length === 0 ? <p className="text-body-sm text-subtle">Nenhuma subtarefa.</p> : null}
      <ul className="flex flex-col">
        {task.subtasks.map((s) => (
          <li key={s.id} className="group/sub flex min-h-10 items-center gap-3 rounded-md px-1 hover:bg-surface-muted">
            <Checkbox
              checked={s.done}
              disabled={readOnly}
              aria-label={`${s.done ? 'Desmarcar' : 'Marcar'} ${s.title}`}
              onCheckedChange={(checked) =>
                update.mutate({ id: s.id, patch: { done: checked } }, { onError: (e) => toastError(e) })
              }
            />
            <span className={cn('min-w-0 flex-1 text-body-sm break-words', s.done ? 'text-muted line-through' : 'text-fg')}>{s.title}</span>
            {!readOnly ? (
              <button
                type="button"
                aria-label={`Remover subtarefa ${s.title}`}
                onClick={() => remove.mutate(s.id, { onError: (e) => toastError(e) })}
                className="flex size-8 items-center justify-center rounded-md text-muted opacity-0 transition-[background-color,color,opacity] hover:bg-bg-subtle hover:text-fg group-hover/sub:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {!readOnly ? (
        <div className="relative">
          <Plus className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input
            value={text}
            maxLength={200}
            placeholder="Adicionar subtarefa"
            aria-label="Adicionar subtarefa"
            className="h-10 pl-9"
            disabled={add.isPending}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submit();
              } else if (e.key === 'Escape' && text) {
                e.preventDefault();
                e.stopPropagation();
                setText('');
              }
            }}
          />
        </div>
      ) : null}
    </section>
  );
}

function CommentThread({ task, me, readOnly }: { task: TaskDetail; me: TaskOptionsResponse['me']; readOnly: boolean }) {
  const add = useAddComment(task.id);
  const remove = useDeleteComment(task.id);
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [pending, setPending] = useState<TaskComment | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  async function submit() {
    const value = text.trim();
    if (!value) return;
    // The comment shows at once; a failure puts the text back in the field.
    setPending({ id: 'pending', author: { id: me.id, name: me.name }, text: value, isYours: true, canDelete: true, createdAt: new Date().toISOString() });
    setText('');
    try {
      await add.mutateAsync(value);
    } catch (error) {
      setText(value);
      toastError(error);
      void qc.invalidateQueries({ queryKey: qk.task(task.id) });
    } finally {
      setPending(null);
    }
  }

  const comments = pending ? [...task.comments, pending] : task.comments;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="task-comments">
      <h3 id="task-comments" className="text-body-sm font-semibold text-fg">
        Comentários{task.comments.length ? <span className="ml-1.5 font-normal text-muted">{task.comments.length}</span> : null}
      </h3>
      {comments.length === 0 ? <p className="text-body-sm text-subtle">Nenhum comentário ainda.</p> : null}
      <ul className="flex flex-col gap-4">
        {comments.map((c) => (
          <li key={c.id} className={cn('group/comment flex gap-3', c.id === 'pending' && 'opacity-70')}>
            <MemberAvatar size="md" name={c.author?.name} unassigned={!c.author} userId={c.author?.id} />
            <div className="min-w-0 flex-1">
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 text-body-sm">
                  <span className="font-semibold text-fg">{c.author?.name ?? 'Pessoa removida'}</span>{' '}
                  <span className="text-caption text-muted">{c.id === 'pending' ? 'enviando…' : commentTime(c.createdAt)}</span>
                </p>
                {c.canDelete && !readOnly && c.id !== 'pending' && confirming !== c.id ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={`Ações do comentário de ${c.author?.name ?? 'pessoa removida'}`}
                        className="-mt-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted opacity-0 transition-[background-color,color,opacity] hover:bg-bg-subtle hover:text-fg group-hover/comment:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
                      >
                        <Ellipsis className="size-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem icon={<Trash2 />} tone="danger" onSelect={() => setConfirming(c.id)}>
                        Excluir comentário
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
              {confirming === c.id ? (
                <div className="mt-1 flex flex-wrap items-center gap-2 rounded-md bg-surface-muted px-2 py-1.5">
                  <span className="mr-auto text-body-sm text-fg">Excluir este comentário?</span>
                  <Button
                    variant="danger"
                    size="xs"
                    loading={remove.isPending}
                    onClick={() =>
                      remove.mutate(c.id, {
                        onSuccess: () => setConfirming(null),
                        onError: (e) => toastError(e),
                      })
                    }
                  >
                    Excluir
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setConfirming(null)}>
                    Cancelar
                  </Button>
                </div>
              ) : (
                <p className="mt-0.5 text-body-sm break-words whitespace-pre-wrap text-fg">{c.text}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!readOnly ? (
        <div className="flex gap-3">
          <MemberAvatar size="md" name={me.name} userId={me.id} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Textarea
              value={text}
              rows={2}
              maxLength={5000}
              placeholder="Escreva um comentário…"
              aria-label="Escreva um comentário"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <Button variant="outline" size="sm" className="self-end" disabled={!text.trim() || add.isPending} onClick={() => void submit()}>
              <Send /> Comentar
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function DetailFooter({ task, stamp, readOnly, onClose }: { task: TaskDetail; stamp: Stamp; readOnly: boolean; onClose: () => void }) {
  const status = useTaskStatusChange();
  const remove = useDeleteTask();
  const { can, subscriptionReason } = usePermissions();
  const isAdmin = can('deleteTasks');
  const [confirming, setConfirming] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [delivering, setDelivering] = useState<{ channel: DeliveryChannel; conclude: boolean } | null>(null);
  const [params, setParams] = useSearchParams();
  // Files of a client's task go to the client as a 30-day link (e-mail or WhatsApp).
  const canDeliver = Boolean(task.client) && task.attachments.length > 0;
  const occurrence = Boolean(task.occurrence);
  // Reopening a concluded occurrence asks the reason, and only who concluded it or an administrator may.
  const auditRecord = occurrence && task.status === 'done';
  const menu = detailActions(task, { isAdmin });
  const primary = primaryAction(task);
  const me = useAuth().user?.id ?? null;
  // "Anexo obrigatório para concluir": held (with the state notice) until the task has an attachment.
  const blocked = conclusionBlockedReason(task);
  const noticeId = useId();
  const concludeButton = (
    <>
      {blocked ? (
        <span id={noticeId} className="text-caption font-medium text-warning">
          {blocked}
        </span>
      ) : null}
      <Button
        disabled={Boolean(blocked)}
        aria-describedby={blocked ? noticeId : undefined}
        loading={status.savingId === task.id}
        onClick={() => void status.change(task, 'done', 'toggle')}
      >
        <CircleCheck /> Concluir tarefa
      </Button>
    </>
  );

  if (readOnly) {
    // Only an inactive subscription (billing on) makes a task read-only for a member.
    return subscriptionReason ? <p className="mr-auto text-caption text-muted">{subscriptionReason}</p> : null;
  }
  if (!task.canEdit) {
    // Anyone concludes a colleague's task (owner, 18/12/2026; the history records who), and may take
    // back a conclusion of their own. Everything else stays with its responsible.
    const mine = task.status === 'done' && Boolean(me) && task.completedBy?.id === me;
    if (primary === 'conclude') return concludeButton;
    if (primary === 'reopen' && mine)
      return (
        <Button variant="outline" loading={status.savingId === task.id} onClick={() => void status.change(task, task.reopenStatus, 'toggle')}>
          <RotateCcw /> Reabrir
        </Button>
      );
    return <p className="mr-auto text-caption text-muted">Só o proprietário altera tarefas de outras pessoas.</p>;
  }
  return (
    <>
      <SavedStamp state={stamp} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Mais ações da tarefa">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end">
          {menu.includes('duplicate') ? (
            <DropdownMenuItem icon={<Copy />} onSelect={() => setParams(withSheetParams(params, { nova: '1', duplicar: task.id }))}>
              Duplicar
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            icon={<Link2 />}
            onSelect={async () => {
              const ok = await copyText(window.location.href);
              if (ok) toast.success('Link copiado.');
              else toast.error('Não foi possível copiar o link.');
            }}
          >
            Copiar link
          </DropdownMenuItem>
          {canDeliver ? (
            <DropdownMenuItem icon={<Send />} onSelect={() => setDelivering({ channel: 'email', conclude: false })}>
              Enviar ao cliente
            </DropdownMenuItem>
          ) : null}
          {menu.includes('cancel') ? (
            <DropdownMenuItem icon={<CircleX />} onSelect={() => void status.change(task, 'canceled', 'menu')}>
              Cancelar tarefa
            </DropdownMenuItem>
          ) : null}
          {menu.includes('delete') ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem icon={<Trash2 />} tone="danger" onSelect={() => setConfirming(true)}>
                Excluir
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {primary === 'none' ? null : primary === 'reopen-with-reason' ? (
        <Button variant="outline" onClick={() => setReopening(true)}>
          <RotateCcw /> Reabrir
        </Button>
      ) : primary === 'reopen' ? (
        <Button variant="outline" loading={status.savingId === task.id} onClick={() => void status.change(task, task.reopenStatus, 'toggle')}>
          <RotateCcw /> Reabrir
        </Button>
      ) : canDeliver ? (
        <div className="flex">
          <Button className="rounded-r-none" loading={status.savingId === task.id} onClick={() => void status.change(task, 'done', 'toggle')}>
            <CircleCheck /> Concluir tarefa
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className="rounded-l-none border-l border-primary-fg/20 px-2" aria-label="Concluir com envio">
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end">
              <DropdownMenuItem icon={<Mail />} onSelect={() => setDelivering({ channel: 'email', conclude: true })}>
                Concluir com envio por e-mail
              </DropdownMenuItem>
              <DropdownMenuItem icon={<MessageCircle />} onSelect={() => setDelivering({ channel: 'whatsapp', conclude: true })}>
                Concluir com envio pelo WhatsApp
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : (
        concludeButton
      )}
      {canDeliver ? (
        <DeliveryDialog
          task={task}
          open={delivering !== null}
          channel={delivering?.channel ?? 'email'}
          conclude={delivering?.conclude ?? false}
          onOpenChange={(o) => !o && setDelivering(null)}
        />
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Excluir “${task.title}”?`}
        description="Subtarefas, comentários e anexos também serão excluídos. Esta ação não pode ser desfeita."
        confirmLabel="Excluir tarefa"
        loading={remove.isPending}
        onConfirm={async () => {
          try {
            await remove.mutateAsync(task.id);
            setConfirming(false);
            onClose();
            toast.success('Tarefa excluída.');
          } catch (error) {
            toastError(error);
          }
        }}
      />
      {auditRecord ? (
        <ReopenDialog
          open={reopening}
          onOpenChange={setReopening}
          title={task.title}
          initialStatus={task.reopenStatus}
          busy={status.savingId === task.id}
          onConfirm={async (reason, next) => {
            if (await status.change(task, next, 'menu', reason)) setReopening(false);
          }}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Create mode
// ---------------------------------------------------------------------------

interface NewTaskValues extends PropertyValues {
  title: string;
  description: string;
  /** "Não se repete / Repete" and the rule (spec §9.4). */
  repeat: { on: boolean; form: RepeatForm };
}

/** Defaults of a new task from the URL: the board column, an appointment, a copy, the active filters. */
export function newTaskDefaults(params: URLSearchParams, options: TaskOptionsResponse | undefined, copy: TaskDetail | undefined): NewTaskValues {
  const today = options?.today ?? todayISO();
  const appointment = params.get('horario') === '1';
  const day = params.get('prazo');
  // A real calendar day (the API's own schema): `prazo=2026-02-31` would only fail on "Criar tarefa".
  const dueDay = day && isoDateSchema.safeParse(day).success ? day : null;
  const dept = params.get('departamento');
  const client = params.get('para-cliente') ?? params.get('cliente');
  const base: NewTaskValues = {
    title: (params.get('titulo') ?? '').trim().slice(0, 200),
    description: '',
    status: statusFromParam(params.get('estado')),
    priority: 'medium',
    departmentId: isUuid(dept) && options?.departments.some((d) => d.id === dept) ? dept : '',
    // Every task has a responsible (migration 0024): you, unless you pick someone else.
    assigneeId: options?.me.id ?? '',
    clientId: isUuid(client) ? client : '',
    dueDate: dueDay ?? (appointment ? today : ''),
    categoryId: '',
    startDate: '',
    startTime: appointment ? '09:00' : '',
    endTime: appointment ? '10:00' : '',
    repeat: { on: false, form: defaultRepeatForm(dueDay ?? today) },
  };
  if (!copy) return base;
  return {
    ...base,
    repeat: { on: false, form: defaultRepeatForm(copy.dueDate ?? today) },
    title: copy.title,
    description: copy.description ?? '',
    priority: copy.priority,
    departmentId: copy.department.id,
    assigneeId: copy.assignee?.id ?? base.assigneeId,
    clientId: copy.client?.id ?? '',
    dueDate: copy.dueDate ?? '',
    categoryId: copy.category?.id ?? '',
    startDate: copy.startDate ?? '',
    startTime: copy.startTime ?? '',
    endTime: copy.endTime ?? '',
  };
}

/**
 * The body of `POST /tasks`. Repeating, "Começa em" (the due date field) is the rule's `startDate` and
 * the task's own start date is not sent: the dates come from the rule.
 */
export function newTaskInput(v: NewTaskValues): TaskInput {
  const repeating = v.repeat.on && Boolean(v.dueDate);
  return {
    title: v.title,
    description: v.description || null,
    clientId: v.clientId || null,
    categoryId: v.categoryId || null,
    assigneeId: v.assigneeId,
    departmentId: v.departmentId || null,
    priority: v.priority,
    status: v.status,
    startDate: repeating ? null : v.startDate || null,
    dueDate: v.dueDate || null,
    startTime: v.startTime || null,
    endTime: v.endTime || null,
    recurrence: repeating ? toRecurrenceInput(v.repeat.form, v.dueDate as ISODate) : null,
  };
}

/**
 * What stops `POST /tasks` before it is sent: the schema's issues (the responsible is required) and the
 * department, required only when the responsible is in none (the API answers the same 400 otherwise).
 */
export function newTaskErrors(input: TaskInput, options: Pick<TaskOptionsResponse, 'members'> | undefined): Partial<Record<keyof NewTaskValues, string>> {
  const out: Partial<Record<keyof NewTaskValues, string>> = {};
  const dot = (m: string) => (m.endsWith('.') ? m : `${m}.`);
  const parsed = taskInputSchema.safeParse(input);
  for (const issue of parsed.error?.issues ?? []) {
    const key = issue.path[0] as keyof NewTaskValues | undefined;
    if (key && !out[key]) out[key] = dot(issue.message);
  }
  const assignee = options?.members.find((m) => m.id === input.assigneeId);
  if (assignee && !assignee.department && !input.departmentId) out.departmentId = dot(TASK_DEPARTMENT_REQUIRED_MESSAGE);
  return out;
}

/** "Tarefa criada." or "Tarefa criada. Repete toda segunda." */
export function newTaskCreatedToast(input: TaskInput): string {
  const r = input.recurrence;
  if (!r) return 'Tarefa criada.';
  const short = repeatShortText({
    frequency: r.frequency,
    interval: r.interval ?? 1,
    weekdays: r.weekdays ?? [],
    dueDay: r.dueDay ?? null,
    nonBusinessDayRule: r.nonBusinessDayRule ?? (r.frequency === 'daily' || r.frequency === 'weekly' ? 'skip' : 'anticipate'),
  });
  return `Tarefa criada. Repete ${short}.`;
}

function NewTaskSheet({
  open,
  params,
  options,
  onClose,
  onCreated,
  onOpenCreated,
}: {
  open: boolean;
  params: URLSearchParams;
  options: TaskOptionsResponse | undefined;
  onClose: () => void;
  onCreated: (id: string) => void;
  onOpenCreated: (id: string) => void;
}) {
  const duplicateId = params.get('duplicar');
  const copy = useTask(isUuid(duplicateId) ? duplicateId : null);
  const create = useCreateTask();
  const defaults = useMemo(
    () => newTaskDefaults(params, options, copy.data),
    // Only when the sheet opens or the data it copies arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [Boolean(options), copy.data?.id, params.get('estado'), params.get('horario'), params.get('prazo'), params.get('titulo'), params.get('para-cliente')],
  );
  const form = useForm<NewTaskValues>({ defaultValues: defaults });
  const [errors, setErrors] = useState<Partial<Record<keyof NewTaskValues, string>>>({});
  useEffect(() => {
    form.reset(defaults);
    setErrors({});
  }, [defaults, form]);

  const values = form.watch();
  const { canWriteTasks, can } = usePermissions();
  const [repeatErrs, setRepeatErrs] = useState<ReturnType<typeof repeatErrors>>({});
  useEffect(() => setRepeatErrs({}), [defaults]);

  function setField(patch: TaskUpdateInput) {
    for (const [k, v] of Object.entries(patch)) form.setValue(k as keyof NewTaskValues, (v ?? '') as never, { shouldDirty: true });
    // A field changed: its error goes (a new responsible also settles the department's).
    setErrors((e) => {
      const keys = Object.keys(patch).concat(patch.assigneeId ? ['departmentId'] : []);
      return keys.some((k) => k in e) ? Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k))) : e;
    });
    // A new "Começa em" moves the weekday, day and month of the rule that were still the default.
    if (patch.dueDate) form.setValue('repeat', { ...form.getValues('repeat'), form: withStartDate(form.getValues('repeat').form, patch.dueDate) });
  }

  function setRepeat(next: Partial<NewTaskValues['repeat']>) {
    const current = form.getValues('repeat');
    form.setValue('repeat', { ...current, ...next }, { shouldDirty: true });
    if (Object.keys(repeatErrs).length) setRepeatErrs({});
  }

  function toggleRepeat(on: boolean) {
    // Turning it on without a due date starts today.
    if (on && !form.getValues('dueDate')) {
      const today = (options?.today ?? todayISO()) as ISODate;
      form.setValue('dueDate', today, { shouldDirty: true });
      setRepeat({ on, form: withStartDate(form.getValues('repeat').form, today) });
      return;
    }
    setRepeat({ on });
  }

  const submit = form.handleSubmit(async (v) => {
    if (v.repeat.on) {
      const errs = repeatErrors(v.repeat.form, (v.dueDate || '') as ISODate | '');
      if (Object.keys(errs).length) {
        setRepeatErrs(errs);
        if (errs.startDate) setErrors({ dueDate: errs.startDate });
        return;
      }
    }
    const input = newTaskInput(v);
    const next = newTaskErrors(input, options);
    if (Object.keys(next).length) {
      setErrors(next);
      return;
    }
    setErrors({});
    setRepeatErrs({});
    try {
      const task = await create.mutateAsync(input);
      toast.success(newTaskCreatedToast(input), { action: { label: 'Abrir', onClick: () => onOpenCreated(task.id) } });
      onCreated(task.id);
    } catch (error) {
      if (error instanceof ApiRequestError) {
        // 400 `details[].path`: "assigneeId", "departmentId"… under their fields.
        const fields = error.fieldErrors();
        if (Object.keys(fields).length) setErrors(Object.fromEntries(Object.entries(fields).map(([k, m]) => [k, m.endsWith('.') ? m : `${m}.`])) as typeof errors);
      }
      toastError(error);
    }
  });

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={duplicateId ? 'Duplicar tarefa' : 'Nova tarefa'}
      width="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <WriteGate scope="tasks">
            <Button type="submit" form="new-task-form" loading={create.isPending}>
              Criar tarefa
            </Button>
          </WriteGate>
        </>
      }
    >
      {!options ? (
        <DetailSkeleton />
      ) : (
        <form id="new-task-form" onSubmit={submit} className="flex flex-col gap-6" noValidate>
          <Field label="Nome" error={errors.title}>
            <Input data-autofocus maxLength={200} placeholder="Ex.: Balancete de setembro, Alteração contratual" {...form.register('title')} />
          </Field>
          <TaskProperties
            values={values}
            options={options}
            readOnly={!canWriteTasks}
            errors={errors}
            onStatus={(s) => form.setValue('status', s)}
            onChange={setField}
            dueLabel={values.repeat.on ? 'Começa em' : 'Vencimento'}
            hideStartDate={values.repeat.on}
            repeat={
              <RepeatFieldView
                on={values.repeat.on}
                onToggle={toggleRepeat}
                form={values.repeat.form}
                onForm={(f) => setRepeat({ form: f })}
                start={(values.dueDate || '') as ISODate | ''}
                today={options.today}
                errors={repeatErrs}
                readOnly={!canWriteTasks}
                canRegistry={can('registry') && can('page.recurring')}
              />
            }
          />
          <Controller
            control={form.control}
            name="description"
            render={({ field }) => (
              <Field label="Descrição" error={errors.description}>
                <Textarea rows={3} maxLength={5000} placeholder="Descreva o que precisa ser feito…" {...field} />
              </Field>
            )}
          />
          <p className="text-caption text-subtle">Subtarefas, anexos e comentários ficam disponíveis depois de criar.</p>
          {create.isError && !(create.error instanceof ApiRequestError) ? (
            <p role="alert" className="text-mini text-danger">
              {errorMessage(create.error)}
            </p>
          ) : null}
        </form>
      )}
    </Sheet>
  );
}

