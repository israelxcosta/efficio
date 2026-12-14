// Service billing (owner, 08/12/2026; migration 0042).
// - "Tabela de serviços": a price per task category, with a 12-month validity (migration 0043). Concluding a task of a priced category, with a
//   client, bills that client once (task_charges): a receivable due on the client's next fee due date
//   ("vencimento junto do honorário"), in "Serviços avulsos › <categoria>".
// - Digital certificate: 10 days before a client's certificate expires (client documents), a renewal
//   task is created in the "Societário" department, category "Certificado digital", due 3 days before
//   the expiry, high priority (it shows in the responsible's daily e-mail). One task per expiry date
//   (certificate_renewals): a new expiry typed after the renewal gets its own task next time.
// Runs inside the office's transaction (RLS); no Node-only imports (the demo runs these modules).

import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import {
  addDays,
  addMonthKey,
  adjustToBusinessDay,
  CERTIFICATE_RENEWAL_LEAD_DAYS,
  CERTIFICATE_TASK_CATEGORY,
  CERTIFICATE_TASK_DAYS_BEFORE,
  CERTIFICATE_TASK_DEPARTMENT,
  daysInMonth,
  feeCovering,
  formatDateBR,
  maxISO,
  minISO,
  monthRange,
  parseISODate,
  SERVICE_CHARGE_CATEGORY,
  TASK_CATEGORY_DEFAULTS,
  toISODate,
  type ISODate,
  adjustByBps,
  MAX_YEAR,
  twelveMonthsFrom,
  type MonthKey,
  type ServiceAdjustmentResponse,
  type ServicePriceInput,
  type ServicePricePeriod,
  type ServicePricesResponse,
} from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import {
  certificateRenewals,
  clientDocuments,
  clientFees,
  contacts,
  servicePrices,
  taskCategories,
  taskCharges,
  taskDepartmentMembers,
  taskDepartments,
  tasks,
  transactions,
} from '../../db/schema';
import type { FieldCipher } from '../../lib/crypto/field-cipher';
import { groupBy } from '../../lib/collections';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { defaultAccountId } from '../accounts/service';
import { assertNotInActiveBoleto } from '../boletos/service';
import { ensureCategoryPath } from '../categories/service';
import { encryptNotes } from '../transactions/notes';
import { encryptTaskText, TASK_DESCRIPTION } from '../tasks/encrypted-text';

/** Author of the tasks created by the system. */
export const AUTOMATIC_AUTHOR = 'Automático';

// ---------------------------------------------------------------------------
// Tabela de serviços
// ---------------------------------------------------------------------------

type PriceRow = typeof servicePrices.$inferSelect;
const toPeriod = (r: PriceRow): ServicePricePeriod => ({ id: r.id, startDate: r.startDate, endDate: r.endDate, amount: r.amount });

/** Default dates of the period after `latest`: the day after it ends (today for the first one), 12 months. */
function nextPricePeriod(latest: { endDate: ISODate } | undefined, today: ISODate): { startDate: ISODate; endDate: ISODate } {
  return twelveMonthsFrom(latest ? addDays(latest.endDate, 1) : today);
}

/** Every task category with its periods, the price charged today and the dates of the next period. */
export async function listServicePrices(db: DbExecutor, workspaceId: string, today: ISODate): Promise<ServicePricesResponse> {
  const [categories, rows] = await Promise.all([
    db
      .select({ categoryId: taskCategories.id, categoryName: taskCategories.name, color: taskCategories.color })
      .from(taskCategories)
      .where(eq(taskCategories.workspaceId, workspaceId))
      .orderBy(asc(sql`lower(${taskCategories.name})`)),
    db.select().from(servicePrices).where(eq(servicePrices.workspaceId, workspaceId)).orderBy(desc(servicePrices.startDate)),
  ]);
  const byCategory = groupBy(rows, (r) => r.categoryId);
  return {
    items: categories.map((c) => {
      const periods = (byCategory.get(c.categoryId) ?? []).map(toPeriod);
      const current = feeCovering(periods, today) ?? null;
      return { ...c, amount: current?.amount ?? null, current, periods, next: nextPricePeriod(periods[0], today) };
    }),
  };
}

async function categoryOrThrow(db: DbExecutor, workspaceId: string, categoryId: string): Promise<void> {
  const [category] = await db
    .select({ id: taskCategories.id })
    .from(taskCategories)
    .where(and(eq(taskCategories.workspaceId, workspaceId), eq(taskCategories.id, categoryId)));
  if (!category) throw new NotFoundError('Categoria não encontrada');
}

/** The category's periods, the most recent first. */
async function priceRows(db: DbExecutor, workspaceId: string, categoryId: string): Promise<PriceRow[]> {
  return db
    .select()
    .from(servicePrices)
    .where(and(eq(servicePrices.workspaceId, workspaceId), eq(servicePrices.categoryId, categoryId)))
    .orderBy(desc(servicePrices.startDate));
}

function checkEnd(endDate: ISODate): void {
  if (Number(endDate.slice(0, 4)) > MAX_YEAR) throw new ValidationError(`A vigência deve terminar até ${MAX_YEAR}`);
}

/**
 * A new period of a category's price — the same rules as the fees: by default the day after the latest
 * one ends (today for the first), 12 months; a start typed inside the latest period ends it the day
 * before; a start on or before the latest one's start is refused.
 */
export async function addServicePrice(db: DbExecutor, workspaceId: string, categoryId: string, input: ServicePriceInput, today: ISODate): Promise<void> {
  await categoryOrThrow(db, workspaceId, categoryId);
  const [latest] = await priceRows(db, workspaceId, categoryId);
  const standard = nextPricePeriod(latest, today);
  const startDate = input.startDate ?? standard.startDate;
  const endDate = input.endDate ?? (input.startDate ? twelveMonthsFrom(startDate).endDate : standard.endDate);
  if (endDate < startDate) throw new ValidationError('O fim da vigência deve ser depois do início');
  checkEnd(endDate);
  if (latest && startDate <= latest.startDate) {
    throw new ValidationError(`A nova vigência deve começar depois de ${formatDateBR(latest.startDate)} (início da vigência anterior)`);
  }
  if (latest && startDate <= latest.endDate) {
    await db
      .update(servicePrices)
      .set({ endDate: addDays(startDate, -1), updatedAt: new Date() })
      .where(and(eq(servicePrices.workspaceId, workspaceId), eq(servicePrices.id, latest.id)));
  }
  await db.insert(servicePrices).values({ workspaceId, categoryId, amount: input.amount, startDate, endDate });
}

/** Value and (the pencil) dates; the dates may not overlap the periods before and after. */
export async function updateServicePrice(
  db: DbExecutor,
  workspaceId: string,
  categoryId: string,
  periodId: string,
  input: ServicePriceInput,
): Promise<void> {
  await categoryOrThrow(db, workspaceId, categoryId);
  const rows = await priceRows(db, workspaceId, categoryId);
  const at = rows.findIndex((r) => r.id === periodId);
  if (at < 0) throw new NotFoundError('Vigência não encontrada');
  const period = rows[at]!;
  const startDate = input.startDate ?? period.startDate;
  const endDate = input.endDate ?? period.endDate;
  if (endDate < startDate) throw new ValidationError('O fim da vigência deve ser depois do início');
  checkEnd(endDate);
  const after = rows[at - 1];
  const before = rows[at + 1];
  if (before && startDate <= before.endDate) {
    throw new ValidationError(`A vigência anterior vai até ${formatDateBR(before.endDate)}: comece depois dessa data ou ajuste a anterior`);
  }
  if (after && endDate >= after.startDate) {
    throw new ValidationError(`A vigência seguinte começa em ${formatDateBR(after.startDate)}: termine antes dessa data ou ajuste a seguinte`);
  }
  await db
    .update(servicePrices)
    .set({ amount: input.amount, startDate, endDate, updatedAt: new Date() })
    .where(and(eq(servicePrices.workspaceId, workspaceId), eq(servicePrices.id, periodId)));
}

/**
 * Only the most recent period can be removed (the others stay back to back). One that started inside the
 * previous period gives it back its 12 months.
 */
export async function deleteServicePrice(db: DbExecutor, workspaceId: string, categoryId: string, periodId: string): Promise<void> {
  await categoryOrThrow(db, workspaceId, categoryId);
  const rows = await priceRows(db, workspaceId, categoryId);
  if (!rows.some((r) => r.id === periodId)) throw new NotFoundError('Vigência não encontrada');
  const [latest, before] = rows as [PriceRow, PriceRow | undefined];
  if (latest.id !== periodId) throw new ValidationError('Só a vigência mais recente pode ser excluída');
  await db.delete(servicePrices).where(and(eq(servicePrices.workspaceId, workspaceId), eq(servicePrices.id, periodId)));
  if (before && before.endDate === addDays(latest.startDate, -1)) {
    const endDate = twelveMonthsFrom(before.startDate).endDate;
    if (endDate > before.endDate) {
      await db.update(servicePrices).set({ endDate, updatedAt: new Date() }).where(and(eq(servicePrices.workspaceId, workspaceId), eq(servicePrices.id, before.id)));
    }
  }
}

/**
 * The yearly adjustment: every category with a price gets a new 12-month period from `startDate` with its
 * latest price + `bps` (rounded to the cent). A category whose latest period already starts on or after
 * `startDate` is left as is (adjusted already). `apply: false` only previews.
 */
export async function adjustServicePrices(
  db: DbExecutor,
  workspaceId: string,
  input: { bps: number; startDate: ISODate; apply: boolean },
  today: ISODate,
): Promise<ServiceAdjustmentResponse> {
  const { endDate } = twelveMonthsFrom(input.startDate);
  checkEnd(endDate);
  const list = await listServicePrices(db, workspaceId, today);
  const items = list.items
    .filter((c) => c.periods.length > 0)
    .map((c) => {
      const latest = c.periods[0]!;
      return {
        categoryId: c.categoryId,
        categoryName: c.categoryName,
        from: latest.amount,
        to: Math.min(adjustByBps(latest.amount, input.bps), 100_000_000_000),
        skipped: latest.startDate >= input.startDate,
      };
    });
  if (input.apply) {
    for (const item of items) {
      if (item.skipped) continue;
      await addServicePrice(db, workspaceId, item.categoryId, { amount: item.to, startDate: input.startDate, endDate }, today);
    }
  }
  return { applied: input.apply, startDate: input.startDate, endDate, bps: input.bps, items };
}

// ---------------------------------------------------------------------------
// The charge of a concluded task
// ---------------------------------------------------------------------------

/** Day `dueDay` of the month of `date` (the last day of short months), on a business day. */
function dueIn(date: ISODate, dueDay: number): ISODate {
  const { year, month } = parseISODate(date);
  return adjustToBusinessDay(toISODate(year, month, Math.min(dueDay, daysInMonth(year, month))), 'postpone');
}

/**
 * The client's next fee due date from `today` on — the date the next "Gerar honorários" fee falls due:
 * the fee of competence M−1 falls due in M on the day of the period covering the end of M−1; once it
 * passed, the one of competence M (in M+1). Business days like the fees (audit 08/12/2026).
 */
export async function nextFeeDueDate(db: DbExecutor, workspaceId: string, clientId: string, today: ISODate): Promise<ISODate> {
  const fees = await db
    .select({ startDate: clientFees.startDate, endDate: clientFees.endDate, dueDay: clientFees.dueDay, periodIndex: clientFees.periodIndex })
    .from(clientFees)
    .where(and(eq(clientFees.workspaceId, workspaceId), eq(clientFees.clientId, clientId)));
  const [client] = await db
    .select({ feeDueDay: contacts.feeDueDay })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, clientId)));
  const latest = [...fees].sort((a, b) => b.periodIndex - a.periodIndex)[0];
  const dueOf = (competence: MonthKey) => {
    const dueDay = (feeCovering(fees, monthRange(competence).to) ?? latest)?.dueDay ?? client?.feeDueDay ?? 10;
    return dueIn(`${addMonthKey(competence, 1)}-01`, dueDay);
  };
  const month = today.slice(0, 7) as MonthKey;
  const current = dueOf(addMonthKey(month, -1));
  return current >= today ? current : dueOf(month);
}

export interface TaskChargeResult {
  transactionId: string;
  amount: number;
  dueDate: ISODate;
}

/**
 * Bills the client of a just-concluded task when its category has a price — once per task (reopening
 * and concluding again does not bill twice; a charge deleted in the finance does not come back).
 */
export async function chargeOnCompletion(
  db: DbExecutor,
  workspaceId: string,
  taskId: string,
  today: ISODate,
  /** Who concluded it: kept in the receivable's notes (encrypted), the trail of the charge (audit 08/12/2026). */
  concludedBy: string,
): Promise<TaskChargeResult | null> {
  const [task] = await db
    .select({ clientId: tasks.clientId, categoryId: tasks.categoryId, title: tasks.title })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId)));
  if (!task?.clientId || !task.categoryId) return null;
  const [price] = await db
    .select({ amount: servicePrices.amount, categoryName: taskCategories.name })
    .from(servicePrices)
    .innerJoin(taskCategories, and(eq(taskCategories.workspaceId, servicePrices.workspaceId), eq(taskCategories.id, servicePrices.categoryId)))
    .where(
      and(
        eq(servicePrices.workspaceId, workspaceId),
        eq(servicePrices.categoryId, task.categoryId),
        lte(servicePrices.startDate, today),
        gte(servicePrices.endDate, today),
      ),
    );
  // The price of the period covering the conclusion day; none (expired, not renewed) = not charged.
  if (!price) return null;
  const [claim] = await db
    .insert(taskCharges)
    .values({ workspaceId, taskId, amount: price.amount })
    .onConflictDoNothing({ target: [taskCharges.workspaceId, taskCharges.taskId] })
    .returning({ id: taskCharges.id });
  if (!claim) return null;
  const [client] = await db
    .select({ name: contacts.name, tradeName: contacts.tradeName })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, task.clientId)));
  const dueDate = await nextFeeDueDate(db, workspaceId, task.clientId, today);
  const cats = await ensureCategoryPath(db, workspaceId, 'income', SERVICE_CHARGE_CATEGORY, [price.categoryName]);
  const [row] = await db
    .insert(transactions)
    .values({
      workspaceId,
      type: 'income',
      // Inside the office the client is the razão social (owner, 08/12/2026).
      description: `${price.categoryName} - ${client?.name || 'Cliente'}`.slice(0, 200),
      notes: await encryptNotes(workspaceId, `Gerada ao concluir a tarefa "${task.title}" por ${concludedBy} em ${formatDateBR(today)}.`.slice(0, 500)),
      amount: price.amount,
      date: dueDate,
      paid: false,
      paidAt: null,
      accountId: await defaultAccountId(db, workspaceId),
      contactId: task.clientId,
      categoryId: cats.categoryId,
      subcategoryId: cats.subcategories[price.categoryName],
      paymentMethod: 'bank_slip',
    })
    .returning({ id: transactions.id });
  await db.update(taskCharges).set({ transactionId: row!.id }).where(and(eq(taskCharges.workspaceId, workspaceId), eq(taskCharges.id, claim.id)));
  return { transactionId: row!.id, amount: price.amount, dueDate };
}

/**
 * A canceled or deleted task takes back its charge while nobody received it (audit 13/12/2026): the open
 * receivable and the claim go, so concluding the task again bills it again. A received charge stays.
 */
export async function undoChargeOfTask(db: DbExecutor, workspaceId: string, taskId: string): Promise<void> {
  const [claim] = await db
    .select({ id: taskCharges.id, transactionId: taskCharges.transactionId })
    .from(taskCharges)
    .where(and(eq(taskCharges.workspaceId, workspaceId), eq(taskCharges.taskId, taskId)));
  if (!claim) return;
  if (claim.transactionId) {
    const [tx] = await db
      .select({ paid: transactions.paid })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, claim.transactionId)));
    if (tx?.paid) return;
    await assertNotInActiveBoleto(db, workspaceId, [claim.transactionId], 'delete');
    if (tx) await db.delete(transactions).where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, claim.transactionId)));
  }
  await db.delete(taskCharges).where(and(eq(taskCharges.workspaceId, workspaceId), eq(taskCharges.id, claim.id)));
}

// ---------------------------------------------------------------------------
// Digital certificate renewal
// ---------------------------------------------------------------------------

async function certificateDepartment(db: DbExecutor, workspaceId: string): Promise<string> {
  const [found] = await db
    .select({ id: taskDepartments.id })
    .from(taskDepartments)
    .where(and(eq(taskDepartments.workspaceId, workspaceId), sql`lower(${taskDepartments.name}) like '%societ%'`))
    .orderBy(asc(taskDepartments.name))
    .limit(1);
  if (found) return found.id;
  const [created] = await db
    .insert(taskDepartments)
    .values({ workspaceId, name: CERTIFICATE_TASK_DEPARTMENT })
    .onConflictDoNothing()
    .returning({ id: taskDepartments.id });
  if (created) return created.id;
  const [again] = await db
    .select({ id: taskDepartments.id })
    .from(taskDepartments)
    .where(and(eq(taskDepartments.workspaceId, workspaceId), sql`lower(${taskDepartments.name}) = lower(${CERTIFICATE_TASK_DEPARTMENT})`));
  return again!.id;
}

async function certificateCategory(db: DbExecutor, workspaceId: string): Promise<string> {
  const find = () =>
    db
      .select({ id: taskCategories.id })
      .from(taskCategories)
      .where(and(eq(taskCategories.workspaceId, workspaceId), sql`lower(${taskCategories.name}) = lower(${CERTIFICATE_TASK_CATEGORY})`))
      .limit(1);
  const [found] = await find();
  if (found) return found.id;
  const look = TASK_CATEGORY_DEFAULTS.find((d) => d.name === CERTIFICATE_TASK_CATEGORY);
  await db
    .insert(taskCategories)
    .values({ workspaceId, name: CERTIFICATE_TASK_CATEGORY, icon: look?.icon ?? 'tag', color: look?.color ?? '#152B61' })
    .onConflictDoNothing();
  const [created] = await find();
  return created!.id;
}

/**
 * The department's member with the fewest open tasks (the work spreads; ties by id); without members,
 * `fallback` (who saved, or the owner in the daily job).
 */
async function certificateAssignee(db: DbExecutor, workspaceId: string, departmentId: string, fallback: string | null): Promise<string | null> {
  const [member] = await db
    .select({ userId: taskDepartmentMembers.userId })
    .from(taskDepartmentMembers)
    .leftJoin(
      tasks,
      and(eq(tasks.workspaceId, taskDepartmentMembers.workspaceId), eq(tasks.assigneeId, taskDepartmentMembers.userId), sql`${tasks.status} not in ('done', 'canceled')`),
    )
    .where(and(eq(taskDepartmentMembers.workspaceId, workspaceId), eq(taskDepartmentMembers.departmentId, departmentId)))
    .groupBy(taskDepartmentMembers.userId)
    .orderBy(sql`count(${tasks.id})`, asc(taskDepartmentMembers.userId))
    .limit(1);
  return member?.userId ?? fallback;
}

/** Due date of the renewal task: 3 days before the expiry, on the business day before, never before today. */
function renewalDueDate(expiresAt: ISODate, today: ISODate): ISODate {
  return maxISO(adjustToBusinessDay(addDays(expiresAt, -CERTIFICATE_TASK_DAYS_BEFORE), 'anticipate'), today);
}

const renewalDescription = (expiresAt: ISODate) =>
  `Certificado digital da empresa vence em ${formatDateBR(expiresAt)}.\nAgendar a renovação com o cliente e, depois de emitido, atualizar o novo vencimento no cadastro (Documentos).`;

/**
 * Creates the renewal task of each active client's digital certificate expiring within the next
 * CERTIFICATE_RENEWAL_LEAD_DAYS days (or expired up to 30 days ago) that has none yet. Returns how many.
 */
export async function ensureCertificateRenewals(
  db: DbExecutor,
  cipher: FieldCipher,
  workspaceId: string,
  today: ISODate,
  /** `fallback`: responsible when the department has no members (the request's person, or the owner in the job). */
  options: { clientId?: string; fallback: string | null },
): Promise<number> {
  const { clientId } = options;
  const due = await db
    .select({ clientId: clientDocuments.clientId, expiresAt: clientDocuments.expiresAt })
    .from(clientDocuments)
    .innerJoin(contacts, and(eq(contacts.workspaceId, clientDocuments.workspaceId), eq(contacts.id, clientDocuments.clientId)))
    .where(
      and(
        eq(clientDocuments.workspaceId, workspaceId),
        eq(clientDocuments.kind, 'digital_certificate'),
        gte(clientDocuments.expiresAt, addDays(today, -30)),
        lte(clientDocuments.expiresAt, addDays(today, CERTIFICATE_RENEWAL_LEAD_DAYS)),
        eq(contacts.status, 'active'),
        clientId ? eq(clientDocuments.clientId, clientId) : undefined,
      ),
    );
  if (due.length === 0) return 0;
  const done = await db
    .select({ clientId: certificateRenewals.clientId, expiresAt: certificateRenewals.expiresAt })
    .from(certificateRenewals)
    .where(and(eq(certificateRenewals.workspaceId, workspaceId), inArray(certificateRenewals.clientId, [...new Set(due.map((d) => d.clientId))])));
  const seen = new Set(done.map((r) => `${r.clientId}:${r.expiresAt}`));
  const todo = due.filter((d) => d.expiresAt && !seen.has(`${d.clientId}:${d.expiresAt}`));
  if (todo.length === 0) return 0;

  const societario = await certificateDepartment(db, workspaceId);
  const categoryId = await certificateCategory(db, workspaceId);
  const assigneeId = await certificateAssignee(db, workspaceId, societario, options.fallback);
  if (!assigneeId) return 0;
  // A task stays in its responsible's department (like every task, resolveTaskDepartment): a person outside
  // the Societário (no members there) gets it in their own department; without one, the Societário.
  const [own] = await db
    .select({ departmentId: taskDepartmentMembers.departmentId })
    .from(taskDepartmentMembers)
    .where(and(eq(taskDepartmentMembers.workspaceId, workspaceId), eq(taskDepartmentMembers.userId, assigneeId)))
    .orderBy(sql`${taskDepartmentMembers.departmentId} = ${societario} desc`, asc(taskDepartmentMembers.createdAt))
    .limit(1);
  const departmentId = own?.departmentId ?? societario;
  let created = 0;
  for (const d of todo) {
    const expiresAt = d.expiresAt!;
    const [claim] = await db
      .insert(certificateRenewals)
      .values({ workspaceId, clientId: d.clientId, expiresAt })
      .onConflictDoNothing({ target: [certificateRenewals.workspaceId, certificateRenewals.clientId, certificateRenewals.expiresAt] })
      .returning({ id: certificateRenewals.id });
    if (!claim) continue;
    const description = await encryptTaskText(cipher, TASK_DESCRIPTION, renewalDescription(expiresAt));
    const dueDate = renewalDueDate(expiresAt, today);
    // A date corrected while the renewal is still open moves that task (audit 08/12/2026: one task per
    // client, not one per date typed).
    const [open] = await db
      .select({ id: tasks.id })
      .from(certificateRenewals)
      .innerJoin(tasks, and(eq(tasks.workspaceId, certificateRenewals.workspaceId), eq(tasks.id, certificateRenewals.taskId)))
      .where(and(eq(certificateRenewals.workspaceId, workspaceId), eq(certificateRenewals.clientId, d.clientId), sql`${tasks.status} not in ('done', 'canceled')`))
      .limit(1);
    if (open) {
      await db.update(tasks).set({ description, dueDate }).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, open.id)));
      await db.update(certificateRenewals).set({ taskId: open.id }).where(and(eq(certificateRenewals.workspaceId, workspaceId), eq(certificateRenewals.id, claim.id)));
      continue;
    }
    const [task] = await db
      .insert(tasks)
      .values({
        workspaceId,
        title: 'Renovar certificado digital',
        description,
        clientId: d.clientId,
        departmentId,
        categoryId,
        assigneeId,
        priority: 'high',
        status: 'todo',
        startDate: minISO(today, dueDate),
        dueDate,
        createdByName: AUTOMATIC_AUTHOR,
      })
      .returning({ id: tasks.id });
    await db.update(certificateRenewals).set({ taskId: task!.id }).where(and(eq(certificateRenewals.workspaceId, workspaceId), eq(certificateRenewals.id, claim.id)));
    created += 1;
  }
  return created;
}
