// Tenant boundary of the task module. Unlike the financial modules, every member of the workspace
// works here, `viewer` ("Colaborador") included: tasks, subtasks, comments, audit cells, flows and
// personal notes. Registries (departments, categories, recurring tasks, regime groups, flow
// templates, member departments) need the `registry` permission, their deletion `deleteRegistry`, and
// deleting tasks/processes (or someone else's comment/attachment) `deleteTasks` — by default the
// administrators (owner/editor), exactly as in phases 1 and 2 (spec §13.10). Writes still need a
// subscription that allows writing (402), like everywhere else.
//
// Each request runs in two phases: the members of the workspace (names, roles) are read on the system
// connection — the tenant role cannot see `users`/`workspace_members` — and then the work happens in
// one tenant transaction (RLS) whose result is returned after COMMIT. Both phases work in the browser
// demo (single PGlite connection: never nested).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import {
  effectivePermissions,
  isOpenTaskStatus,
  sanitizePermissionOverrides,
  TASK_TIME_ZONE,
  type ISODate,
  type MemberRole,
  type PermissionKey,
  type PermissionMap,
  type PermissionOverrides,
  type TaskStatus,
} from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { userPhotos, users, workspaceMembers } from '../../db/schema';
import { todayIn } from '../../lib/clock';
import { getCipher } from '../../lib/crypto/keyring';
import type { FieldCipher } from '../../lib/crypto/field-cipher';
import { ForbiddenError, SubscriptionRequiredError } from '../../lib/errors';
import { ADMIN_FORBIDDEN_MESSAGE, PERMISSION_FORBIDDEN_MESSAGES, can } from '../../lib/permissions';
import { inTenant } from '../../lib/tenant-scope';
import { isMutation, type Access } from '../workspaces/access';

export interface MemberInfo {
  id: string;
  name: string;
  role: MemberRole;
  /** Adjustments over the role's defaults (`{}` for the owner). */
  permissionOverrides?: PermissionOverrides;
  /** When the profile photo was last changed. */
  photoUpdatedAt?: Date | null;
}

/** Everything a task service needs: the tenant transaction, who is asking and the members. */
export interface TaskContext {
  db: DbExecutor;
  workspaceId: string;
  userId: string;
  role: MemberRole;
  /** Role owner/editor: labels only ("Administrador"); authorization uses `permissions`. */
  isAdmin: boolean;
  /** Effective permissions of the requester (role defaults + adjustments). */
  permissions: PermissionMap;
  canWrite: boolean;
  members: ReadonlyMap<string, MemberInfo>;
  /** Today in the office time zone. */
  today: ISODate;
  /**
   * Field cipher of the workspace (task descriptions and comments: `encrypted-text.ts`), unwrapped
   * before the tenant transaction opened (the tenant role cannot read `workspaces`).
   */
  cipher: FieldCipher;
  log?: { warn: (obj: object, msg: string) => void };
}

/** Administrator roles (owner and editor): labels only. An allowlist on purpose. */
export function isTaskAdmin(access: Pick<Access, 'role'> | null | undefined): boolean {
  return access?.role === 'owner' || access?.role === 'partner' || access?.role === 'editor';
}

/** The 403 text of the module's administrator actions (unchanged since phase 1). */
export const TASK_ADMIN_MESSAGE = ADMIN_FORBIDDEN_MESSAGE;

/** Keys of the module's routes: registries, their deletion and the deletion of tasks/processes. */
export type TaskPermissionKey = Extract<PermissionKey, 'registry' | 'deleteRegistry' | 'deleteTasks'>;

/** Route-level `onRequest` hook (runs after authentication). */
export function requireTaskPermission(key: TaskPermissionKey) {
  return async function taskPermissionGuard(req: FastifyRequest): Promise<void> {
    if (!can(req.access, key)) throw new ForbiddenError(key === 'deleteTasks' ? PERMISSION_FORBIDDEN_MESSAGES.deleteTasks : TASK_ADMIN_MESSAGE);
  };
}

/** Authentication for every route; writes by any member, as long as the subscription allows writing. */
export function taskGuards(app: Pick<FastifyInstance, 'addHook' | 'authenticate'>): void {
  app.addHook('onRequest', app.authenticate);
  app.addHook('onRequest', async (req: FastifyRequest) => {
    if (isMutation(req.method) && !req.access.subscription.canWrite)
      throw new SubscriptionRequiredError();
  });
}

/** Members of the workspace with their names (system connection). */
export async function loadMembers(
  db: DbExecutor,
  workspaceId: string,
): Promise<Map<string, MemberInfo>> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      role: workspaceMembers.role,
      permissions: workspaceMembers.permissions,
      photoUpdatedAt: userPhotos.updatedAt,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .leftJoin(userPhotos, eq(userPhotos.userId, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId)));
  return new Map(
    rows.map(({ permissions, ...r }) => [
      r.id,
      { ...r, permissionOverrides: r.role === 'owner' ? {} : sanitizePermissionOverrides(permissions) },
    ]),
  );
}

/** Runs `fn` in the tenant transaction of the request, with the members loaded beforehand. */
export async function runTasks<T>(
  system: DbExecutor,
  req: Pick<FastifyRequest, 'workspaceId' | 'userId' | 'access'> & { log?: TaskContext['log'] },
  fn: (ctx: TaskContext) => Promise<T>,
): Promise<T> {
  const members = await loadMembers(system, req.workspaceId);
  return inTenant(system, req.workspaceId, (db, cipher) =>
    fn({
      db,
      workspaceId: req.workspaceId,
      userId: req.userId,
      role: req.access.role,
      isAdmin: isTaskAdmin(req.access),
      permissions: req.access.permissions ?? effectivePermissions(req.access.role),
      canWrite: req.access.subscription.canWrite,
      members,
      today: todayIn(TASK_TIME_ZONE),
      cipher,
      log: req.log,
    }),
  );
}

export function assertTaskPermission(ctx: Pick<TaskContext, 'permissions'>, key: PermissionKey): void {
  if (!ctx.permissions[key]) throw new ForbiddenError(TASK_ADMIN_MESSAGE);
}

// The owner ("usuário master", 02/12/2026): nobody else moves people between departments nor changes
// someone else's task, whatever the role or the adjustments.
export const OWNER_ONLY_MESSAGE = 'Só o proprietário do escritório pode fazer isso.';
export const OTHERS_TASK_MESSAGE = 'Só o proprietário do escritório altera tarefas de outras pessoas.';

export function assertOwner(ctx: Pick<TaskContext, 'role'>): void {
  if (ctx.role !== 'owner') throw new ForbiddenError(OWNER_ONLY_MESSAGE);
}

/** Route-level `onRequest` hook: the owner's alone (refused before the body is read). */
export async function requireOwner(req: FastifyRequest): Promise<void> {
  if (req.access?.role !== 'owner') throw new ForbiddenError(OWNER_ONLY_MESSAGE);
}

/** Yours when you are its responsible or created it; anyone else's task only the owner changes. */
export function canEditTask(
  ctx: Pick<TaskContext, 'role' | 'userId'>,
  row: { assigneeId: string | null; createdBy: string | null },
): boolean {
  return ctx.role === 'owner' || row.assigneeId === ctx.userId || row.createdBy === ctx.userId;
}

/**
 * Concluding is open to any member (owner, 18/12/2026: anyone may conclude a colleague's task; who did
 * it is recorded), and so is taking back a conclusion of one's own. Other status changes follow canEditTask.
 */
export function canChangeStatus(
  ctx: Pick<TaskContext, 'role' | 'userId'>,
  row: { assigneeId: string | null; createdBy: string | null; status: TaskStatus; completedBy: string | null },
  to: TaskStatus,
): boolean {
  if (canEditTask(ctx, row)) return true;
  if (to === 'done') return isOpenTaskStatus(row.status);
  return row.status === 'done' && row.completedBy === ctx.userId && isOpenTaskStatus(to);
}

export function assertCanEditTask(
  ctx: Pick<TaskContext, 'role' | 'userId'>,
  row: { assigneeId: string | null; createdBy: string | null },
): void {
  if (!canEditTask(ctx, row)) throw new ForbiddenError(OTHERS_TASK_MESSAGE);
}

/**
 * The task context of a request that already runs in its tenant transaction (`req.db`), so task rules
 * can follow a change made in the same transaction (a client's registration → `syncClientOccurrences`).
 */
export async function taskContextOfRequest(
  system: DbExecutor,
  req: { db: DbExecutor; workspaceId: string; userId: string; access: Access; log?: TaskContext['log'] },
): Promise<TaskContext> {
  return {
    db: req.db,
    workspaceId: req.workspaceId,
    userId: req.userId,
    role: req.access.role,
    isAdmin: isTaskAdmin(req.access),
    permissions: req.access.permissions ?? effectivePermissions(req.access.role),
    canWrite: req.access.subscription.canWrite,
    members: await loadMembers(system, req.workspaceId),
    today: todayIn(TASK_TIME_ZONE),
    cipher: await getCipher(req.workspaceId),
    log: req.log,
  };
}
