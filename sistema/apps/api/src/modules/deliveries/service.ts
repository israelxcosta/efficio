// Deliveries of a task's files to the client (owner, 02/12/2026; docs/api.md → "Entregas ao cliente").
// The files go as a link of the office valid for 30 days (`/d/<token>`): by e-mail, sent by the server
// from the office's sender with Reply-To to the office's e-mail, or by WhatsApp, opened by the person
// (`wa.me` with the message, or the client's group invite link with the message on the clipboard). The
// texts come from the office's templates (Configurações → Envios). Every opening and download of the
// page is recorded: the protocol of the delivery. Free of Node-only imports (browser demo).

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  DEFAULT_DELIVERY_TEMPLATES,
  DELIVERY_LINK_DAYS,
  fillDeliveryTemplate,
  formatDateBR,
  formatMonthKey,
  TASK_TIME_ZONE,
  dateInTimeZone,
  splitExtraEmails,
  whatsappGroupLink,
  type deliveryInputSchema,
  type DeliveryCreated,
  type DeliveryPlaceholder,
  type DeliveryStatus,
  type DeliveryTemplates,
  type deliveryTemplatesInputSchema,
  type DeliveryTemplatesResponse,
  type DeliveryView,
  type MonthKey,
  type TaskStatus,
} from '@effinance/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../db/client';
import { deliveryTemplates, offices, taskAttachments, taskDeliveries, taskDeliveryEvents, taskDepartments, tasks, type TaskDeliveryRow } from '../../db/schema';
import { randomToken, sha256Hex } from '../../lib/crypto/encoding';
import type { FieldCipher } from '../../lib/crypto/field-cipher';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { oneLine, type Mailer } from '../../lib/mailer';
import { getClientOrThrow } from '../common/ownership';
import { getBranding } from '../office/service';
import { whatsappNumber } from '../onboarding/service';
import { assertCanEditTask, type TaskContext } from '../tasks/access';
import { ATTACHMENT_NAME, decryptTaskText } from '../tasks/encrypted-text';
import { changeTaskStatus } from '../tasks/service';
import { myName } from '../tasks/shared';
import { deliveryEmailHtml, deliveryEmailText, type DeliveryEmailInput } from './email';

const DELIVERIES = 'task_deliveries';
const CONTACTS = 'contacts';
/** Events kept per delivery (the page is public: a loop must not grow the table without end). */
export const MAX_EVENTS_PER_DELIVERY = 1000;
/** The same visitor opening the page again within this window counts once. */
export const EVENT_DEDUP_MINUTES = 30;
const OPEN_STATUSES: readonly TaskStatus[] = ['todo', 'in_progress', 'waiting_client'];

type Ctx = Pick<TaskContext, 'db' | 'workspaceId' | 'cipher'>;

// --- templates -------------------------------------------------------------------------------------

export async function getTemplates(ctx: Pick<Ctx, 'db' | 'workspaceId'>): Promise<DeliveryTemplatesResponse> {
  const [row] = await ctx.db.select().from(deliveryTemplates).where(eq(deliveryTemplates.workspaceId, ctx.workspaceId));
  if (!row) return { ...DEFAULT_DELIVERY_TEMPLATES, saved: false };
  return { emailSubject: row.emailSubject, emailBody: row.emailBody, whatsappText: row.whatsappText, signature: row.signature, saved: true };
}

export async function saveTemplates(
  ctx: { db: DbExecutor; workspaceId: string; userId: string },
  input: z.output<typeof deliveryTemplatesInputSchema>,
): Promise<DeliveryTemplatesResponse> {
  const values = { emailSubject: input.emailSubject, emailBody: input.emailBody, whatsappText: input.whatsappText, signature: input.signature ?? '' };
  await ctx.db
    .insert(deliveryTemplates)
    .values({ workspaceId: ctx.workspaceId, ...values, updatedBy: ctx.userId })
    .onConflictDoUpdate({ target: deliveryTemplates.workspaceId, set: { ...values, updatedBy: ctx.userId, updatedAt: new Date() } });
  return { ...values, saved: true };
}

// --- helpers ---------------------------------------------------------------------------------------

export function deliveryStatus(row: Pick<TaskDeliveryRow, 'revokedAt' | 'expiresAt'>, at: Date = new Date()): DeliveryStatus {
  if (row.revokedAt) return 'revoked';
  return row.expiresAt.getTime() <= at.getTime() ? 'expired' : 'active';
}

/** Competence shown in the message: the task's reference month, else the month of its due date. */
export function competenceOf(task: { referenceMonth: MonthKey | null; competence: MonthKey | null; dueDate: string | null }): string | null {
  const key = task.referenceMonth ?? task.competence ?? (task.dueDate ? (task.dueDate.slice(0, 7) as MonthKey) : null);
  return key ? formatMonthKey(key) : null;
}

/** Subject, text and (WhatsApp) where to open, from the templates and the delivery's values. */
export function deliveryMessages(templates: DeliveryTemplates, values: Partial<Record<DeliveryPlaceholder, string>>) {
  const fill = (t: string) => fillDeliveryTemplate(t, values);
  return {
    subject: oneLine(fill(templates.emailSubject)),
    /** The message of the e-mail (the files, buttons and link are added by email.ts). */
    email: fill(templates.emailBody).trim(),
    signature: fill(templates.signature).trim(),
    whatsapp: fill(templates.whatsappText).trim(),
  };
}

export async function fileNames(ctx: Ctx, taskId: string, ids?: readonly string[]): Promise<Map<string, string>> {
  const rows = await ctx.db
    .select({ id: taskAttachments.id, fileName: taskAttachments.fileName })
    .from(taskAttachments)
    .where(and(eq(taskAttachments.workspaceId, ctx.workspaceId), eq(taskAttachments.taskId, taskId), ids ? inArray(taskAttachments.id, [...ids]) : undefined));
  const out = new Map<string, string>();
  for (const r of rows) out.set(r.id, await decryptTaskText(ctx.cipher, ATTACHMENT_NAME, r.fileName));
  return out;
}

async function toView(ctx: Ctx, row: TaskDeliveryRow, names: Map<string, string>, at: Date): Promise<DeliveryView> {
  const scope = and(eq(taskDeliveryEvents.workspaceId, ctx.workspaceId), eq(taskDeliveryEvents.deliveryId, row.id));
  // The 200 most recent, plus the first opening and the first download of each file (the proof of the
  // delivery never falls off the list, however many accesses came after).
  const [recent, firsts] = await Promise.all([
    ctx.db.select().from(taskDeliveryEvents).where(scope).orderBy(desc(taskDeliveryEvents.at)).limit(200),
    ctx.db
      .selectDistinctOn([taskDeliveryEvents.kind, taskDeliveryEvents.attachmentId])
      .from(taskDeliveryEvents)
      .where(scope)
      .orderBy(taskDeliveryEvents.kind, taskDeliveryEvents.attachmentId, taskDeliveryEvents.at),
  ]);
  const byId = new Map([...recent, ...firsts].map((e) => [e.id, e]));
  const events = [...byId.values()].sort((x, y) => y.at.getTime() - x.at.getTime());
  return {
    id: row.id,
    channel: row.channel,
    recipient: row.recipient,
    recipientName: await ctx.cipher.decrypt(DELIVERIES, 'recipientName', row.recipientName),
    to: (await ctx.cipher.decrypt(DELIVERIES, 'recipientTo', row.recipientTo)) ?? '',
    files: row.attachmentIds.map((id) => ({ id, name: names.get(id) ?? null })),
    sentAt: row.createdAt.toISOString(),
    sentByName: row.createdByName,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    revokedByName: row.revokedByName,
    status: deliveryStatus(row, at),
    events: events.map((e) => ({
      kind: e.kind,
      fileName: e.attachmentId ? (names.get(e.attachmentId) ?? null) : null,
      fileId: e.attachmentId,
      at: e.at.toISOString(),
      device: e.device,
      browser: e.browser,
      os: e.os,
      ip: e.ip,
    })),
  };
}

export async function taskRow(ctx: Ctx, taskId: string) {
  const [row] = await ctx.db
    .select({
      id: tasks.id,
      title: tasks.title,
      clientId: tasks.clientId,
      status: tasks.status,
      dueDate: tasks.dueDate,
      competence: tasks.competence,
      referenceMonth: tasks.referenceMonth,
      department: taskDepartments.name,
      assigneeId: tasks.assigneeId,
      createdBy: tasks.createdBy,
    })
    .from(tasks)
    .leftJoin(taskDepartments, and(eq(taskDepartments.workspaceId, tasks.workspaceId), eq(taskDepartments.id, tasks.departmentId)))
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, taskId)));
  if (!row) throw new NotFoundError('Tarefa não encontrada');
  return row;
}

/** Destination of a delivery from the client's registry (encrypted fields), or a clear 422. */
async function destination(cipher: FieldCipher, client: Awaited<ReturnType<typeof getClientOrThrow>>, channel: 'email' | 'whatsapp', recipient: 'company' | 'responsible' | 'group') {
  const clientName = client.tradeName?.trim() ? client.tradeName : client.name;
  if (recipient === 'group') {
    const link = whatsappGroupLink(await cipher.decrypt(CONTACTS, 'whatsappGroup', client.whatsappGroup));
    if (!link) throw new ValidationError('O cadastro do cliente não tem o link do grupo do WhatsApp.');
    return { to: link, name: clientName };
  }
  const company = recipient === 'company';
  const name = company ? clientName : await cipher.decrypt(CONTACTS, 'responsibleName', client.responsibleName);
  if (channel === 'email') {
    const raw = await cipher.decrypt(CONTACTS, company ? 'email' : 'responsibleEmail', company ? client.email : client.responsibleEmail);
    // The company's e-mail goes with its extra ones (owner, 02/12/2026): one message per address.
    const extra = company ? splitExtraEmails(await cipher.decrypt(CONTACTS, 'extraEmails', client.extraEmails)) : [];
    const list = [...new Set([raw, ...extra].map((e) => e?.trim().toLowerCase()).filter((e): e is string => Boolean(e)))];
    if (list.length === 0) throw new ValidationError(`O cadastro do cliente não tem e-mail ${company ? 'da empresa' : 'do responsável'}.`);
    return { to: list.join(', '), emails: list, name };
  }
  const raw = await cipher.decrypt(CONTACTS, company ? 'phone' : 'responsiblePhone', company ? client.phone : client.responsiblePhone);
  const to = raw ? whatsappNumber(raw) : null;
  if (!to) throw new ValidationError(`O cadastro do cliente não tem um celular válido ${company ? 'da empresa' : 'do responsável'}.`);
  return { to, name };
}

// --- deliveries ------------------------------------------------------------------------------------

export interface DeliveryOptions {
  appUrl: string;
  mailer: Mailer;
  now?: Date;
}

export async function createDelivery(
  ctx: TaskContext,
  taskId: string,
  input: z.output<typeof deliveryInputSchema>,
  options: DeliveryOptions,
): Promise<DeliveryCreated & { clientId: string; concluded: boolean }> {
  const task = await taskRow(ctx, taskId);
  // Sending the files of a task is changing it: its responsible, who created it or the owner (audit 13/12/2026).
  assertCanEditTask(ctx, task);
  if (!task.clientId) throw new ValidationError('A tarefa não tem cliente: escolha o cliente antes de enviar.');
  const ids = [...new Set(input.attachmentIds)];
  const names = await fileNames(ctx, taskId, ids);
  if (names.size !== ids.length) throw new ValidationError('Algum arquivo escolhido não está mais na tarefa.');
  const client = await getClientOrThrow(ctx.db, ctx.workspaceId, task.clientId);
  const dest = await destination(ctx.cipher, client, input.channel, input.recipient);

  const createdAt = options.now ?? new Date();
  const expiresAt = new Date(createdAt.getTime() + DELIVERY_LINK_DAYS * 86_400_000);
  const token = randomToken(32);
  const [row] = await ctx.db
    .insert(taskDeliveries)
    .values({
      workspaceId: ctx.workspaceId,
      taskId,
      clientId: task.clientId,
      tokenHash: await sha256Hex(token),
      channel: input.channel,
      recipient: input.recipient,
      recipientName: await ctx.cipher.encrypt(DELIVERIES, 'recipientName', dest.name),
      recipientTo: (await ctx.cipher.encrypt(DELIVERIES, 'recipientTo', dest.to))!,
      attachmentIds: ids,
      createdBy: ctx.userId,
      createdByName: myName(ctx),
      createdAt,
      expiresAt,
    })
    .returning();

  const url = `${options.appUrl.replace(/\/+$/, '')}/d/${token}`;
  const [templates, branding, [office]] = await Promise.all([
    getTemplates(ctx),
    getBranding(ctx),
    ctx.db.select({ email: offices.email }).from(offices).where(eq(offices.workspaceId, ctx.workspaceId)),
  ]);
  const officeName = branding.name?.trim() ? branding.name : 'Efficio Contabilidade';
  const expires = formatDateBR(dateInTimeZone(expiresAt, TASK_TIME_ZONE));
  const clientName = client.tradeName?.trim() ? client.tradeName : client.name;
  const messages = deliveryMessages(templates, {
    '{cliente}': client.tradeName?.trim() ? client.tradeName : client.name,
    '{tarefa}': task.title,
    '{competencia}': competenceOf(task) ?? '',
    '{departamento}': task.department ?? '',
    '{arquivos}': ids.map((id) => `• ${names.get(id)}`).join('\n'),
    '{link}': url,
    '{validade}': expires,
    '{responsavel}': myName(ctx),
    '{escritorio}': officeName,
  });

  // Concluding first (audit 03/12/2026): a refusal (not allowed to edit the task, missing steps)
  // stops here, before any e-mail reaches the client with a link that would never exist.
  let concluded = false;
  if (input.conclude && OPEN_STATUSES.includes(task.status)) {
    await changeTaskStatus(ctx, taskId, 'done');
    concluded = true;
  }

  let openUrl: string | null = null;
  let message: string;
  if (input.channel === 'email') {
    const sizes = await ctx.db
      .select({ id: taskAttachments.id, sizeBytes: taskAttachments.sizeBytes })
      .from(taskAttachments)
      .where(and(eq(taskAttachments.workspaceId, ctx.workspaceId), inArray(taskAttachments.id, ids)));
    const size = new Map(sizes.map((r) => [r.id, r.sizeBytes]));
    const email: DeliveryEmailInput = {
      officeName,
      title: task.title,
      clientName,
      competence: competenceOf(task),
      message: messages.email,
      signature: messages.signature,
      pageUrl: url,
      expires,
      files: ids.map((id) => ({ id, name: names.get(id)!, sizeBytes: size.get(id) ?? 0 })),
    };
    message = deliveryEmailText(email);
    // Inside the transaction: if the e-mail cannot go, nothing is recorded (nor the task concluded).
    const html = deliveryEmailHtml(email);
    for (const to of dest.emails ?? [dest.to]) {
      await options.mailer.send({
        to,
        subject: messages.subject,
        text: message,
        html,
        replyTo: office?.email ?? undefined,
        // Not retried: the screen says it failed and nothing is recorded (the delivery rolls back).
        meta: { kind: 'delivery', workspaceId: ctx.workspaceId, ref: `task:${taskId}` },
      });
    }
  } else {
    message = messages.whatsapp;
    openUrl = input.recipient === 'group' ? dest.to : `https://wa.me/${dest.to}?text=${encodeURIComponent(message)}`;
  }

  return { delivery: await toView(ctx, row!, names, createdAt), url, message, openUrl, clientId: task.clientId, concluded };
}

export async function listDeliveries(ctx: Ctx, taskId: string): Promise<DeliveryView[]> {
  await taskRow(ctx, taskId);
  const rows = await ctx.db
    .select()
    .from(taskDeliveries)
    .where(and(eq(taskDeliveries.workspaceId, ctx.workspaceId), eq(taskDeliveries.taskId, taskId)))
    .orderBy(desc(taskDeliveries.createdAt));
  if (rows.length === 0) return [];
  const names = await fileNames(ctx, taskId);
  const at = new Date();
  return Promise.all(rows.map((r) => toView(ctx, r, names, at)));
}

/** Ends a link before its 30 days (already revoked: nothing changes). Returns whether it changed. */
export async function revokeDelivery(ctx: TaskContext, taskId: string, deliveryId: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ revokedAt: taskDeliveries.revokedAt, createdBy: taskDeliveries.createdBy })
    .from(taskDeliveries)
    .where(and(eq(taskDeliveries.workspaceId, ctx.workspaceId), eq(taskDeliveries.taskId, taskId), eq(taskDeliveries.id, deliveryId)));
  if (!row) throw new NotFoundError('Envio não encontrado');
  // Who sent it, or who can change the task (audit 13/12/2026: not any member).
  if (row.createdBy !== ctx.userId) assertCanEditTask(ctx, await taskRow(ctx, taskId));
  if (row.revokedAt) return false;
  await ctx.db
    .update(taskDeliveries)
    .set({ revokedAt: new Date(), revokedBy: ctx.userId, revokedByName: myName(ctx) })
    .where(and(eq(taskDeliveries.workspaceId, ctx.workspaceId), eq(taskDeliveries.id, deliveryId)));
  return true;
}

/** The protocol (openings/downloads: IP, device) is kept 12 months after the link expires (LGPD: minimization). */
export const DELIVERY_EVENTS_RETENTION_MONTHS = 12;
/** The delivery itself (who received which files, when) is the office's receipt: kept 5 years. */
export const DELIVERY_RETENTION_YEARS = 5;

/** Deletes the protocol of links expired more than 12 months ago and deliveries older than 5 years. */
export async function purgeExpiredDeliveries(db: DbExecutor, workspaceId: string): Promise<{ events: number; deliveries: number }> {
  const events = await db
    .delete(taskDeliveryEvents)
    .where(
      and(
        eq(taskDeliveryEvents.workspaceId, workspaceId),
        sql`${taskDeliveryEvents.deliveryId} in (select id from task_deliveries where workspace_id = ${workspaceId}
              and expires_at < now() - make_interval(months => ${DELIVERY_EVENTS_RETENTION_MONTHS}))`,
      ),
    )
    .returning({ id: taskDeliveryEvents.id });
  const deliveries = await db
    .delete(taskDeliveries)
    .where(and(eq(taskDeliveries.workspaceId, workspaceId), sql`${taskDeliveries.expiresAt} < now() - make_interval(years => ${DELIVERY_RETENTION_YEARS})`))
    .returning({ id: taskDeliveries.id });
  return { events: events.length, deliveries: deliveries.length };
}

/** Records an opening or a download (the same visitor within 30 minutes counts once; capped per delivery). */
export async function recordDeliveryEvent(
  db: DbExecutor,
  workspaceId: string,
  deliveryId: string,
  event: { kind: 'opened' | 'downloaded'; attachmentId: string | null; device: 'mobile' | 'tablet' | 'desktop' | 'unknown'; browser: string | null; os: string | null; ip: string | null },
): Promise<void> {
  const scope = and(eq(taskDeliveryEvents.workspaceId, workspaceId), eq(taskDeliveryEvents.deliveryId, deliveryId));
  const [stats] = await db
    .select({
      n: sql<number>`count(*)`.mapWith(Number),
      recent: sql<number>`count(*) filter (where ${taskDeliveryEvents.at} > now() - make_interval(mins => ${EVENT_DEDUP_MINUTES})
        and ${taskDeliveryEvents.kind} = ${event.kind} and ${taskDeliveryEvents.attachmentId} is not distinct from ${event.attachmentId}::uuid
        and ${taskDeliveryEvents.ip} is not distinct from ${event.ip} and ${taskDeliveryEvents.device} = ${event.device}
        and ${taskDeliveryEvents.browser} is not distinct from ${event.browser})`.mapWith(Number),
    })
    .from(taskDeliveryEvents)
    .where(scope);
  if ((stats?.recent ?? 0) > 0) return;
  if ((stats?.n ?? 0) >= MAX_EVENTS_PER_DELIVERY) {
    // Past the cap, the first opening and the first download of each file are still recorded: someone
    // flooding the link (pentest 02/12/2026, B-1) cannot erase the proof that the client downloaded it.
    const [first] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(taskDeliveryEvents)
      .where(and(scope, eq(taskDeliveryEvents.kind, event.kind), sql`${taskDeliveryEvents.attachmentId} is not distinct from ${event.attachmentId}::uuid`));
    if ((first?.n ?? 0) > 0) return;
  }
  await db.insert(taskDeliveryEvents).values({ workspaceId, deliveryId, ...event });
}
