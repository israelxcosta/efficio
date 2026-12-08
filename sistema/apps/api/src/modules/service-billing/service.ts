// Service billing (owner, 08/12/2026; migration 0042).
// - "Tabela de serviços": a price per task category. Concluding a task of a priced category, with a
//   client, bills that client once (task_charges): a receivable due on the client's next fee due date
//   ("vencimento junto do honorário"), in "Serviços avulsos › <categoria>".
// - Digital certificate: 10 days before a client's certificate expires (client documents), a renewal
//   task is created in the "Societário" department, category "Certificado digital", due 3 days before
//   the expiry, high priority (it shows in the responsible's daily e-mail). One task per expiry date
//   (certificate_renewals): a new expiry typed after the renewal gets its own task next time.
// Runs inside the office's transaction (RLS); no Node-only imports (the demo runs these modules).

import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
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
  type MonthKey,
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
import { NotFoundError } from '../../lib/errors';
import { ensureCategoryPath } from '../categories/service';
import { encryptNotes } from '../transactions/notes';
import { encryptTaskText, TASK_DESCRIPTION } from '../tasks/encrypted-text';

/** Author of the tasks created by the system. */
export const AUTOMATIC_AUTHOR = 'Automático';

// ---------------------------------------------------------------------------
// Tabela de serviços
// ---------------------------------------------------------------------------

export async function listServicePrices(db: DbExecutor, workspaceId: string): Promise<ServicePricesResponse> {
  const rows = await db
    .select({ categoryId: taskCategories.id, categoryName: taskCategories.name, color: taskCategories.color, amount: servicePrices.amount })
    .from(taskCategories)
    .leftJoin(servicePrices, and(eq(servicePrices.workspaceId, taskCategories.workspaceId), eq(servicePrices.categoryId, taskCategories.id)))
    .where(eq(taskCategories.workspaceId, workspaceId))
    .orderBy(asc(taskCategories.name));
  return { items: rows.map((r) => ({ ...r, amount: r.amount ?? null })) };
}

/** Sets the price of a task category; 0 removes it (the category is no longer charged). */
export async function setServicePrice(db: DbExecutor, workspaceId: string, categoryId: string, amount: number): Promise<void> {
  const [category] = await db
    .select({ id: taskCategories.id })
    .from(taskCategories)
    .where(and(eq(taskCategories.workspaceId, workspaceId), eq(taskCategories.id, categoryId)));
  if (!category) throw new NotFoundError('Categoria não encontrada');
  if (amount === 0) {
    await db.delete(servicePrices).where(and(eq(servicePrices.workspaceId, workspaceId), eq(servicePrices.categoryId, categoryId)));
    return;
  }
  await db
    .insert(servicePrices)
    .values({ workspaceId, categoryId, amount })
    .onConflictDoUpdate({ target: [servicePrices.workspaceId, servicePrices.categoryId], set: { amount, updatedAt: new Date() } });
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
    .where(and(eq(servicePrices.workspaceId, workspaceId), eq(servicePrices.categoryId, task.categoryId)));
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
      accountId: null,
      contactId: task.clientId,
      categoryId: cats.categoryId,
      subcategoryId: cats.subcategories[price.categoryName],
      paymentMethod: 'bank_slip',
    })
    .returning({ id: transactions.id });
  await db.update(taskCharges).set({ transactionId: row!.id }).where(and(eq(taskCharges.workspaceId, workspaceId), eq(taskCharges.id, claim.id)));
  return { transactionId: row!.id, amount: price.amount, dueDate };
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
