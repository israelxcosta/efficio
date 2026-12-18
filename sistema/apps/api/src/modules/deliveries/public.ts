// The public delivery page (`/d/<token>` on the web, no login): the client sees the files of the delivery
// and downloads them while the link is valid (30 days, not revoked). Like the onboarding page, the token
// travels only in the path; to learn the workspace, a short transaction as the tenant role with no
// workspace and `app.delivery_token` = its SHA-256 (policy `task_deliveries_public_token`, migration 0034)
// shows that single active row. Every opening and download is recorded. Unknown, expired and revoked
// tokens get the same 404. Free of Node-only imports (browser demo).

import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  deliveryTokenSchema,
  type PublicDelivery,
  type TaskAttachmentType,
} from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { taskAttachments, taskDeliveries, tasks } from '../../db/schema';
import { sha256Hex } from '../../lib/crypto/encoding';
import { AppError, ValidationError } from '../../lib/errors';
import { maskIp } from '../../lib/ip';
import { executeRows } from '../../lib/sql';
import { buildZip, uniqueZipNames } from '../../lib/zip';
import { TENANT_STATEMENT_TIMEOUT } from '../../lib/tenant';
import { inTenant } from '../../lib/tenant-scope';
import { getClientOrThrow } from '../common/ownership';
import { getBranding } from '../office/service';
import { summarizeUserAgent, type Visitor } from '../onboarding/public';
import { ATTACHMENT_NAME, decryptTaskText } from '../tasks/encrypted-text';
import { competenceOf, deliveryStatus, recordDeliveryEvent } from './service';

export const DELIVERY_UNAVAILABLE_MESSAGE =
  'Link inválido ou expirado. Peça um novo envio ao escritório.';

export class DeliveryUnavailableError extends AppError {
  constructor() {
    super(404, 'not_found', DELIVERY_UNAVAILABLE_MESSAGE);
  }
}

async function routeOf(
  system: DbExecutor,
  token: string,
): Promise<{ workspaceId: string; deliveryId: string }> {
  if (!deliveryTokenSchema.safeParse(token).success) throw new DeliveryUnavailableError();
  const hash = await sha256Hex(token);
  const [route] = await system.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('role', 'effinance_app', true), set_config('app.delivery_token', ${hash}, true),
                 set_config('statement_timeout', ${TENANT_STATEMENT_TIMEOUT}, true)`,
    );
    return executeRows<{ workspace_id: string; id: string }>(
      tx,
      sql`select workspace_id, id from task_deliveries where token_hash = ${hash}`,
    );
  });
  if (!route) throw new DeliveryUnavailableError();
  return { workspaceId: route.workspace_id, deliveryId: route.id };
}

async function activeDelivery(db: DbExecutor, workspaceId: string, deliveryId: string) {
  const [row] = await db
    .select()
    .from(taskDeliveries)
    .where(and(eq(taskDeliveries.workspaceId, workspaceId), eq(taskDeliveries.id, deliveryId)));
  if (!row || deliveryStatus(row) !== 'active') throw new DeliveryUnavailableError();
  return row;
}

const visit = (visitor: Visitor) => ({
  ...summarizeUserAgent(visitor.userAgent),
  ip: maskIp(visitor.ip),
});

/** The page: office, client, task and the files still in the task. Records the opening. */
export async function openPublicDelivery(
  system: DbExecutor,
  token: string,
  visitor: Visitor,
): Promise<PublicDelivery> {
  const route = await routeOf(system, token);
  return inTenant(system, route.workspaceId, async (db, cipher) => {
    const delivery = await activeDelivery(db, route.workspaceId, route.deliveryId);
    const [task] = await db
      .select({
        title: tasks.title,
        dueDate: tasks.dueDate,
        competence: tasks.competence,
        referenceMonth: tasks.referenceMonth,
      })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, route.workspaceId), eq(tasks.id, delivery.taskId)));
    if (!task) throw new DeliveryUnavailableError();
    const client = await getClientOrThrow(db, route.workspaceId, delivery.clientId);
    const files = await db
      .select({
        id: taskAttachments.id,
        fileName: taskAttachments.fileName,
        sizeBytes: taskAttachments.sizeBytes,
        contentType: taskAttachments.contentType,
      })
      .from(taskAttachments)
      .where(
        and(
          eq(taskAttachments.workspaceId, route.workspaceId),
          eq(taskAttachments.taskId, delivery.taskId),
          inArray(taskAttachments.id, delivery.attachmentIds),
        ),
      );
    const branding = await getBranding({ db, workspaceId: route.workspaceId, cipher, today: '' });
    await recordDeliveryEvent(db, route.workspaceId, delivery.id, {
      kind: 'opened',
      attachmentId: null,
      ...visit(visitor),
    });
    const order = new Map(delivery.attachmentIds.map((id, i) => [id, i]));
    return {
      officeName: branding.name?.trim() ? branding.name : 'Efficio Contabilidade',
      clientName: client.tradeName?.trim() ? client.tradeName : client.name,
      title: task.title,
      competence: competenceOf(task),
      expiresAt: delivery.expiresAt.toISOString(),
      files: await Promise.all(
        files
          .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
          .map(async (f) => ({
            id: f.id,
            name: await decryptTaskText(cipher, ATTACHMENT_NAME, f.fileName),
            sizeBytes: f.sizeBytes,
            contentType: f.contentType,
          })),
      ),
    };
  });
}

/** One file of the delivery (only those it lists), decrypted. Records the download. */
export async function downloadPublicFile(
  system: DbExecutor,
  token: string,
  fileId: string,
  visitor: Visitor,
): Promise<{ fileName: string; contentType: TaskAttachmentType; content: Uint8Array }> {
  const route = await routeOf(system, token);
  return inTenant(system, route.workspaceId, async (db, cipher) => {
    const delivery = await activeDelivery(db, route.workspaceId, route.deliveryId);
    if (!delivery.attachmentIds.includes(fileId)) throw new DeliveryUnavailableError();
    const [row] = await db
      .select({
        fileName: taskAttachments.fileName,
        contentType: taskAttachments.contentType,
        content: taskAttachments.content,
      })
      .from(taskAttachments)
      .where(
        and(
          eq(taskAttachments.workspaceId, route.workspaceId),
          eq(taskAttachments.taskId, delivery.taskId),
          eq(taskAttachments.id, fileId),
        ),
      );
    if (!row) throw new DeliveryUnavailableError();
    await recordDeliveryEvent(db, route.workspaceId, delivery.id, {
      kind: 'downloaded',
      attachmentId: fileId,
      ...visit(visitor),
    });
    return {
      fileName: await decryptTaskText(cipher, ATTACHMENT_NAME, row.fileName),
      contentType: row.contentType,
      content: await cipher.decryptBytes('task_attachments', 'content', fileId, row.content),
    };
  });
}

/** The zip of "Baixar tudo" is refused past this total (a task holds at most 50 MB of attachments, so this is a safety net). */
export const MAX_ZIP_BYTES = 100 * 1024 * 1024;

/** Name of the zip: `<client>-<title>.zip`, without characters that break a path. */
export function zipFileName(clientName: string, title: string): string {
  const clean = `${clientName}-${title}`
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim();
  return `${clean || 'arquivos'}.zip`;
}

/** Every file of the delivery that still exists, in the order of the delivery, as one zip. One download event per file. */
export async function downloadPublicZip(
  system: DbExecutor,
  token: string,
  visitor: Visitor,
  maxBytes: number = MAX_ZIP_BYTES,
): Promise<{ fileName: string; content: Uint8Array }> {
  const route = await routeOf(system, token);
  return inTenant(system, route.workspaceId, async (db, cipher) => {
    const delivery = await activeDelivery(db, route.workspaceId, route.deliveryId);
    const [task] = await db
      .select({ title: tasks.title })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, route.workspaceId), eq(tasks.id, delivery.taskId)));
    if (!task) throw new DeliveryUnavailableError();
    const client = await getClientOrThrow(db, route.workspaceId, delivery.clientId);
    const sizes = await db
      .select({ id: taskAttachments.id, sizeBytes: taskAttachments.sizeBytes })
      .from(taskAttachments)
      .where(
        and(
          eq(taskAttachments.workspaceId, route.workspaceId),
          eq(taskAttachments.taskId, delivery.taskId),
          inArray(taskAttachments.id, delivery.attachmentIds),
        ),
      );
    if (sizes.length === 0) throw new DeliveryUnavailableError();
    if (sizes.reduce((sum, r) => sum + r.sizeBytes, 0) > maxBytes) {
      throw new ValidationError('Os arquivos passam de 100 MB juntos. Baixe um por vez.');
    }
    const order = new Map(delivery.attachmentIds.map((id, i) => [id, i]));
    const rows = await db
      .select({
        id: taskAttachments.id,
        fileName: taskAttachments.fileName,
        content: taskAttachments.content,
      })
      .from(taskAttachments)
      .where(
        and(
          eq(taskAttachments.workspaceId, route.workspaceId),
          eq(taskAttachments.taskId, delivery.taskId),
          inArray(taskAttachments.id, delivery.attachmentIds),
        ),
      );
    rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const names = uniqueZipNames(
      await Promise.all(rows.map((r) => decryptTaskText(cipher, ATTACHMENT_NAME, r.fileName))),
    );
    const modified = new Date();
    const entries = [];
    for (const [i, r] of rows.entries()) {
      entries.push({
        name: names[i]!,
        data: await cipher.decryptBytes('task_attachments', 'content', r.id, r.content),
        modified,
      });
      await recordDeliveryEvent(db, route.workspaceId, delivery.id, {
        kind: 'downloaded',
        attachmentId: r.id,
        ...visit(visitor),
      });
    }
    return {
      fileName: zipFileName(client.tradeName?.trim() ? client.tradeName : client.name, task.title),
      content: buildZip(entries),
    };
  });
}
