// The office's Google Drive (owner, 02/12/2026; docs/api.md → "Google Drive do escritório"). The owner
// connects the Google account once; from then on each task attachment is copied to
// `EFFICIO CONTABILIDADE/<RAZÃO SOCIAL>/<DEPARTAMENTO>/<ANO>/<MM - MÊS>` (the task's competence, else its due
// date, else the upload date). The file stays in the system too (the delivery links serve it from there):
// the Drive is the office's archive. Network calls happen outside the tenant transactions; failures are
// recorded on the attachment and retried by the daily job.

import { and, asc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { MONTH_NAMES, type MonthKey } from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { contacts, driveConnections, driveFolders, offices, taskAttachments, taskDepartments, tasks, users, workspaceMembers } from '../../db/schema';
import { toBase64Url } from '../../lib/crypto/encoding';
import { ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors';
import { inTenant } from '../../lib/tenant-scope';
import { ATTACHMENT_NAME, decryptTaskText } from '../tasks/encrypted-text';
import { DriveAuthError, type DriveProvider } from './provider';

export interface DriveSetup {
  provider: DriveProvider;
  /** Signs the OAuth `state` (a key of its own, derived from JWT_SECRET in setup.ts). */
  stateSecret: string;
  /** The browser-binding cookie only over HTTPS (production). */
  secureCookie?: boolean;
}

/** Cookie that ties the OAuth `state` to the browser that asked (audit 02/12/2026: replay and login CSRF). */
export const DRIVE_OAUTH_COOKIE = 'efficio_drive_oauth';
export const DRIVE_OAUTH_COOKIE_PATH = '/api/public/drive';

const TABLE = 'drive_connections';
const CONTENT = { table: 'task_attachments', column: 'content' } as const;
/** Uploads tried per attachment before the daily job gives up (the owner can still retry by hand). */
export const MAX_DRIVE_ATTEMPTS = 5;
/** Attachments the daily job retries: the ones of the last 30 days. */
export const DRIVE_RETRY_DAYS = 30;
const STATE_TTL_MS = 10 * 60_000;

export interface DriveStatus {
  /** The server has Google credentials (GOOGLE_CLIENT_ID/SECRET). */
  available: boolean;
  connected: boolean;
  accountEmail: string | null;
  connectedAt: string | null;
  connectedByName: string | null;
  lastError: string | null;
  /** Attachments of the last 30 days not in the Drive yet. */
  pending: number;
}

// --- OAuth state -----------------------------------------------------------------------------------

async function hmac(secret: string, data: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toBase64Url(new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data))));
}

function sameString(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** SHA-256 (base64url) of the browser's secret: what the `state` carries. */
export async function bindingOf(browserSecret: string): Promise<string> {
  return toBase64Url(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(browserSecret))));
}

/**
 * `<workspace>.<user>.<expires>.<binding>.<mac>`: who asked, for which workspace, from which browser (the
 * hash of the secret in its cookie), valid for 10 minutes.
 */
export async function signState(secret: string, workspaceId: string, userId: string, binding: string, now = Date.now()): Promise<string> {
  const body = `${workspaceId}.${userId}.${now + STATE_TTL_MS}.${binding}`;
  return `${body}.${await hmac(secret, body)}`;
}

export async function verifyState(
  secret: string,
  state: string,
  now = Date.now(),
): Promise<{ workspaceId: string; userId: string; binding: string; issuedAt: number } | null> {
  const parts = state.split('.');
  if (parts.length !== 5) return null;
  const [workspaceId, userId, expires, binding, mac] = parts as [string, string, string, string, string];
  const expected = await hmac(secret, `${workspaceId}.${userId}.${expires}.${binding}`);
  if (!sameString(expected, mac) || !/^\d+$/.test(expires) || Number(expires) < now) return null;
  if (!/^[0-9a-f-]{36}$/.test(workspaceId) || !/^[0-9a-f-]{36}$/.test(userId) || !/^[A-Za-z0-9_-]{43}$/.test(binding)) return null;
  return { workspaceId, userId, binding, issuedAt: Number(expires) - STATE_TTL_MS };
}

export const driveRedirectUri = (appUrl: string) => `${appUrl.replace(/\/+$/, '').replace(/\/#$/, '')}/api/public/drive/google/callback`;

// --- connection ------------------------------------------------------------------------------------

export async function driveStatus(db: DbExecutor, workspaceId: string, setup: DriveSetup | null | undefined): Promise<DriveStatus> {
  return inTenant(db, workspaceId, async (tx, cipher) => {
    const [row] = await tx.select().from(driveConnections).where(eq(driveConnections.workspaceId, workspaceId));
    const [pending] = await tx
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(taskAttachments)
      .where(and(eq(taskAttachments.workspaceId, workspaceId), isNull(taskAttachments.driveFileId), gte(taskAttachments.createdAt, sql`now() - make_interval(days => ${DRIVE_RETRY_DAYS})`)));
    return {
      available: Boolean(setup),
      connected: Boolean(row),
      accountEmail: row ? await cipher.decrypt(TABLE, 'accountEmail', row.accountEmail) : null,
      connectedAt: row?.connectedAt.toISOString() ?? null,
      connectedByName: row?.connectedByName ?? null,
      lastError: row?.lastError ?? null,
      pending: row ? (pending?.n ?? 0) : 0,
    };
  });
}

/**
 * The URL of Google's consent screen for the owner and the secret that goes to the browser's cookie: the
 * state is signed with the workspace, the user and the hash of that secret.
 */
export async function connectUrl(
  setup: DriveSetup | null | undefined,
  appUrl: string,
  workspaceId: string,
  userId: string,
): Promise<{ url: string; browserSecret: string }> {
  if (!setup) throw new ValidationError('O Google Drive não está configurado no servidor.');
  const browserSecret = toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const state = await signState(setup.stateSecret, workspaceId, userId, await bindingOf(browserSecret));
  return { url: setup.provider.authUrl(state, driveRedirectUri(appUrl)), browserSecret };
}

/**
 * The callback of Google's consent: checks the state, that its user is still the owner of the workspace,
 * exchanges the code and stores the connection (replacing an older one). Returns the workspace.
 */
export async function completeConnection(
  db: DbExecutor,
  setup: DriveSetup,
  appUrl: string,
  input: { code: string; state: string; browserSecret: string | undefined },
): Promise<{ workspaceId: string; userId: string }> {
  const who = await verifyState(setup.stateSecret, input.state);
  if (!who) throw new ForbiddenError('Pedido de conexão inválido ou expirado. Tente de novo.');
  // Only the browser that asked (its cookie, cleared on the first callback): a leaked or replayed state,
  // or a consent link sent to someone else, is refused.
  if (!input.browserSecret || !sameString(await bindingOf(input.browserSecret), who.binding)) {
    throw new ForbiddenError('Pedido de conexão de outro navegador. Tente de novo.');
  }
  const [membership] = await db
    .select({ role: workspaceMembers.role, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, who.workspaceId), eq(workspaceMembers.userId, who.userId)));
  if (membership?.role !== 'owner') throw new ForbiddenError('Só o proprietário conecta o Google Drive do escritório.');
  // One use: a state issued before the current connection never replaces it (a replay after success).
  const [current] = await inTenant(db, who.workspaceId, (tx) =>
    tx.select({ at: driveConnections.connectedAt }).from(driveConnections).where(eq(driveConnections.workspaceId, who.workspaceId)),
  );
  if (current && current.at.getTime() >= who.issuedAt) throw new ForbiddenError('Este pedido de conexão já foi usado. Tente de novo.');
  const tokens = await setup.provider.exchangeCode(input.code, driveRedirectUri(appUrl));
  await inTenant(db, who.workspaceId, async (tx, cipher) => {
    const values = {
      provider: setup.provider.name,
      accountEmail: await cipher.encrypt(TABLE, 'accountEmail', tokens.email),
      refreshToken: (await cipher.encrypt(TABLE, 'refreshToken', tokens.refreshToken))!,
      connectedBy: who.userId,
      connectedByName: membership.name.slice(0, 120),
      connectedAt: new Date(),
      lastError: null,
      lastErrorAt: null,
    };
    await tx
      .insert(driveConnections)
      .values({ workspaceId: who.workspaceId, ...values })
      .onConflictDoUpdate({ target: driveConnections.workspaceId, set: values });
    // Another account means other folders: forget the ids of the old one.
    await tx.delete(driveFolders).where(eq(driveFolders.workspaceId, who.workspaceId));
  });
  return who;
}

export async function disconnect(db: DbExecutor, setup: DriveSetup | null | undefined, workspaceId: string): Promise<boolean> {
  const token = await inTenant(db, workspaceId, async (tx, cipher) => {
    const [row] = await tx.select().from(driveConnections).where(eq(driveConnections.workspaceId, workspaceId));
    if (!row) return null;
    await tx.delete(driveConnections).where(eq(driveConnections.workspaceId, workspaceId));
    await tx.delete(driveFolders).where(eq(driveFolders.workspaceId, workspaceId));
    return cipher.decrypt(TABLE, 'refreshToken', row.refreshToken);
  });
  if (token && setup) await setup.provider.revoke(token);
  return token !== null;
}

/**
 * Before workspaces are deleted (alone or with the owner's account): revokes their Google grants, so a
 * refresh token left in an old backup is worthless (audit 02/12/2026, B1). Failures never block the deletion.
 */
export async function revokeDriveForDeletion(db: DbExecutor, setup: DriveSetup | null | undefined, workspaceIds: string[]): Promise<void> {
  if (!setup) return;
  for (const workspaceId of workspaceIds) {
    try {
      const token = await inTenant(db, workspaceId, async (tx, cipher) => {
        const [row] = await tx.select({ refreshToken: driveConnections.refreshToken }).from(driveConnections).where(eq(driveConnections.workspaceId, workspaceId));
        return row ? cipher.decrypt(TABLE, 'refreshToken', row.refreshToken) : null;
      });
      if (token) await setup.provider.revoke(token);
    } catch {
      // Best effort: the row goes with the workspace; the grant can also be removed in the Google account.
    }
  }
}

// --- upload ----------------------------------------------------------------------------------------

/** A folder name the Drive shows as typed: no path separators or control characters, at most 120 characters. */
export function folderName(value: string): string {
  const clean = value.replace(/[\u0000-\u001f\u007f/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (clean || 'Sem nome').slice(0, 120);
}

/** `10 - OUTUBRO` (all caps: owner, 02/12/2026). */
export function monthFolder(key: MonthKey): string {
  const month = Number(key.slice(5, 7));
  return `${String(month).padStart(2, '0')} - ${MONTH_NAMES[month - 1]!.toLocaleUpperCase('pt-BR')}`;
}

/** The folder path of an attachment: office / client / department / year / month. */
export function attachmentPath(input: { office: string; client: string | null; department: string | null; month: MonthKey }): string[] {
  return [
    folderName(input.office.toUpperCase()),
    folderName(input.client ?? 'ESCRITÓRIO'),
    folderName(input.department ?? 'Geral'),
    input.month.slice(0, 4),
    monthFolder(input.month),
  ];
}

interface Job {
  refreshToken: string;
  path: string[];
  file: { name: string; mimeType: string; bytes: Uint8Array };
  cached: Map<string, string>;
}

/** Everything one upload needs, read in one tenant transaction (null: nothing to do). */
async function loadJob(db: DbExecutor, workspaceId: string, attachmentId: string): Promise<Job | null> {
  return inTenant(db, workspaceId, async (tx, cipher) => {
    const [conn] = await tx.select().from(driveConnections).where(eq(driveConnections.workspaceId, workspaceId));
    if (!conn) return null;
    const [row] = await tx
      .select({
        fileName: taskAttachments.fileName,
        contentType: taskAttachments.contentType,
        content: taskAttachments.content,
        driveFileId: taskAttachments.driveFileId,
        createdAt: taskAttachments.createdAt,
        referenceMonth: tasks.referenceMonth,
        competence: tasks.competence,
        dueDate: tasks.dueDate,
        clientName: contacts.name,
        department: taskDepartments.name,
      })
      .from(taskAttachments)
      .innerJoin(tasks, and(eq(tasks.workspaceId, taskAttachments.workspaceId), eq(tasks.id, taskAttachments.taskId)))
      .leftJoin(contacts, and(eq(contacts.workspaceId, tasks.workspaceId), eq(contacts.id, tasks.clientId)))
      .leftJoin(taskDepartments, and(eq(taskDepartments.workspaceId, tasks.workspaceId), eq(taskDepartments.id, tasks.departmentId)))
      .where(and(eq(taskAttachments.workspaceId, workspaceId), eq(taskAttachments.id, attachmentId)));
    if (!row || row.driveFileId) return null;
    const [office] = await tx.select({ tradeName: offices.tradeName, legalName: offices.legalName }).from(offices).where(eq(offices.workspaceId, workspaceId));
    const month = (row.referenceMonth ?? row.competence ?? (row.dueDate ? row.dueDate.slice(0, 7) : row.createdAt.toISOString().slice(0, 7))) as MonthKey;
    const path = attachmentPath({
      office: office?.tradeName?.trim() || office?.legalName?.trim() || 'Efficio Contabilidade',
      client: row.clientName, // razão social, as in every internal use
      department: row.department,
      month,
    });
    const cachedRows = await tx.select().from(driveFolders).where(eq(driveFolders.workspaceId, workspaceId));
    return {
      refreshToken: (await cipher.decrypt(TABLE, 'refreshToken', conn.refreshToken))!,
      path,
      file: {
        name: await decryptTaskText(cipher, ATTACHMENT_NAME, row.fileName),
        mimeType: row.contentType,
        bytes: await cipher.decryptBytes(CONTENT.table, CONTENT.column, attachmentId, row.content),
      },
      cached: new Map(cachedRows.map((r) => [r.path, r.folderId])),
    };
  });
}

const shortError = (error: unknown) => (error instanceof Error ? error.message : 'Falha ao enviar ao Google Drive').slice(0, 300);

/**
 * One copy at a time per workspace (owner, 15/12/2026: 5 files attached at once made 5 client folders).
 * Each copy reads the folder cache saved by the previous one, so a folder is searched/created once.
 * In-process: the API runs as one process.
 */
const queues = new Map<string, Promise<unknown>>();
function inQueue<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(workspaceId) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.catch(() => undefined);
  queues.set(workspaceId, settled);
  void settled.then(() => {
    if (queues.get(workspaceId) === settled) queues.delete(workspaceId);
  });
  return next;
}

/** Copies one attachment to the Drive. Returns the outcome; never throws (failures are recorded). */
export function syncAttachment(
  db: DbExecutor,
  setup: DriveSetup,
  workspaceId: string,
  attachmentId: string,
  log?: { warn: (obj: object, msg: string) => void },
): Promise<'uploaded' | 'skipped' | 'failed'> {
  return inQueue(workspaceId, () => copyAttachment(db, setup, workspaceId, attachmentId, log));
}

async function copyAttachment(
  db: DbExecutor,
  setup: DriveSetup,
  workspaceId: string,
  attachmentId: string,
  log?: { warn: (obj: object, msg: string) => void },
): Promise<'uploaded' | 'skipped' | 'failed'> {
  let job: Job | null;
  try {
    job = await loadJob(db, workspaceId, attachmentId);
  } catch (error) {
    log?.warn({ err: error, workspaceId }, 'drive: could not read the attachment');
    return 'failed';
  }
  if (!job) return 'skipped';
  try {
    const token = await setup.provider.accessToken(job.refreshToken);
    const keys = job.path.map((_, i) => job.path.slice(0, i + 1).join('/'));
    // A cached folder the owner deleted (or put in the trash) in the Drive is never used: the deepest
    // cached folder of the path is checked (the month for a known client, the office for a new one;
    // owner, 17/12/2026: "Google Drive respondeu 404"), and if it is gone the path is searched again
    // by name (a twin left behind is reused) or created.
    const deepest = [...keys].reverse().find((k) => job.cached.has(k));
    let stale = false;
    if (deepest && !(await setup.provider.folderUsable(token, job.cached.get(deepest)!))) {
      stale = true;
      for (const key of keys) job.cached.delete(key);
    }
    let parent: string | null = null;
    const created: { path: string; folderId: string }[] = [];
    for (let i = 0; i < job.path.length; i++) {
      const key = keys[i]!;
      let id = job.cached.get(key);
      if (!id) {
        id = await setup.provider.ensureFolder(token, job.path[i]!, parent);
        created.push({ path: key, folderId: id });
      }
      parent = id;
    }
    const fileId = await setup.provider.upload(token, { ...job.file, parentId: parent! });
    await inTenant(db, workspaceId, async (tx) => {
      if (stale) await tx.delete(driveFolders).where(and(eq(driveFolders.workspaceId, workspaceId), inArray(driveFolders.path, keys)));
      if (created.length) await tx.insert(driveFolders).values(created.map((c) => ({ workspaceId, ...c }))).onConflictDoNothing();
      await tx
        .update(taskAttachments)
        .set({ driveFileId: fileId, driveSyncedAt: new Date(), driveError: null })
        .where(and(eq(taskAttachments.workspaceId, workspaceId), eq(taskAttachments.id, attachmentId)));
      await tx.update(driveConnections).set({ lastError: null, lastErrorAt: null }).where(eq(driveConnections.workspaceId, workspaceId));
    });
    return 'uploaded';
  } catch (error) {
    const message = shortError(error);
    log?.warn({ err: error, workspaceId }, 'drive: upload failed');
    await inTenant(db, workspaceId, async (tx) => {
      await tx
        .update(taskAttachments)
        .set({ driveAttempts: sql`least(${taskAttachments.driveAttempts} + 1, 100)`, driveError: message })
        .where(and(eq(taskAttachments.workspaceId, workspaceId), eq(taskAttachments.id, attachmentId)));
      await tx
        .update(driveConnections)
        .set({ lastError: error instanceof DriveAuthError ? error.message : message, lastErrorAt: new Date() })
        .where(eq(driveConnections.workspaceId, workspaceId));
    }).catch(() => undefined);
    return 'failed';
  }
}

/** Retries the pending attachments of a workspace (last 30 days; `all` ignores the attempts limit). */
export async function syncPending(
  db: DbExecutor,
  setup: DriveSetup,
  workspaceId: string,
  options: { all?: boolean; limit?: number; log?: { warn: (obj: object, msg: string) => void } } = {},
): Promise<{ uploaded: number; failed: number }> {
  const ids = await inTenant(db, workspaceId, async (tx) => {
    const [conn] = await tx.select({ id: driveConnections.workspaceId }).from(driveConnections).where(eq(driveConnections.workspaceId, workspaceId));
    if (!conn) return [];
    const rows = await tx
      .select({ id: taskAttachments.id })
      .from(taskAttachments)
      .where(
        and(
          eq(taskAttachments.workspaceId, workspaceId),
          isNull(taskAttachments.driveFileId),
          gte(taskAttachments.createdAt, sql`now() - make_interval(days => ${DRIVE_RETRY_DAYS})`),
          options.all ? undefined : lt(taskAttachments.driveAttempts, MAX_DRIVE_ATTEMPTS),
        ),
      )
      .orderBy(asc(taskAttachments.createdAt))
      .limit(options.limit ?? 200);
    return rows.map((r) => r.id);
  });
  let uploaded = 0;
  let failed = 0;
  for (const id of ids) {
    const outcome = await syncAttachment(db, setup, workspaceId, id, options.log);
    if (outcome === 'uploaded') uploaded += 1;
    if (outcome === 'failed') {
      failed += 1;
      // The grant is gone: the rest would fail the same way.
      const status = await inTenant(db, workspaceId, (tx) => tx.select({ e: driveConnections.lastError }).from(driveConnections).where(eq(driveConnections.workspaceId, workspaceId)));
      if (status[0]?.e?.includes('Conecte de novo')) break;
    }
  }
  return { uploaded, failed };
}

export function assertDriveAvailable(setup: DriveSetup | null | undefined): asserts setup is DriveSetup {
  if (!setup) throw new NotFoundError('O Google Drive não está configurado no servidor.');
}
