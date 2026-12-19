// Tasks (Effy's "solicitações"): CRUD, the list with its summary, the status change (conclude,
// reopen, move on the board, undo), subtasks, comments, the history and the recent activity.
//
// Rules ported from Effy's task.service:
// - every task has a responsible and a department (migration 0024): the department is derived from the
//   assignee (the chosen one when the assignee has none); a recurring occurrence belongs to its recurring
//   task's department; neither can be removed afterwards (reopening a closed task whose responsible left
//   gives it to who reopens);
// - concluding records who/when on the server, only on the transition to `done`; leaving `done`
//   clears both; "Atrasada" is derived (open + due date before today), never stored;
// - concluding a process step activates the next one (flow-engine.ts, idempotent);
// - every member works on tasks; deleting one is for administrators.
// Recurring occurrences are tasks too (one per client and period, generation.ts): the list shows them
// aggregated (`occurrences`) and counts them one per client; their registry fields are locked (they come
// from the recurring task), and reopening a concluded one is only for who concluded it or an
// administrator, with a reason (the audit record). Every write leaves an entry in the history.
// Any task may repeat (`recurrence`, migration 0019; task-recurrence.ts): it becomes the first occurrence
// of a recurring task of origin `task`, listed as tasks; its series is changed with `applyTo: 'series'` or
// a new `recurrence`, and ended with `recurrence: null`. The reopening rule above is the registry's only.
// Every statement filters by the workspace, even after an ownership check (test/tasks-scope.test.ts);
// free text is encrypted per field (encrypted-text.ts).

import { chargeOnCompletion, undoChargeOfTask } from '../service-billing/service';
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, lte, sql, type SQL } from 'drizzle-orm';
import {
  addDays,
  addMonthKey,
  isOpenTaskStatus,
  monthKey,
  monthRange,
  TASK_STATUSES,
  type ISODate,
  type MonthKey,
  type TaskActivityItem,
  type TaskComment,
  type taskCommentInputSchema,
  type TaskDetail,
  type TaskDueBucket,
  type TaskFieldChange,
  type TaskHistoryResponse,
  type taskInputSchema,
  type TaskListResponse,
  type TaskListSummary,
  type TaskLockedField,
  type TaskMemberRef,
  type taskQuerySchema,
  type TaskStatus,
  type TaskStatusChangeResponse,
  type TaskStatusCount,
  type TaskSubtask,
  type subtaskInputSchema,
  type subtaskUpdateSchema,
  type taskUpdateSchema,
} from '@effinance/shared';
import type { z } from 'zod';
import { contacts, recurringTasks, taskCategories, taskComments, taskEvents, taskFlowSteps, taskSubtasks, tasks, type TaskRow } from '../../db/schema';
import { now } from '../../lib/clock';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors';
import { likePattern } from '../../lib/sql';
import { assertCanEditTask, canChangeStatus, canEditTask, type TaskContext } from './access';
import { listAttachments } from './attachments';
import {
  decryptTaskText,
  encryptTaskText,
  RECURRING_DESCRIPTION,
  TASK_COMMENT_TEXT,
  TASK_DESCRIPTION,
} from './encrypted-text';
import { HISTORY_LIMIT, recordEvent, recordEvents, toHistoryItem, type EventInput } from './events';
import { advanceOnCompletion, beforeStepReopens, flowOfTask } from './flow-engine';
import { defaultWindow, ensureOccurrences, syncOpenOccurrences } from './generation';
import { aggregateOccurrences, canReopenOccurrence } from './occurrences';
import {
  assertCanManageSeries,
  assertClientActiveIn,
  deleteTaskSeries,
  endedAt,
  firstOccurrenceOf,
  generateSeries,
  insertSeries,
  loadTaskSeries,
  moveSeriesClient,
  occurrenceColumns,
  REGISTRY_SERIES_MESSAGE,
  rekeyOccurrence,
  revertToStandalone,
  seriesRule,
  storedRule,
  toTaskRecurrence,
  updateSeries,
  type SeriesFields,
  type SeriesRule,
  type TaskRecurrenceRule,
} from './task-recurrence';
import {
  assertMember,
  clientRef,
  departmentNames,
  departmentOfMember,
  getDepartmentOrThrow,
  getTaskCategoryOrThrow,
  getTaskClientOrThrow,
  memberRef,
  myName,
  personRef,
  requiredMemberRef,
  resolveTaskDepartment, clientDisplayName } from './shared';
import {
  bucketSql,
  CLOSED_SQL,
  defaultOrder,
  NOT_OCCURRENCE_SQL,
  OCCURRENCE_SQL,
  OPEN_SQL,
  overdueRef,
  priorityRank,
  ROW_SQL,
  selectTask,
  selectTasks,
  visibleSeriesSql,
  WORK_DATE,
} from './task-rows';

type TaskInput = z.output<typeof taskInputSchema>;
type TaskPatch = z.output<typeof taskUpdateSchema>;
type TaskQuery = z.output<typeof taskQuerySchema>;
type SubtaskInput = z.output<typeof subtaskInputSchema>;
type SubtaskPatch = z.output<typeof subtaskUpdateSchema>;
type CommentInput = z.output<typeof taskCommentInputSchema>;

/** Fields an occurrence takes from its recurring task (PATCH answers 422 for them). */
const OCCURRENCE_LOCKED: TaskLockedField[] = ['title', 'clientId', 'categoryId', 'departmentId', 'startDate', 'dueDate', 'startTime', 'endTime'];

/** The author of a conclusion may undo it without a reason within this window ("Desfazer"). */
export const UNDO_WINDOW_MS = 15 * 60_000;

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/** A task of the request's workspace, by id. */
function taskKey(ctx: Pick<TaskContext, 'workspaceId'>, id: string): SQL {
  return and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, id))!;
}

export async function getTaskRowOrThrow(
  ctx: Pick<TaskContext, 'db' | 'workspaceId'>,
  id: string,
): Promise<TaskRow> {
  const [row] = await ctx.db.select().from(tasks).where(taskKey(ctx, id));
  if (!row) throw new NotFoundError('Tarefa não encontrada');
  return row;
}

/** A concluded occurrence of the registry is an audit record; anything else reopens freely. */
function canReopen(ctx: TaskContext, row: Pick<TaskRow, 'status' | 'completedBy' | 'occurrenceOrigin'>): boolean {
  if (isOpenTaskStatus(row.status)) return false;
  return row.occurrenceOrigin === 'registry' && row.status === 'done' ? canReopenOccurrence(ctx, row) : true;
}

export async function getTaskDetail(ctx: TaskContext, id: string): Promise<TaskDetail> {
  const task = await selectTask(ctx, id);
  if (!task) throw new NotFoundError('Tarefa não encontrada');
  const [row] = await ctx.db
    .select({
      description: tasks.description,
      completedBy: tasks.completedBy,
      occurrenceOrigin: tasks.occurrenceOrigin,
      assigneeId: tasks.assigneeId,
      createdBy: tasks.createdBy,
    })
    .from(tasks)
    .where(taskKey(ctx, id));
  const series = task.occurrence?.origin === 'task' ? await loadTaskSeries(ctx, task.occurrence.recurringTaskId) : null;
  const [subtasks, comments, attachments, flowProgress, recurrence] = await Promise.all([
    ctx.db
      .select()
      .from(taskSubtasks)
      .where(and(eq(taskSubtasks.workspaceId, ctx.workspaceId), eq(taskSubtasks.taskId, id)))
      .orderBy(asc(taskSubtasks.createdAt), asc(taskSubtasks.id)),
    ctx.db
      .select()
      .from(taskComments)
      .where(and(eq(taskComments.workspaceId, ctx.workspaceId), eq(taskComments.taskId, id)))
      .orderBy(asc(taskComments.createdAt), asc(taskComments.id)),
    listAttachments(ctx, id),
    task.flow ? flowOfTask(ctx, id) : Promise.resolve(null),
    series ? toTaskRecurrence(ctx, series) : Promise.resolve(null),
  ]);
  const canEdit = canEditTask(ctx, { assigneeId: row?.assigneeId ?? null, createdBy: row?.createdBy ?? null });
  const [description, texts] = await Promise.all([
    decryptTaskText(ctx.cipher, TASK_DESCRIPTION, row?.description ?? null),
    Promise.all(comments.map((c) => decryptTaskText(ctx.cipher, TASK_COMMENT_TEXT, c.text))),
  ]);
  return {
    ...task,
    description,
    subtasks: subtasks.map(toSubtask),
    comments: comments.map((c, i) => toComment(ctx, c, texts[i]!)),
    attachments,
    flowProgress,
    lockedFields: task.occurrence ? OCCURRENCE_LOCKED : [],
    canEdit,
    canReopen:
      canEdit &&
      canReopen(ctx, {
        status: task.status,
        completedBy: row?.completedBy ?? null,
        occurrenceOrigin: row?.occurrenceOrigin ?? null,
      }),
    recurrence,
  };
}

function toSubtask(row: typeof taskSubtasks.$inferSelect): TaskSubtask {
  return { id: row.id, title: row.title, done: row.done, createdAt: row.createdAt.toISOString() };
}

/** `text` is the decrypted comment (the row holds the ciphertext). */
function toComment(
  ctx: TaskContext,
  row: typeof taskComments.$inferSelect,
  text: string,
): TaskComment {
  return {
    id: row.id,
    author: personRef(ctx, row.authorId, row.authorName),
    text,
    isYours: row.authorId === ctx.userId,
    canDelete: ctx.permissions.deleteTasks || row.authorId === ctx.userId,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

interface Filters {
  /** Every filter except the situation/status, the due-date group and `closedFrom`. */
  base: SQL[];
  /** Only the scope (Minhas / Meu departamento). */
  scope: SQL | undefined;
  situation: SQL | undefined;
  bucket: SQL | undefined;
  closed: SQL | undefined;
  /** A date filter was given (month, due date or range). */
  dated: boolean;
}

// Outer columns spelled out: Drizzle leaves them unqualified in a single-table select (pitfall #11).
const IN_FLOW = sql`exists (select 1 from task_flow_steps fs where fs.workspace_id = tasks.workspace_id and fs.task_id = tasks.id)`;

function buildFilters(ctx: TaskContext, q: TaskQuery, myDepartment: string | null): Filters {
  const scope =
    q.scope === 'mine'
      ? eq(tasks.assigneeId, ctx.userId)
      : q.scope === 'department'
        ? myDepartment
          ? eq(tasks.departmentId, myDepartment)
          : sql`false`
        : undefined;
  const base: SQL[] = [eq(tasks.workspaceId, ctx.workspaceId)];
  // `occurrences=false`: no aggregated occurrences (the registry's); tasks' recurrences are tasks.
  if (!q.occurrences) base.push(ROW_SQL);
  if (scope) base.push(scope);
  if (q.clientId)
    base.push(q.clientId === 'internal' ? isNull(tasks.clientId) : eq(tasks.clientId, q.clientId));
  if (q.assigneeId)
    base.push(
      eq(tasks.assigneeId, q.assigneeId),
    );
  if (q.departmentId) base.push(eq(tasks.departmentId, q.departmentId));
  if (q.categoryId) base.push(eq(tasks.categoryId, q.categoryId));
  if (q.priority) base.push(eq(tasks.priority, q.priority));
  if (q.requestChannel)
    base.push(q.requestChannel === 'any' ? isNotNull(tasks.requestChannel) : eq(tasks.requestChannel, q.requestChannel));
  if (q.kind === 'recurring') base.push(OCCURRENCE_SQL);
  if (q.kind === 'flow') base.push(NOT_OCCURRENCE_SQL, IN_FLOW);
  if (q.kind === 'standalone') base.push(NOT_OCCURRENCE_SQL, sql`not ${IN_FLOW}`);
  if (q.month) {
    const { from, to } = monthRange(q.month);
    base.push(gte(tasks.dueDate, from), lte(tasks.dueDate, to));
  }
  if (q.dueDate) base.push(eq(tasks.dueDate, q.dueDate));
  if (q.dueFrom) base.push(gte(tasks.dueDate, q.dueFrom));
  if (q.dueTo) base.push(lte(tasks.dueDate, q.dueTo));
  if (q.search) base.push(ilike(tasks.title, likePattern(q.search)));

  const situations: SQL[] = [];
  if (q.situation === 'open') situations.push(OPEN_SQL);
  if (q.situation === 'overdue')
    situations.push(sql`${OPEN_SQL} and ${tasks.dueDate} < ${ctx.today}`);
  if (q.situation === 'waiting') situations.push(eq(tasks.status, 'waiting_client'));
  if (q.situation === 'done') situations.push(CLOSED_SQL);
  if (q.status) situations.push(eq(tasks.status, q.status));
  return {
    base,
    scope,
    situation: situations.length ? and(...situations) : undefined,
    bucket: q.dueBucket ? and(OPEN_SQL, bucketSql(q.dueBucket, ctx.today)) : undefined,
    closed: q.closedFrom
      ? sql`(not (${CLOSED_SQL}) or (coalesce(${tasks.completedAt}, ${tasks.updatedAt}) at time zone 'America/Sao_Paulo')::date >= ${q.closedFrom})`
      : undefined,
    dated: Boolean(q.month || q.dueDate || q.dueFrom || q.dueTo),
  };
}

const count = (cond: SQL) => sql<number>`count(*) filter (where ${cond})`.mapWith(Number);

export async function listTasks(ctx: TaskContext, q: TaskQuery): Promise<TaskListResponse> {
  if (q.occurrences) await ensureOccurrences(ctx, q.month ? [q.month] : defaultWindow(ctx.today));
  const myDepartment =
    q.scope === 'department' ? await departmentOfMember(ctx.db, ctx.workspaceId, ctx.userId) : null;
  const f = buildFilters(ctx, q, myDepartment);
  const current = monthKey(ctx.today);
  // Occurrences are generated ahead (generation.ts); without a date filter the list goes up to the next
  // competence only, so obligations two months away do not swell "Em aberto" and "Mais tarde".
  if (!f.dated) {
    f.base.push(sql`(${tasks.recurringTaskId} is null or ${tasks.competence} <= ${addMonthKey(current, 1)})`);
    // A task's recurrence shows the next 7 days and its next open occurrence (not months of a daily one).
    f.base.push(visibleSeriesSql(ctx.today));
  }
  // The registry's occurrences are listed aggregated (`occurrences`), never as rows of the page.
  const pageWhere = and(...f.base, ROW_SQL, f.situation, f.bucket, f.closed);
  const order =
    q.situation === 'done'
      ? [sql`coalesce(${tasks.completedAt}, ${tasks.updatedAt}) desc`, sql`${tasks.id}`]
      : defaultOrder(ctx.today);
  const summaryMonth = q.month ?? monthKey(ctx.today);
  const { from: monthFrom, to: monthTo } = monthRange(summaryMonth);
  const week = addDays(ctx.today, 7);
  const t = ctx.today;
  const grouped = and(OPEN_SQL, f.situation ?? sql`true`);
  const closedOk = f.closed ?? sql`true`;
  const notOverdue = sql`${tasks.dueDate} >= ${t}`;
  // Without a date filter, the aggregated occurrences are the open ones and those of the recent window.
  const occurrenceWindow = f.dated ? undefined : sql`(${OPEN_SQL} or ${tasks.competence} >= ${addMonthKey(current, -2)})`;

  const [items, [totals], [agg], byAssigneeRows, byClientRows, byDepartmentRows, departments, [oldest], monthRows, occurrences] =
    await Promise.all([
      selectTasks(ctx, {
        where: pageWhere,
        orderBy: order,
        limit: q.pageSize,
        offset: (q.page - 1) * q.pageSize,
      }),
      ctx.db
        .select({ total: sql<number>`count(*)`.mapWith(Number) })
        .from(tasks)
        .where(pageWhere),
      ctx.db
        .select({
          open: count(OPEN_SQL),
          overdue: count(sql`${OPEN_SQL} and ${tasks.dueDate} < ${t}`),
          targetMissed: count(sql`${OPEN_SQL} and ${bucketSql('targetMissed', t)}`),
          dueToday: count(sql`${OPEN_SQL} and ${WORK_DATE} = ${t} and ${notOverdue}`),
          dueNext7: count(sql`${OPEN_SQL} and ${WORK_DATE} > ${t} and ${WORK_DATE} <= ${week}`),
          waiting: count(eq(tasks.status, 'waiting_client')),
          monthDue: count(sql`${tasks.dueDate} between ${monthFrom} and ${monthTo}`),
          monthDone: count(
            sql`${tasks.dueDate} between ${monthFrom} and ${monthTo} and ${CLOSED_SQL}`,
          ),
          gOverdue: count(sql`${grouped} and ${bucketSql('overdue', t)}`),
          gTargetMissed: count(sql`${grouped} and ${bucketSql('targetMissed', t)}`),
          gToday: count(sql`${grouped} and ${bucketSql('today', t)}`),
          gNext7: count(sql`${grouped} and ${bucketSql('next7Days', t)}`),
          gLater: count(sql`${grouped} and ${bucketSql('later', t)}`),
          gNone: count(sql`${grouped} and ${bucketSql('noDueDate', t)}`),
          sTodo: count(sql`${tasks.status} = 'todo' and ${closedOk}`),
          sInProgress: count(sql`${tasks.status} = 'in_progress' and ${closedOk}`),
          sWaiting: count(sql`${tasks.status} = 'waiting_client' and ${closedOk}`),
          sDone: count(sql`${tasks.status} = 'done' and ${closedOk}`),
          sCanceled: count(sql`${tasks.status} = 'canceled' and ${closedOk}`),
          oTodo: count(sql`${tasks.status} = 'todo' and ${tasks.dueDate} < ${t}`),
          oInProgress: count(sql`${tasks.status} = 'in_progress' and ${tasks.dueDate} < ${t}`),
          oWaiting: count(sql`${tasks.status} = 'waiting_client' and ${tasks.dueDate} < ${t}`),
        })
        .from(tasks)
        .where(and(...f.base)),
      ctx.db
        .select({
          id: tasks.assigneeId,
          open: sql<number>`count(*)`.mapWith(Number),
          overdue: count(sql`${tasks.dueDate} < ${t}`),
        })
        .from(tasks)
        .where(and(...f.base, OPEN_SQL))
        .groupBy(tasks.assigneeId),
      ctx.db
        .select({
          id: tasks.clientId,
          name: contacts.name,
          tradeName: contacts.tradeName,
          open: sql<number>`count(*)`.mapWith(Number),
          overdue: count(sql`${tasks.dueDate} < ${t}`),
        })
        .from(tasks)
        .leftJoin(
          contacts,
          and(eq(contacts.workspaceId, tasks.workspaceId), eq(contacts.id, tasks.clientId)),
        )
        .where(and(...f.base, OPEN_SQL))
        .groupBy(tasks.clientId, contacts.name, contacts.tradeName),
      ctx.db
        .select({
          id: tasks.departmentId,
          open: sql<number>`count(*)`.mapWith(Number),
          overdue: count(sql`${tasks.dueDate} < ${t}`),
        })
        .from(tasks)
        .where(and(...f.base, OPEN_SQL))
        .groupBy(tasks.departmentId),
      departmentNames(ctx.db, ctx.workspaceId),
      selectTasks(ctx, {
        where: and(...f.base, OPEN_SQL, lt(tasks.dueDate, t)),
        orderBy: [asc(tasks.dueDate), sql`${priorityRank}`],
        limit: 1,
      }),
      ctx.db
        .selectDistinct({ month: sql<string>`to_char(${tasks.dueDate}, 'YYYY-MM')` })
        .from(tasks)
        .where(
          and(eq(tasks.workspaceId, ctx.workspaceId), sql`${tasks.dueDate} is not null`, f.scope, q.occurrences ? undefined : ROW_SQL),
        ),
      q.occurrences && q.kind !== 'standalone' && q.kind !== 'flow'
        ? aggregateOccurrences(ctx, and(...f.base, f.situation, f.bucket, f.closed, occurrenceWindow))
        : Promise.resolve([]),
    ]);
  const a = agg!;

  const summary: TaskListSummary = {
    month: summaryMonth,
    overdue: a.overdue,
    oldestOverdue: oldest ? overdueRef(oldest, t) : null,
    targetMissed: a.targetMissed,
    open: a.open,
    dueToday: a.dueToday,
    dueNext7Days: a.dueNext7,
    waitingClient: a.waiting,
    monthDue: a.monthDue,
    monthDone: a.monthDone,
    // Open items always have a responsible and a department (migration 0024); a null key cannot happen.
    openByAssignee: byAssigneeRows
      .filter((r): r is typeof r & { id: string } => r.id !== null)
      .map((r) => ({
        assignee: requiredMemberRef(ctx, r.id),
        open: r.open,
        overdue: r.overdue,
      }))
      .sort((x, y) => y.open - x.open || y.overdue - x.overdue),
    openByDepartment: byDepartmentRows
      .map((r) => ({
        department: { id: r.id, name: departments.get(r.id) ?? 'Departamento' },
        open: r.open,
        overdue: r.overdue,
      }))
      .sort((x, y) => y.open - x.open || y.overdue - x.overdue || x.department.name.localeCompare(y.department.name, 'pt-BR')),
    openByClient: byClientRows
      .map((r) => ({
        client: clientRef({ id: r.id, name: r.name, tradeName: r.tradeName }),
        open: r.open,
        overdue: r.overdue,
      }))
      .sort((x, y) => y.open - x.open || y.overdue - x.overdue),
  };
  const groups: Record<TaskDueBucket, number> = {
    overdue: a.gOverdue,
    targetMissed: a.gTargetMissed,
    today: a.gToday,
    next7Days: a.gNext7,
    later: a.gLater,
    noDueDate: a.gNone,
  };
  const byStatus = Object.fromEntries(
    TASK_STATUSES.map((st) => [st, { count: 0, overdue: 0 }]),
  ) as Record<TaskStatus, TaskStatusCount>;
  byStatus.todo = { count: a.sTodo, overdue: a.oTodo };
  byStatus.in_progress = { count: a.sInProgress, overdue: a.oInProgress };
  byStatus.waiting_client = { count: a.sWaiting, overdue: a.oWaiting };
  byStatus.done = { count: a.sDone, overdue: 0 };
  byStatus.canceled = { count: a.sCanceled, overdue: 0 };

  const months = new Set<MonthKey>(monthRows.map((r) => r.month));
  months.add(monthKey(t));
  return {
    items,
    total: totals?.total ?? 0,
    page: q.page,
    pageSize: q.pageSize,
    today: t,
    occurrences,
    summary,
    groups,
    byStatus,
    months: [...months].sort(),
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

interface DatesShape {
  startDate: string | null;
  dueDate: string | null;
  startTime: string | null;
  endTime: string | null;
}

/** The schema checks each request; the merged task is checked again (a PATCH sends one field). */
function assertDates(v: DatesShape) {
  if (v.startDate && v.dueDate && v.startDate > v.dueDate)
    throw new ValidationError('O início não pode ser depois do vencimento');
  if (v.endTime && !v.startTime) throw new ValidationError('Informe a hora de início');
  if (v.startTime && v.endTime && v.endTime <= v.startTime)
    throw new ValidationError('A hora de término deve ser posterior à de início');
  if ((v.startTime || v.endTime) && !v.dueDate)
    throw new ValidationError('Informe o vencimento para definir o horário');
}

async function assertRefs(
  ctx: TaskContext,
  refs: { clientId?: string | null; categoryId?: string | null; assigneeId?: string | null },
) {
  if (refs.clientId) await getTaskClientOrThrow(ctx.db, ctx.workspaceId, refs.clientId);
  if (refs.categoryId) await getTaskCategoryOrThrow(ctx.db, ctx.workspaceId, refs.categoryId);
  assertMember(ctx, refs.assigneeId);
}

/** Fields that record a status change (Effy's `camposDeConclusao`, plus where "Reabrir" goes back to). */
function statusFields(
  ctx: TaskContext,
  previous: Pick<TaskRow, 'status' | 'reopenStatus'> | null,
  next: TaskStatus,
) {
  const prev = previous?.status ?? null;
  const fields: Partial<typeof tasks.$inferInsert> = { status: next };
  if (next === 'done' && prev !== 'done') {
    fields.completedAt = now();
    fields.completedBy = ctx.userId;
    fields.completedByName = myName(ctx);
  }
  if (next !== 'done' && prev === 'done') {
    fields.completedAt = null;
    fields.completedBy = null;
    fields.completedByName = null;
  }
  if (isOpenTaskStatus(next)) fields.reopenStatus = null;
  else if (prev && isOpenTaskStatus(prev)) fields.reopenStatus = prev;
  else if (!prev || !previous?.reopenStatus) fields.reopenStatus = 'todo';
  return fields;
}

const personOf = (ctx: TaskContext, id: string | null) => {
  const m = id ? ctx.members.get(id) : undefined;
  return m ? { id: m.id, name: m.name } : null;
};

const PLAIN_FIELDS = ['title', 'priority', 'startDate', 'dueDate', 'startTime', 'endTime'] as const;

/** Before/after of the changed fields for the history (client and category by name; never the description). */
async function fieldChanges(ctx: TaskContext, current: TaskRow, patch: TaskPatch): Promise<TaskFieldChange[]> {
  const out: TaskFieldChange[] = [];
  for (const field of PLAIN_FIELDS) {
    const to = patch[field];
    if (to === undefined || to === current[field]) continue;
    out.push({ field, from: current[field] ?? null, to: to ?? null });
  }
  if (patch.clientId !== undefined && patch.clientId !== current.clientId) {
    const ids = [current.clientId, patch.clientId].filter((v): v is string => v !== null);
    const rows = ids.length
      ? await ctx.db
          .select({ id: contacts.id, name: contacts.name, tradeName: contacts.tradeName })
          .from(contacts)
          .where(and(eq(contacts.workspaceId, ctx.workspaceId), inArray(contacts.id, ids)))
      : [];
    const name = (id: string | null) => {
      const r = rows.find((x) => x.id === id);
      return r ? clientDisplayName(r) : null;
    };
    out.push({ field: 'clientId', from: name(current.clientId), to: name(patch.clientId) });
  }
  if (patch.categoryId !== undefined && patch.categoryId !== current.categoryId) {
    const ids = [current.categoryId, patch.categoryId].filter((v): v is string => v !== null);
    const rows = ids.length
      ? await ctx.db
          .select({ id: taskCategories.id, name: taskCategories.name })
          .from(taskCategories)
          .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), inArray(taskCategories.id, ids)))
      : [];
    const name = (id: string | null) => rows.find((x) => x.id === id)?.name ?? null;
    out.push({ field: 'categoryId', from: name(current.categoryId), to: name(patch.categoryId) });
  }
  return out;
}

export async function createTask(ctx: TaskContext, input: TaskInput): Promise<TaskDetail> {
  await assertRefs(ctx, input);
  const departmentId = await resolveTaskDepartment(ctx, input.assigneeId, input.departmentId);
  // With recurrence: the series first (the task is its first occurrence; its due date comes from the rule).
  const series = input.recurrence
    ? await startSeries(
        ctx,
        { ...input, departmentId },
        input.recurrence,
        input.dueDate ?? ctx.today,
      )
    : null;
  const [row] = await ctx.db
    .insert(tasks)
    .values({
      workspaceId: ctx.workspaceId,
      title: input.title,
      description: await encryptTaskText(ctx.cipher, TASK_DESCRIPTION, input.description),
      clientId: input.clientId,
      categoryId: input.categoryId,
      assigneeId: input.assigneeId,
      departmentId,
      priority: input.priority,
      requestChannel: input.requestChannel,
      startDate: input.startDate,
      dueDate: input.dueDate,
      startTime: input.startTime,
      endTime: input.endTime,
      ...(series?.occurrence ?? {}),
      createdBy: ctx.userId,
      createdByName: myName(ctx),
      createdAt: now(),
      updatedAt: now(),
      ...statusFields(ctx, null, input.status),
    })
    .returning({ id: tasks.id });
  await recordEvent(ctx, { taskId: row!.id, kind: 'created', data: { origin: 'manual', status: input.status } });
  if (series) await generateSeries(ctx, series.id);
  // Created already concluded (API): the priced category bills like a conclusion (audit 08/12/2026, A4).
  if (input.status === 'done') await chargeOnCompletion(ctx.db, ctx.workspaceId, row!.id, ctx.today, myName(ctx));
  return getTaskDetail(ctx, row!.id);
}

// ---------------------------------------------------------------------------
// Recurrence (task-recurrence.ts holds the series; these tie it to the task's own fields)
// ---------------------------------------------------------------------------

/**
 * Creates the series of a task (`recurrence` on create, or on a task without one): permission (theirs or
 * their department's, else `registry`), the rule, its first occurrence (whose client must be active then).
 * Returns the occurrence columns the task takes.
 */
async function startSeries(ctx: TaskContext, fields: SeriesFields, input: TaskRecurrenceRule, fallbackStart: string) {
  await assertCanManageSeries(ctx, fields);
  const rule = seriesRule(ctx, input, fallbackStart);
  const first = firstOccurrenceOf(rule);
  await assertClientActiveIn(ctx, fields.clientId, first.competence);
  const id = await insertSeries(ctx, fields, rule);
  return { id, occurrence: occurrenceColumns(id, first, fields.assigneeId) };
}

/** The fields of a task as its series takes them (the description decrypted). */
async function seriesFieldsOf(ctx: TaskContext, row: TaskRow): Promise<SeriesFields> {
  return {
    title: row.title,
    description: await decryptTaskText(ctx.cipher, TASK_DESCRIPTION, row.description),
    clientId: row.clientId,
    categoryId: row.categoryId,
    // A closed task whose responsible left: the series goes to who repeats it.
    assigneeId: row.assigneeId ?? ctx.userId,
    departmentId: row.departmentId,
    priority: row.priority,
    startTime: row.startTime,
    endTime: row.endTime,
  };
}

/** A standalone task gets a recurrence: it becomes the first occurrence of a new series. */
async function convertToSeries(ctx: TaskContext, id: string, input: TaskRecurrenceRule): Promise<void> {
  const [step] = await ctx.db
    .select({ id: taskFlowSteps.id })
    .from(taskFlowSteps)
    .where(and(eq(taskFlowSteps.workspaceId, ctx.workspaceId), eq(taskFlowSteps.taskId, id)))
    .limit(1);
  if (step) throw new ValidationError('Etapas de processo não se repetem.');
  const row = await getTaskRowOrThrow(ctx, id);
  const series = await startSeries(ctx, await seriesFieldsOf(ctx, row), input, row.dueDate ?? ctx.today);
  await ctx.db.update(tasks).set(series.occurrence).where(taskKey(ctx, id));
  const changes: TaskFieldChange[] =
    row.dueDate !== series.occurrence.dueDate ? [{ field: 'dueDate', from: row.dueDate, to: series.occurrence.dueDate }] : [];
  await recordEvent(ctx, { taskId: id, kind: 'updated', data: { fields: ['recurrence'], changes } });
  await generateSeries(ctx, series.id);
}

/**
 * Series edit from one of its occurrences (`applyTo: 'series'`, a new `recurrence`, or `recurrence: null`
 * to end it here): the series takes the fields sent, this occurrence takes them at once, and the
 * not-started ones from the current competence on follow (`syncOpenOccurrences`). Dates come from the rule.
 */
async function updateSeriesFromTask(ctx: TaskContext, current: TaskRow, patch: TaskPatch): Promise<TaskDetail> {
  const dates = (['startDate', 'dueDate'] as const).filter((k) => patch[k] !== undefined);
  if (dates.length > 0) throw new ValidationError('As datas vêm da recorrência: altere a regra.', { fields: dates });
  const series = await loadTaskSeries(ctx, current.recurringTaskId!);
  const def = series.row;
  await assertCanManageSeries(ctx, { assigneeId: def.defaultAssigneeId, departmentId: def.departmentId });
  if (patch.recurrence === null && (await revertToStandalone(ctx, current))) {
    await recordEvent(ctx, { taskId: current.id, kind: 'updated', data: { fields: ['recurrence'], changes: [] } });
    const { recurrence: _r, applyTo: _a, ...rest } = patch;
    return Object.keys(rest).length > 0 ? updateTask(ctx, current.id, rest) : getTaskDetail(ctx, current.id);
  }
  await assertRefs(ctx, {
    clientId: patch.clientId !== undefined ? patch.clientId : undefined,
    categoryId: patch.categoryId !== undefined ? patch.categoryId : undefined,
    assigneeId: patch.assigneeId !== undefined ? patch.assigneeId : undefined,
  });
  const pick = <K extends keyof TaskPatch, V>(key: K, fallback: V) => (patch[key] !== undefined ? (patch[key] as V) : fallback);
  const assigneeId = pick('assigneeId', def.defaultAssigneeId);
  const fields: SeriesFields = {
    title: pick('title', def.name),
    description: patch.description !== undefined ? patch.description : await decryptTaskText(ctx.cipher, RECURRING_DESCRIPTION, def.description),
    clientId: pick('clientId', def.internal ? null : ([...series.included][0] ?? null)),
    categoryId: pick('categoryId', def.categoryId),
    assigneeId,
    departmentId: await resolveTaskDepartment(ctx, assigneeId, pick('departmentId', def.departmentId)),
    priority: pick('priority', def.priority),
    startTime: pick('startTime', def.startTime),
    endTime: pick('endTime', def.endTime),
  };
  assertDates({ startDate: null, dueDate: current.dueDate, startTime: fields.startTime, endTime: fields.endTime });
  // Handing the series to someone outside your reach is like creating it there.
  await assertCanManageSeries(ctx, fields);
  const previous = storedRule(def);
  let rule: SeriesRule = previous;
  if (patch.recurrence) rule = seriesRule(ctx, patch.recurrence, previous.startDate, previous.startDate);
  if (patch.recurrence === null) rule = endedAt(previous, current);
  const clientChanged = fields.clientId !== (def.internal ? null : ([...series.included][0] ?? null));
  if (clientChanged) await assertClientActiveIn(ctx, fields.clientId, current.competence!);

  await updateSeries(ctx, def.id, fields, rule);
  if (clientChanged) await moveSeriesClient(ctx, def.id, current.id, fields.clientId);
  // This occurrence takes the series' fields whatever its state (the others follow if not started).
  await ctx.db
    .update(tasks)
    .set({
      title: fields.title,
      description: await encryptTaskText(ctx.cipher, TASK_DESCRIPTION, fields.description),
      categoryId: fields.categoryId,
      assigneeId: fields.assigneeId,
      assigneeSource: 'default',
      departmentId: fields.departmentId,
      priority: fields.priority,
      startTime: fields.startTime,
      endTime: fields.endTime,
    })
    .where(taskKey(ctx, current.id));
  if (patch.recurrence) await rekeyOccurrence(ctx, await getTaskRowOrThrow(ctx, current.id), rule);
  // "Esta e as próximas": only the occurrences due from this one on follow; earlier ones not started
  // yet keep what they had.
  await syncOpenOccurrences(ctx, def.id, current.dueDate ? { fromDate: current.dueDate } : {});

  const sent = (Object.keys(patch) as (keyof TaskPatch)[]).filter((k) => k !== 'applyTo' && k !== 'assigneeId' && k !== 'departmentId');
  const events: EventInput[] = [];
  if (patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId) {
    events.push({ taskId: current.id, kind: 'assigned', data: { fromAssignee: personOf(ctx, current.assigneeId), toAssignee: personOf(ctx, patch.assigneeId) } });
  }
  if (sent.length > 0) {
    const { recurrence: _r, applyTo: _a, ...plain } = patch;
    events.push({ taskId: current.id, kind: 'updated', data: { fields: sent, changes: await fieldChanges(ctx, current, plain) } });
  }
  for (const e of events) await recordEvent(ctx, e);
  return getTaskDetail(ctx, current.id);
}

/**
 * Field-by-field autosave. The department follows the assignee (or the queue sent for an unassigned
 * task). An occurrence takes only the description, the priority and the assignee (for that competence
 * only: `assignee_source = 'manual'`); the rest comes from its recurring task.
 */
export async function updateTask(
  ctx: TaskContext,
  id: string,
  { recurrence, applyTo, ...patch }: TaskPatch,
): Promise<TaskDetail> {
  const current = await getTaskRowOrThrow(ctx, id);
  assertCanEditTask(ctx, current);
  if (current.occurrenceOrigin === 'registry' && (recurrence !== undefined || applyTo === 'series'))
    throw new ValidationError(REGISTRY_SERIES_MESSAGE);
  if (current.occurrenceOrigin === 'task' && (applyTo === 'series' || recurrence !== undefined))
    return updateSeriesFromTask(ctx, current, recurrence !== undefined ? { ...patch, recurrence } : patch);
  const sent = Object.keys(patch) as (keyof TaskPatch)[];
  if (current.recurringTaskId) {
    const locked = sent.filter((k) => (OCCURRENCE_LOCKED as string[]).includes(k));
    if (locked.length > 0)
      throw new ValidationError(
        current.occurrenceOrigin === 'task'
          ? 'Este campo vem da recorrência: altere esta e as próximas (applyTo: series).'
          : 'Este campo vem da tarefa recorrente; altere o cadastro da recorrente.',
        { fields: locked },
      );
  }
  const merged = { ...current, ...patch };
  assertDates(merged);
  await assertRefs(ctx, {
    clientId: patch.clientId !== undefined ? patch.clientId : undefined,
    categoryId: patch.categoryId !== undefined ? patch.categoryId : undefined,
    assigneeId: patch.assigneeId !== undefined ? patch.assigneeId : undefined,
  });
  const set: Partial<typeof tasks.$inferInsert> = { ...patch };
  delete set.departmentId;
  if (patch.description !== undefined)
    set.description = await encryptTaskText(ctx.cipher, TASK_DESCRIPTION, patch.description);
  if (current.recurringTaskId) {
    if (patch.assigneeId !== undefined) set.assigneeSource = 'manual';
  } else if (patch.assigneeId !== undefined || patch.departmentId !== undefined) {
    const chosen = patch.departmentId ?? current.departmentId;
    // A closed task whose responsible left (history) only moves department.
    set.departmentId = merged.assigneeId
      ? await resolveTaskDepartment(ctx, merged.assigneeId, chosen)
      : (await getDepartmentOrThrow(ctx.db, ctx.workspaceId, chosen)).id;
  }
  if (Object.keys(set).length > 0) await ctx.db.update(tasks).set(set).where(taskKey(ctx, id));

  const events: EventInput[] = [];
  if (patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId) {
    events.push({
      taskId: id,
      kind: 'assigned',
      data: { fromAssignee: personOf(ctx, current.assigneeId), toAssignee: personOf(ctx, patch.assigneeId) },
      note: current.occurrenceOrigin === 'task' ? 'Atribuída só nesta ocorrência' : current.recurringTaskId ? 'Atribuída só nesta competência' : null,
    });
  }
  const fields = sent.filter((k) => k !== 'assigneeId' && k !== 'departmentId');
  if (fields.length > 0) events.push({ taskId: id, kind: 'updated', data: { fields, changes: await fieldChanges(ctx, current, patch) } });
  for (const e of events) await recordEvent(ctx, e);
  // A task without recurrence that gets one becomes the first occurrence of a new series.
  if (!current.recurringTaskId && recurrence) await convertToSeries(ctx, id, recurrence);
  return getTaskDetail(ctx, id);
}

/**
 * Concludes, reopens, moves or undoes. Repeating the current status changes nothing (the conclusion
 * keeps its original who/when). Concluding a process step activates the next one (`activated`);
 * reopening one puts the next back to waiting if it has not started, and is refused (409) otherwise.
 * Reopening a concluded occurrence (an audit record) is for who concluded it or an administrator, with
 * a reason — except its author undoing it within the undo window.
 */
export async function changeTaskStatus(
  ctx: TaskContext,
  id: string,
  status: TaskStatus,
  reason: string | null = null,
): Promise<TaskStatusChangeResponse> {
  // Two "Concluir" at the same time: the second waits for the first and then sees the task concluded
  // (no second event, no overwriting who concluded it and when).
  await ctx.db.select({ id: tasks.id }).from(tasks).where(taskKey(ctx, id)).for('update');
  const current = await getTaskRowOrThrow(ctx, id);
  // Any member concludes any open task (owner, 18/12/2026); the conclusion records who did it
  // (completed_by and the history). Who concluded may also take it back. Anything else stays theirs.
  if (!canChangeStatus(ctx, current, status)) assertCanEditTask(ctx, current);
  let activated: string | null = null;
  if (current.status !== status) {
    if (status === 'done') await assertAttachmentWhenRequired(ctx, current);
    const leavingConclusion = current.status === 'done';
    // The audit record of the registry's occurrences; a task's recurrence reopens like any task.
    if (leavingConclusion && current.occurrenceOrigin === 'registry') {
      if (!canReopenOccurrence(ctx, current))
        throw new ForbiddenError('Só quem concluiu ou um administrador pode reabrir esta tarefa.');
      const undo =
        current.completedBy === ctx.userId &&
        current.completedAt !== null &&
        now().getTime() - current.completedAt.getTime() <= UNDO_WINDOW_MS;
      if (!reason && !undo) throw new ValidationError('Informe o motivo da reabertura.');
    }
    const reopened = !isOpenTaskStatus(current.status) && isOpenTaskStatus(status);
    // An open task always has a responsible (migration 0024): a closed one whose responsible left goes
    // to who reopens it (an occurrence: only for this competence).
    const takeOver = reopened && !current.assigneeId;
    await ctx.db
      .update(tasks)
      .set({
        ...statusFields(ctx, current, status),
        ...(takeOver ? { assigneeId: ctx.userId, ...(current.recurringTaskId ? { assigneeSource: 'manual' as const } : {}) } : {}),
      })
      .where(taskKey(ctx, id));
    if (takeOver)
      await recordEvent(ctx, { taskId: id, kind: 'assigned', data: { fromAssignee: null, toAssignee: personOf(ctx, ctx.userId) } });
    await recordEvent(ctx, {
      taskId: id,
      kind: reopened ? 'reopened' : 'status',
      data: { from: current.status, to: status },
      note: reason,
    });
    // A process step leaving `done`: the next step goes back to waiting, or the change is refused (409;
    // the whole request is one transaction, so nothing above stays).
    if (leavingConclusion) await beforeStepReopens(ctx, id);
    if (status === 'done') {
      activated = await advanceOnCompletion(ctx, id);
      // "Tabela de serviços": a task of a priced category bills its client (once per task).
      await chargeOnCompletion(ctx.db, ctx.workspaceId, id, ctx.today, myName(ctx));
    }
    // Canceled: an open charge of this task goes (audit 13/12/2026).
    if (status === 'canceled') await undoChargeOfTask(ctx.db, ctx.workspaceId, id);
  }
  return {
    task: await getTaskDetail(ctx, id),
    activated: activated ? await selectTask(ctx, activated) : null,
  };
}

export const ATTACHMENT_REQUIRED_MESSAGE = 'Anexe um documento para concluir esta tarefa.';

/**
 * "Anexo obrigatório para concluir" (owner, 19/12/2026): an occurrence of a recurring task with the switch
 * on — as the recurring task is now — concludes only with at least one attachment, whoever concludes it.
 */
async function assertAttachmentWhenRequired(ctx: TaskContext, task: Pick<TaskRow, 'id' | 'recurringTaskId'>): Promise<void> {
  if (!task.recurringTaskId) return;
  const [row] = await ctx.db
    .select({
      required: recurringTasks.requireAttachment,
      attached: sql<boolean>`exists (select 1 from task_attachments ta where ta.workspace_id = ${ctx.workspaceId} and ta.task_id = ${task.id})`,
    })
    .from(recurringTasks)
    .where(and(eq(recurringTasks.workspaceId, ctx.workspaceId), eq(recurringTasks.id, task.recurringTaskId)));
  if (row?.required && !row.attached) throw new ValidationError(ATTACHMENT_REQUIRED_MESSAGE);
}

/**
 * Administrators. Subtasks, comments, attachments and history go with it. Occurrences are not deleted
 * (the generation would bring them back): cancel them, or change the recurring task.
 */
export async function deleteTask(ctx: TaskContext, id: string): Promise<void> {
  const row = await getTaskRowOrThrow(ctx, id);
  // A task's recurrence: the whole series, while nobody worked on it (else 409).
  if (row.occurrenceOrigin === 'task') return deleteTaskSeries(ctx, row.recurringTaskId!);
  if (row.recurringTaskId)
    throw new ConflictError(
      'Ocorrências de tarefas recorrentes não são excluídas: cancele a ocorrência ou ajuste o cadastro da recorrente (exceções, encerramento).',
    );
  await undoChargeOfTask(ctx.db, ctx.workspaceId, id);
  await ctx.db.delete(tasks).where(taskKey(ctx, id));
}

/** The history of a task, newest first (up to HISTORY_LIMIT entries). */
export async function taskHistory(ctx: TaskContext, id: string): Promise<TaskHistoryResponse> {
  await getTaskRowOrThrow(ctx, id);
  const where = and(eq(taskEvents.workspaceId, ctx.workspaceId), eq(taskEvents.taskId, id));
  const [rows, [total]] = await Promise.all([
    ctx.db.select().from(taskEvents).where(where).orderBy(desc(taskEvents.seq)).limit(HISTORY_LIMIT),
    ctx.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(taskEvents).where(where),
  ]);
  return { items: await Promise.all(rows.map((r) => toHistoryItem(ctx, r))), total: total?.n ?? 0 };
}

// ---------------------------------------------------------------------------
// Subtasks and comments (any member)
// ---------------------------------------------------------------------------

/** `subtasks`: the change goes to the history too (every edit of a task leaves a trace, 02/12/2026). */
async function touch(ctx: TaskContext, id: string, subtasks = false) {
  await ctx.db.update(tasks).set({ updatedAt: now() }).where(taskKey(ctx, id));
  if (subtasks) await recordEvent(ctx, { taskId: id, kind: 'updated', data: { fields: ['subtasks'], changes: [] } });
}

/**
 * Ceilings per task: the detail (`GET /tasks/:id`) returns every subtask and comment, and any member
 * adds them, so without a ceiling one task could grow a response (and its queries) without bound.
 */
export const MAX_SUBTASKS_PER_TASK = 100;
export const MAX_COMMENTS_PER_TASK = 500;

const childCount = sql<number>`count(*)`.mapWith(Number);

export async function addSubtask(
  ctx: TaskContext,
  taskId: string,
  input: SubtaskInput,
): Promise<TaskSubtask> {
  assertCanEditTask(ctx, await getTaskRowOrThrow(ctx, taskId));
  const [existing] = await ctx.db
    .select({ n: childCount })
    .from(taskSubtasks)
    .where(and(eq(taskSubtasks.workspaceId, ctx.workspaceId), eq(taskSubtasks.taskId, taskId)));
  if ((existing?.n ?? 0) >= MAX_SUBTASKS_PER_TASK)
    throw new ValidationError(
      `Uma tarefa pode ter até ${MAX_SUBTASKS_PER_TASK} subtarefas. Remova alguma antes de adicionar outra.`,
    );
  const [row] = await ctx.db
    .insert(taskSubtasks)
    .values({ workspaceId: ctx.workspaceId, taskId, title: input.title })
    .returning();
  await touch(ctx, taskId, true);
  return toSubtask(row!);
}

/** A subtask of the request's workspace, reached through its own task. */
function subtaskKey(ctx: Pick<TaskContext, 'workspaceId'>, taskId: string, subtaskId: string): SQL {
  return and(
    eq(taskSubtasks.workspaceId, ctx.workspaceId),
    eq(taskSubtasks.taskId, taskId),
    eq(taskSubtasks.id, subtaskId),
  )!;
}

async function getSubtaskOrThrow(ctx: TaskContext, taskId: string, subtaskId: string) {
  const [row] = await ctx.db
    .select()
    .from(taskSubtasks)
    .where(subtaskKey(ctx, taskId, subtaskId));
  if (!row) throw new NotFoundError('Subtarefa não encontrada');
  return row;
}

export async function updateSubtask(
  ctx: TaskContext,
  taskId: string,
  subtaskId: string,
  patch: SubtaskPatch,
): Promise<TaskSubtask> {
  assertCanEditTask(ctx, await getTaskRowOrThrow(ctx, taskId));
  await getSubtaskOrThrow(ctx, taskId, subtaskId);
  const [row] = await ctx.db
    .update(taskSubtasks)
    .set(patch)
    .where(subtaskKey(ctx, taskId, subtaskId))
    .returning();
  await touch(ctx, taskId, true);
  return toSubtask(row!);
}

export async function deleteSubtask(
  ctx: TaskContext,
  taskId: string,
  subtaskId: string,
): Promise<void> {
  assertCanEditTask(ctx, await getTaskRowOrThrow(ctx, taskId));
  await getSubtaskOrThrow(ctx, taskId, subtaskId);
  await ctx.db.delete(taskSubtasks).where(subtaskKey(ctx, taskId, subtaskId));
  await touch(ctx, taskId, true);
}

/** The author is always the member of the session (never taken from the request). */
export async function addComment(
  ctx: TaskContext,
  taskId: string,
  input: CommentInput,
): Promise<TaskComment> {
  await getTaskRowOrThrow(ctx, taskId);
  const [existing] = await ctx.db
    .select({ n: childCount })
    .from(taskComments)
    .where(and(eq(taskComments.workspaceId, ctx.workspaceId), eq(taskComments.taskId, taskId)));
  if ((existing?.n ?? 0) >= MAX_COMMENTS_PER_TASK)
    throw new ValidationError(
      `Esta tarefa chegou ao limite de ${MAX_COMMENTS_PER_TASK} comentários.`,
    );
  const [row] = await ctx.db
    .insert(taskComments)
    .values({
      workspaceId: ctx.workspaceId,
      taskId,
      authorId: ctx.userId,
      authorName: myName(ctx),
      text: await encryptTaskText(ctx.cipher, TASK_COMMENT_TEXT, input.text),
    })
    .returning();
  await recordEvent(ctx, { taskId, kind: 'commented', data: { commentId: row!.id } });
  return toComment(ctx, row!, input.text);
}

/** The author, or an administrator. The history keeps that a comment was removed (not its text). */
export async function deleteComment(ctx: TaskContext, taskId: string, commentId: string): Promise<void> {
  const key = and(
    eq(taskComments.workspaceId, ctx.workspaceId),
    eq(taskComments.taskId, taskId),
    eq(taskComments.id, commentId),
  );
  const [row] = await ctx.db.select({ authorId: taskComments.authorId }).from(taskComments).where(key);
  if (!row) throw new NotFoundError('Comentário não encontrado');
  // The author, or whoever may delete tasks (`deleteTasks`: removing someone else's content).
  if (!ctx.permissions.deleteTasks && row.authorId !== ctx.userId)
    throw new ForbiddenError('Só quem escreveu ou um administrador pode remover este comentário.');
  await ctx.db.delete(taskComments).where(key);
  await recordEvents(ctx, [{ taskId, kind: 'comment_removed', data: { commentId } }]);
}

const ACTIVITY_DAYS = 5;

/**
 * What others did on my tasks (assigned to or created by me) in the last 5 days: comments, newest
 * first, with an 80-character excerpt (Effy's `atividadeRecente`).
 */
export async function recentActivity(ctx: TaskContext): Promise<TaskActivityItem[]> {
  const since = new Date(now().getTime() - ACTIVITY_DAYS * 86_400_000);
  const rows = await ctx.db
    .select({ comment: taskComments, taskTitle: tasks.title })
    .from(taskComments)
    .innerJoin(
      tasks,
      and(eq(tasks.workspaceId, taskComments.workspaceId), eq(tasks.id, taskComments.taskId)),
    )
    .where(
      and(
        eq(taskComments.workspaceId, ctx.workspaceId),
        gte(taskComments.createdAt, since),
        sql`${taskComments.authorId} is distinct from ${ctx.userId}`,
        sql`(${tasks.assigneeId} = ${ctx.userId} or ${tasks.createdBy} = ${ctx.userId})`,
      ),
    )
    .orderBy(desc(taskComments.createdAt))
    .limit(50);
  return Promise.all(
    rows.map(async ({ comment, taskTitle }) => {
      const text = await decryptTaskText(ctx.cipher, TASK_COMMENT_TEXT, comment.text);
      return {
        id: comment.id,
        taskId: comment.taskId,
        taskTitle,
        author: personRef(ctx, comment.authorId, comment.authorName),
        text: text.length > 80 ? `${text.slice(0, 80)}…` : text,
        createdAt: comment.createdAt.toISOString(),
      };
    }),
  );
}
