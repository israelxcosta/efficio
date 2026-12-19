import { useEffect, useId, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  addMonthKey,
  formatMonthKey,
  MAX_REFERENCE_OFFSET,
  recurringTaskInputSchema,
  TAX_REGIME_LABELS,
  TAX_REGIMES,
  WEEKDAY_LABELS,
  type MonthKey,
  type NonBusinessDayRule,
  type RecurrencePeriod,
  type RecurringTask,
  type RecurringTaskInput,
  type TaskOptionsResponse,
  type TaxRegime,
  recurringTargetDays,
} from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Modal } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonRows } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { ADMIN_ONLY_REASON, usePermissions } from '@/features/auth/permissions';
import { useClientGroups } from '@/features/client-groups/api';
import { ApiRequestError } from '@/lib/api';
import { toastError } from '@/lib/notify';
import { recurringInputOf, useSaveRecurring } from '../api';
import { competenceName } from '../occurrence';
import {
  competenceOptions,
  PERIOD_OPTIONS,
  referenceOptionLabel,
} from '../recurring-rules';
import { ClientPicker, MemberPicker } from './pickers';
import { AnchorMonthField, DueDayField, NonBusinessField } from './recurrence-fields';

/** Form state: numbers as strings while typing; `endCompetence` '' = no end. */
export interface RecurringForm {
  name: string;
  description: string;
  departmentId: string;
  categoryId: string;
  assigneeId: string;
  period: RecurrencePeriod;
  dueDay: string;
  dueMonth: string;
  targetDaysBefore: string;
  nonBusinessDayRule: NonBusinessDayRule;
  referenceOffset: string;
  startCompetence: MonthKey;
  endCompetence: MonthKey | '';
  regimes: TaxRegime[];
  groupIds: string[];
  clientIds: string[];
  excludedClientIds: string[];
  /** "Anexo obrigatório para concluir" (the owner's alone). */
  requireAttachment: boolean;
}

export function emptyRecurringForm(current: MonthKey): RecurringForm {
  return {
    name: '',
    description: '',
    departmentId: '',
    categoryId: '',
    assigneeId: '',
    period: 'monthly',
    dueDay: '',
    dueMonth: '',
    targetDaysBefore: '0',
    nonBusinessDayRule: 'anticipate',
    referenceOffset: '1',
    startCompetence: current,
    endCompetence: '',
    regimes: [],
    groupIds: [],
    clientIds: [],
    excludedClientIds: [],
    requireAttachment: false,
  };
}

/** `isOwner`: a copy made by anyone else starts without "Anexo obrigatório" (only the owner turns it on). */
export function recurringFormOf(r: RecurringTask, copy = false, isOwner = true): RecurringForm {
  return {
    name: copy ? `${r.name} (cópia)` : r.name,
    description: r.description ?? '',
    departmentId: r.department.id,
    categoryId: r.category?.id ?? '',
    assigneeId: r.assignee.id,
    // The registry's recurring tasks: never `daily` nor `skip`.
    period: r.period as RecurrencePeriod,
    dueDay: String(r.dueDay),
    dueMonth: r.dueMonth ? String(r.dueMonth) : '',
    targetDaysBefore: String(r.targetDaysBefore),
    nonBusinessDayRule: r.nonBusinessDayRule as NonBusinessDayRule,
    referenceOffset: String(r.referenceOffset),
    startCompetence: r.startCompetence,
    endCompetence: copy ? '' : (r.endCompetence ?? ''),
    regimes: r.regimes,
    groupIds: r.groupIds ?? [],
    clientIds: r.clientIds,
    excludedClientIds: r.excludedClientIds,
    requireAttachment: copy && !isOwner ? false : (r.requireAttachment ?? false),
  };
}

const num = (v: string) => (v.trim() === '' ? null : Number(v));

export function recurringInputFromForm(f: RecurringForm): RecurringTaskInput {
  return {
    name: f.name,
    description: f.description.trim() || null,
    period: f.period,
    departmentId: f.departmentId,
    categoryId: f.categoryId || null,
    assigneeId: f.assigneeId,
    dueDay: num(f.dueDay) as number,
    dueMonth: num(f.dueMonth),
    // Fixed rule of the office (3 days before the legal deadline): no field in the form.
    targetDaysBefore: recurringTargetDays(f.period),
    nonBusinessDayRule: f.nonBusinessDayRule,
    referenceOffset: num(f.referenceOffset) ?? 1,
    regimes: f.regimes,
    groupIds: f.groupIds,
    clientIds: f.clientIds,
    excludedClientIds: f.excludedClientIds,
    startCompetence: f.startCompetence,
    endCompetence: f.endCompetence || null,
    requireAttachment: f.requireAttachment,
  };
}

export type RecurringErrors = Partial<Record<keyof RecurringForm, string>>;

/**
 * Validates with the contract's schema (department and default responsible are required since migration
 * 0024); the messages of the screen end with a period.
 */
export function validateRecurring(f: RecurringForm): RecurringErrors {
  const out: RecurringErrors = {};
  const parsed = recurringTaskInputSchema.safeParse(recurringInputFromForm(f));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof RecurringForm | undefined;
      if (!key || out[key]) continue;
      const msg = issue.message.includes('expected') || issue.message.includes('Invalid') ? 'Informe o prazo legal' : issue.message;
      out[key] = msg.endsWith('.') ? msg : `${msg}.`;
    }
  }
  return out;
}

interface RecurringTaskSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The recurring task (edit or read), a copy to duplicate, or null to create. */
  recurring: RecurringTask | null;
  duplicate?: boolean;
  options: TaskOptionsResponse | undefined;
  /** Administrators edit; the others read. */
  canEdit: boolean;
  loading?: boolean;
  /** Why it is read-only (role or subscription). */
  readOnlyReason?: string;
  onSaved?: (r: RecurringTask) => void;
  /** Regimes already checked when creating (the regime group's "Nova tarefa recorrente"). */
  initialRegimes?: TaxRegime[];
}

/**
 * Registry of a recurring task (spec §10.3), in five groups: what, when (periodicity, legal deadline,
 * target, non-business days, reference and the preview of the next 3 periods with holidays), term,
 * who and for which clients. Read-only for collaborators.
 */
export function RecurringTaskSheet({ open, onOpenChange, recurring, duplicate, options, canEdit, loading, readOnlyReason = ADMIN_ONLY_REASON, onSaved, initialRegimes }: RecurringTaskSheetProps) {
  const save = useSaveRecurring();
  const current = (options?.today ?? new Date().toISOString().slice(0, 10)).slice(0, 7);
  const editing = Boolean(recurring) && !duplicate;
  const readOnly = !canEdit;
  // "Anexo obrigatório para concluir": the owner's alone (the others see it, disabled).
  const { isOwner } = usePermissions();
  const [form, setForm] = useState<RecurringForm>(() =>
    recurring ? recurringFormOf(recurring, duplicate, isOwner) : { ...emptyRecurringForm(current), regimes: initialRegimes ?? [] },
  );
  const [errors, setErrors] = useState<RecurringErrors>({});
  const [showExceptions, setShowExceptions] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(recurring ? recurringFormOf(recurring, duplicate, isOwner) : { ...emptyRecurringForm(current), regimes: initialRegimes ?? [] });
    setErrors({});
    setShowExceptions(Boolean(recurring?.excludedClientIds.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, recurring?.id, duplicate]);

  const set = <K extends keyof RecurringForm>(key: K, value: RecurringForm[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const departments = options?.departments ?? [];

  async function submit() {
    const next = validateRecurring(form);
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      const saved = await save.mutateAsync({ id: editing ? recurring!.id : undefined, input: recurringInputFromForm(form) });
      toast.success(editing ? 'Tarefa recorrente salva.' : 'Tarefa recorrente criada.');
      onSaved?.(saved);
      onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiRequestError) {
        const fields = error.fieldErrors();
        if (Object.keys(fields).length) setErrors(Object.fromEntries(Object.entries(fields).map(([k, m]) => [k, m.endsWith('.') ? m : `${m}.`])) as RecurringErrors);
      }
      toastError(error);
    }
  }

  const title = readOnly && recurring ? recurring.name : editing ? 'Editar tarefa recorrente' : duplicate ? 'Duplicar tarefa recorrente' : 'Nova tarefa recorrente';

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      width="lg"
      footer={
        readOnly ? (
          <>
            <p className="mr-auto text-caption text-muted">{readOnlyReason}</p>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Fechar
            </Button>
          </>
        ) : (
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button loading={save.isPending} onClick={() => void submit()}>
              Salvar tarefa recorrente
            </Button>
          </div>
        )
      }
    >
      {loading || !options ? (
        <SkeletonRows rows={8} />
      ) : (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {/* Same order as the standalone task: name, description, who, then when and for which clients. */}
          <Field label="Nome*" error={errors.name}>
            <Input
              data-autofocus
              disabled={readOnly}
              maxLength={200}
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="Ex.: DCTFWeb, DAS do Simples, Folha de pagamento"
            />
          </Field>
          <Field label="Descrição">
            <Textarea disabled={readOnly} rows={2} maxLength={5000} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="Opcional" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Responsável*" error={errors.assigneeId}>
              <MemberPicker
                value={form.assigneeId}
                onChange={(v) => {
                  set('assigneeId', v);
                  // Like the standalone task: the department follows the responsible when it is still empty.
                  const dept = options.members.find((m) => m.id === v)?.department?.id;
                  if (dept && !form.departmentId) set('departmentId', dept);
                }}
                members={options.members}
                meFirst
                placeholder="Escolha o responsável"
                departmentId={form.departmentId || undefined}
                disabled={readOnly}
              />
            </Field>
            {/* Required (migration 0024): without departments registered, the field says how to go on. */}
            <Field label="Departamento*" error={errors.departmentId ?? (departments.length ? undefined : 'Cadastre um departamento em Cadastros antes.')}>
              <Select disabled={readOnly || departments.length === 0} value={form.departmentId} onChange={(e) => set('departmentId', e.target.value)}>
                <option value="">{departments.length ? 'Escolha o departamento' : 'Nenhum departamento cadastrado'}</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Categoria">
            <Select disabled={readOnly} value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
              <option value="">Sem categoria</option>
              {options.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <RequireAttachmentField checked={form.requireAttachment} disabled={readOnly || !isOwner} onChange={(v) => set('requireAttachment', v)} />

          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-fg">Periodicidade*</span>
            <div className="hidden sm:block">
              <SegmentedControl<RecurrencePeriod>
                size="sm"
                ariaLabel="Periodicidade"
                value={form.period}
                onChange={(p) => !readOnly && set('period', p)}
                options={PERIOD_OPTIONS}
              />
            </div>
            <Select className="sm:hidden" wrapperClassName="sm:hidden" aria-label="Periodicidade" disabled={readOnly} value={form.period} onChange={(e) => set('period', e.target.value as RecurrencePeriod)}>
              {PERIOD_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <DueFields form={form} errors={errors} readOnly={readOnly} set={set} />
            {form.period !== 'weekly' ? (
              <Field label="Competência de referência">
                <Select disabled={readOnly} value={form.referenceOffset} onChange={(e) => set('referenceOffset', e.target.value)}>
                  {Array.from({ length: MAX_REFERENCE_OFFSET + 1 }, (_, i) => (
                    <option key={i} value={String(i)}>
                      {referenceOptionLabel(i)}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-fg">Se cair em dia não útil</span>
            <NonBusinessField value={form.nonBusinessDayRule} onChange={(v) => set('nonBusinessDayRule', v)} disabled={readOnly} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Começa em">
              <Select disabled={readOnly} value={form.startCompetence} onChange={(e) => set('startCompetence', e.target.value)}>
                {competenceOptions(current).map((m) => (
                  <option key={m} value={m}>
                    {formatMonthKey(m)}
                    {m === current ? ' (atual)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Encerra em" error={errors.endCompetence}>
              <Select disabled={readOnly} value={form.endCompetence} onChange={(e) => set('endCompetence', e.target.value)}>
                <option value="">Sem data para encerrar</option>
                {competenceOptions(form.startCompetence, 0, 36).map((m) => (
                  <option key={m} value={m}>
                    {formatMonthKey(m)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <ClientsField
            form={form}
            errors={errors}
            options={options}
            readOnly={readOnly}
            set={set}
            showExceptions={showExceptions}
            onShowExceptions={() => setShowExceptions(true)}
          />
        </form>
      )}
    </Sheet>
  );
}

type Setter = <K extends keyof RecurringForm>(key: K, value: RecurringForm[K]) => void;

/** "Anexo obrigatório para concluir": an occurrence concludes only with an attachment. */
function RequireAttachmentField({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex min-h-9 items-center gap-3">
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
      <label htmlFor={id} className={disabled ? 'text-body-sm text-muted' : 'cursor-pointer text-body-sm text-fg'}>
        Anexo obrigatório para concluir
      </label>
    </div>
  );
}

/** Legal deadline by periodicity: the weekday, the day, or the day and the (first) month. */
function DueFields({ form, errors, readOnly, set }: { form: RecurringForm; errors: RecurringErrors; readOnly: boolean; set: Setter }) {
  if (form.period === 'weekly') {
    return (
      <Field label="Prazo legal*" error={errors.dueDay}>
        <Select disabled={readOnly} value={Number(form.dueDay) <= 7 ? form.dueDay : ''} onChange={(e) => set('dueDay', e.target.value)}>
          <option value="">Escolha o dia da semana</option>
          {[1, 2, 3, 4, 5, 6, 7].map((d) => (
            <option key={d} value={String(d)}>
              {WEEKDAY_LABELS[d]}
            </option>
          ))}
        </Select>
      </Field>
    );
  }
  const daySelect = <DueDayField disabled={readOnly} aria-label="Dia do prazo legal" placeholder="Dia" value={form.dueDay} onChange={(v) => set('dueDay', v)} />;
  if (form.period === 'monthly') {
    return (
      <Field label="Prazo legal*" error={errors.dueDay}>
        {daySelect}
      </Field>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-caption font-medium text-fg">Prazo legal*</span>
      <div className="grid gap-2 sm:grid-cols-2">
        {daySelect}
        <AnchorMonthField
          annual={form.period === 'annual'}
          placeholder
          disabled={readOnly}
          aria-label={form.period === 'annual' ? 'Mês do prazo legal' : '1º mês do prazo legal'}
          value={form.dueMonth}
          onChange={(v) => set('dueMonth', v)}
        />
      </div>
      {errors.dueDay || errors.dueMonth ? (
        <p role="alert" className="text-mini font-medium text-danger">
          {errors.dueDay ?? errors.dueMonth}
        </p>
      ) : null}
    </div>
  );
}

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** Regimes, specific clients and exceptions. */
function ClientsField({
  form,
  errors,
  options,
  readOnly,
  set,
  showExceptions,
  onShowExceptions,
}: {
  form: RecurringForm;
  errors: RecurringErrors;
  options: TaskOptionsResponse;
  readOnly: boolean;
  set: Setter;
  showExceptions: boolean;
  onShowExceptions: () => void;
}) {
  const [search, setSearch] = useState('');
  const active = options.clients.filter((c) => c.status === 'active').sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const visible = active.filter((c) => !search || normalize(c.name).includes(normalize(search)) || normalize(c.legalName).includes(normalize(search)));
  const regimeCount = (r: TaxRegime) => active.filter((c) => c.taxRegime === r).length;
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  const groups = useClientGroups().data?.data ?? [];
  const groupMembers = new Set(groups.filter((g) => form.groupIds.includes(g.id)).flatMap((g) => g.clientIds));
  const activeIn = (ids: string[]) => active.filter((c) => ids.includes(c.id)).length;
  const exceptionCandidates = options.clients.filter(
    (c) => (form.regimes.includes(c.taxRegime) || groupMembers.has(c.id)) && !form.excludedClientIds.includes(c.id),
  );

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span className="text-caption font-medium text-fg">Regimes e grupos</span>
        <div className="grid gap-1 sm:grid-cols-2">
          {groups.map((g) => (
            <label key={g.id} className="flex min-h-9 items-center gap-2.5 rounded-md px-1 text-body-sm text-fg">
              <Checkbox
                disabled={readOnly}
                checked={form.groupIds.includes(g.id)}
                onCheckedChange={(on) => set('groupIds', on ? [...form.groupIds, g.id] : form.groupIds.filter((x) => x !== g.id))}
                aria-label={`${g.name} (grupo)`}
              />
              <span className="min-w-0">
                {g.name} <Badge tone="neutral">grupo</Badge>{' '}
                <span className="text-muted">· {activeIn(g.clientIds)} {activeIn(g.clientIds) === 1 ? 'cliente ativo' : 'clientes ativos'}</span>
              </span>
            </label>
          ))}
          {TAX_REGIMES.map((r) => (
            <label key={r} className="flex min-h-9 items-center gap-2.5 rounded-md px-1 text-body-sm text-fg">
              <Checkbox
                disabled={readOnly}
                checked={form.regimes.includes(r)}
                onCheckedChange={(on) => set('regimes', on ? [...form.regimes, r] : form.regimes.filter((x) => x !== r))}
                aria-label={`${TAX_REGIME_LABELS[r]} (regime)`}
              />
              <span className="min-w-0">
                {TAX_REGIME_LABELS[r]} <Badge tone="neutral">regime</Badge>{' '}
                <span className="text-muted">· {regimeCount(r)} {regimeCount(r) === 1 ? 'cliente ativo' : 'clientes ativos'}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-caption font-medium text-fg">Clientes específicos</span>
          <span className="flex items-center gap-1 text-caption text-muted">
            <span className="tabular">{form.clientIds.length} selecionados</span>
            {!readOnly ? (
              <>
                <Button variant="ghost" size="xs" onClick={() => set('clientIds', [...new Set([...form.clientIds, ...visible.map((c) => c.id)])].filter((id) => !form.excludedClientIds.includes(id)))}>
                  Marcar os visíveis
                </Button>
                <Button variant="ghost" size="xs" onClick={() => set('clientIds', [])}>
                  Limpar
                </Button>
              </>
            ) : null}
          </span>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar cliente" aria-label="Buscar cliente específico" className="h-9 pl-9 text-caption" />
        </div>
        <ul className="scrollbar-thin max-h-72 overflow-y-auto rounded-lg border border-border p-1">
          {visible.map((c) => (
            <li key={c.id}>
              <label className="flex min-h-9 items-center gap-2.5 rounded-md px-2 text-body-sm hover:bg-surface-muted">
                <Checkbox
                  disabled={readOnly || form.excludedClientIds.includes(c.id)}
                  checked={form.clientIds.includes(c.id)}
                  onCheckedChange={(on) => set('clientIds', toggle(form.clientIds, c.id, on))}
                  aria-label={c.name}
                />
                <span className="min-w-0 flex-1 truncate text-fg">{c.name}</span>
                <span className="shrink-0 text-caption text-muted">{TAX_REGIME_LABELS[c.taxRegime]}</span>
              </label>
            </li>
          ))}
          {visible.length === 0 ? <li className="px-2 py-3 text-center text-caption text-muted">Nenhum cliente encontrado</li> : null}
        </ul>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-caption font-medium text-fg">Exceções</span>
        {form.excludedClientIds.length ? (
          <ul className="flex flex-col">
            {form.excludedClientIds.map((id) => {
              const c = options.clients.find((x) => x.id === id);
              return (
                <li key={id} className="flex min-h-9 items-center gap-2 rounded-md px-2 hover:bg-surface-muted">
                  <span className="min-w-0 flex-1 truncate text-body-sm text-fg">{c?.name ?? 'Cliente'}</span>
                  <span className="text-caption text-muted">{c ? TAX_REGIME_LABELS[c.taxRegime] : ''}</span>
                  {!readOnly ? (
                    <Button variant="ghost" size="icon-sm" aria-label={`Tirar ${c?.name ?? 'cliente'} das exceções`} onClick={() => set('excludedClientIds', form.excludedClientIds.filter((x) => x !== id))}>
                      <X />
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {!readOnly ? (
          showExceptions ? (
            <ClientPicker
              value=""
              onChange={(v) => v && set('excludedClientIds', [...new Set([...form.excludedClientIds, v])])}
              clients={exceptionCandidates}
              placeholder={exceptionCandidates.length ? 'Adicionar cliente às exceções' : 'Escolha um regime ou grupo antes'}
              disabled={exceptionCandidates.length === 0}
              aria-label="Adicionar exceção"
            />
          ) : (
            <Button variant="ghost" size="sm" className="self-start" onClick={onShowExceptions}>
              <Plus /> Adicionar exceção
            </Button>
          )
        ) : form.excludedClientIds.length === 0 ? (
          <p className="text-body-sm text-subtle">Nenhuma exceção.</p>
        ) : null}
        {errors.excludedClientIds ? (
          <p role="alert" className="text-mini font-medium text-danger">
            {errors.excludedClientIds}
          </p>
        ) : null}
      </div>

      {errors.regimes ? (
        <p role="alert" className="text-body-sm text-danger">
          {errors.regimes}
        </p>
      ) : null}
    </>
  );
}

interface EndRecurringDialogProps {
  recurring: RecurringTask | null;
  current: MonthKey;
  onOpenChange: (open: boolean) => void;
}

/** "Encerrar" (spec §10.3): the last competence with tasks; the history stays. */
export function EndRecurringDialog({ recurring, current, onOpenChange }: EndRecurringDialogProps) {
  const save = useSaveRecurring();
  const [last, setLast] = useState<MonthKey>(current);
  useEffect(() => {
    if (recurring) setLast(current);
  }, [recurring, current]);
  if (!recurring) return null;
  const after = addMonthKey(last, 1);
  const afterName = competenceName(after);

  async function confirm() {
    if (!recurring) return;
    const previous = recurring.endCompetence;
    try {
      await save.mutateAsync({ id: recurring.id, input: recurringInputOf(recurring, { endCompetence: last }) });
      onOpenChange(false);
      toast(`${recurring.name} encerrada a partir de ${afterName.split(' ')[0]}.`, {
        duration: 6000,
        action: {
          label: 'Desfazer',
          onClick: () => void save.mutateAsync({ id: recurring.id, input: recurringInputOf(recurring, { endCompetence: previous }) }).catch(toastError),
        },
      });
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title={`Encerrar “${recurring.name}”`}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button loading={save.isPending} onClick={() => void confirm()}>
            Encerrar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Última competência">
          <Select value={last} onChange={(e) => setLast(e.target.value)}>
            {competenceOptions(current, 0, 12)
              .filter((m) => m >= recurring.startCompetence)
              .map((m) => (
                <option key={m} value={m}>
                  {formatMonthKey(m)}
                  {m === current ? ' (atual)' : ''}
                </option>
              ))}
          </Select>
        </Field>
        <p className="text-body-sm text-fg">
          A partir de {afterName}, {recurring.name} não gera mais tarefas. {competenceName(last).split(' ')[0]!.replace(/^./, (c) => c.toUpperCase())} e os meses anteriores
          continuam na auditoria e nos relatórios.
        </p>
      </div>
    </Modal>
  );
}
