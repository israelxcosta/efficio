// Workspaces (tenants), members and invites. These tables are not tenant-scoped: the functions take
// the system connection and check membership/role explicitly.

import { seedTaskCategories } from '../tasks/default-categories';
import { and, asc, count, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import {
  BILLING_ENABLED,
  effectivePermissions,
  grantedPermissions,
  normalizePermissionOverrides,
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  permissionChanges,
  rolePermissions,
  sanitizePermissionOverrides,
  TRIAL_DAYS,
  type AuditLogEntry,
  type MemberPermissions,
  type PermissionKey,
  type PermissionMap,
  type PermissionOverrides,
  type Invite,
  type InvitePreview,
  type MeResponse,
  type MeUser,
  type Member,
  type MemberRole,
  type Paginated,
  type WorkspaceKind,
  type WorkspaceSummary,
  isOwnerOnlyPermission,
} from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import {
  auditLogs,
  emailLog,
  subscriptions,
  userPhotos,
  users,
  workspaceInvites,
  workspaceMembers,
  workspaces,
  type UserRow,
} from '../../db/schema';
import { audit, type AuditContext } from '../../lib/audit';
import { randomToken, sha256Hex } from '../../lib/crypto/encoding';
import { forgetWorkspaceKey, newWorkspaceKey } from '../../lib/crypto/keyring';
import { ConflictError, ForbiddenError, NotFoundError, TooManyRequestsError, ValidationError } from '../../lib/errors';
import { withTenant } from '../../lib/tenant';
import { inTenant } from '../../lib/tenant-scope';
import { loadMembers } from '../tasks/access';
import { handOverMemberWork, hasWork, memberWork } from '../tasks/member-handover';
import { maxMembersFor, summarizeSubscription } from '../billing/entitlements';
import { seedDefaultCategories } from '../categories/service';
import type { Access } from './access';

const DAY_MS = 86_400_000;
export const INVITE_TTL_MS = 7 * DAY_MS;
/** Name of the company created with an account when the sign-up form leaves it blank. */
export const DEFAULT_COMPANY_NAME = 'Minha empresa';
/** Workspaces a user may own (the first company included): each is a new trial and a new KMS data key. */
export const MAX_OWNED_WORKSPACES = 10;
/** Invite e-mails per workspace per hour (re-inviting replaces the pending invite, so no other cap applies). */
export const MAX_INVITES_PER_HOUR = 20;
export const INVITED_ACTION = 'member.invited';

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

/**
 * Creates a workspace with its data key, the owner membership and a trial subscription.
 * Call inside a transaction.
 */
export async function createWorkspace(
  db: DbExecutor,
  input: { name: string; kind: WorkspaceKind; ownerId: string },
): Promise<string> {
  const id = globalThis.crypto.randomUUID();
  const now = new Date();
  await db.insert(workspaces).values({ id, name: input.name, kind: input.kind, ...(await newWorkspaceKey(id)) });
  await db.insert(workspaceMembers).values({ workspaceId: id, userId: input.ownerId, role: 'owner' });
  await db.insert(subscriptions).values({
    workspaceId: id,
    status: 'trialing',
    trialEndsAt: new Date(now.getTime() + TRIAL_DAYS * DAY_MS),
  });
  return id;
}

/** `billingEnabled`: the platform's switch (lib/platform.ts → `billingEnabled()`). */
export async function listWorkspaceSummaries(db: DbExecutor, userId: string, billingEnabled: boolean): Promise<WorkspaceSummary[]> {
  const rows = await db
    .select({ role: workspaceMembers.role, permissions: workspaceMembers.permissions, workspace: workspaces, subscription: subscriptions })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .leftJoin(subscriptions, eq(subscriptions.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(sql`${workspaces.kind} = 'personal' desc`, asc(workspaces.name));
  const now = new Date();
  return rows.map((r) => ({
    id: r.workspace.id,
    name: r.workspace.name,
    kind: r.workspace.kind,
    role: r.role,
    permissions: effectivePermissions(r.role, r.role === 'owner' ? {} : r.permissions),
    subscription: summarizeSubscription(r.subscription, billingEnabled, now),
  }));
}

export function toMeUser(row: UserRow, photoUpdatedAt: Date | null = null): MeUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: row.createdAt.toISOString(),
    mfaEnabled: row.mfaEnabled,
    photoUpdatedAt: photoUpdatedAt?.toISOString() ?? null,
  };
}

/** When the user's profile photo was last changed (null without one). */
export async function photoUpdatedAtOf(db: DbExecutor, userId: string): Promise<Date | null> {
  const [row] = await db.select({ updatedAt: userPhotos.updatedAt }).from(userPhotos).where(eq(userPhotos.userId, userId));
  return row?.updatedAt ?? null;
}

export async function getUserRow(db: DbExecutor, userId: string): Promise<UserRow> {
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  if (!row) throw new NotFoundError('Usuário não encontrado');
  return row;
}

export async function getMe(
  db: DbExecutor,
  userId: string,
  workspaceId: string,
  billingEnabled: boolean = BILLING_ENABLED,
  /** `REQUIRE_MFA` of the platform (lib/platform.ts → `requireMfa()`). */
  mfaRequired = false,
): Promise<MeResponse> {
  const [user, list, photo] = await Promise.all([
    getUserRow(db, userId),
    listWorkspaceSummaries(db, userId, billingEnabled),
    photoUpdatedAtOf(db, userId),
  ]);
  const workspace = list.find((w) => w.id === workspaceId);
  if (!workspace) throw new ForbiddenError('Você não participa deste espaço');
  return { user: toMeUser(user, photo), workspace, workspaces: list, mfaRequired };
}

/**
 * Workspace a session should open: the preferred one if the user is a member, else the last used,
 * else the oldest one the user owns (any kind), else any.
 */
export async function resolveWorkspaceFor(db: DbExecutor, userId: string, preferred?: string | null): Promise<string | null> {
  const memberships = await db
    .select({ workspaceId: workspaceMembers.workspaceId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaceMembers.createdAt));
  if (memberships.length === 0) return null;
  const ids = new Set(memberships.map((m) => m.workspaceId));
  if (preferred && ids.has(preferred)) return preferred;
  const [user] = await db.select({ last: users.lastWorkspaceId }).from(users).where(eq(users.id, userId));
  if (user?.last && ids.has(user.last)) return user.last;
  return (memberships.find((m) => m.role === 'owner') ?? memberships[0]!).workspaceId;
}

export async function switchWorkspace(db: DbExecutor, userId: string, workspaceId: string): Promise<void> {
  const [member] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.workspaceId, workspaceId)));
  if (!member) throw new NotFoundError('Espaço não encontrado');
  await db.update(users).set({ lastWorkspaceId: workspaceId }).where(eq(users.id, userId));
}

/** Workspaces the user owns (any kind). */
export async function countOwnedWorkspaces(db: DbExecutor, userId: string): Promise<number> {
  const [owned] = await db
    .select({ n: count() })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.role, 'owner')));
  return owned?.n ?? 0;
}

export async function createSharedWorkspace(
  db: DbExecutor,
  userId: string,
  input: { name: string; kind: 'family' | 'business' },
): Promise<string> {
  if ((await countOwnedWorkspaces(db, userId)) >= MAX_OWNED_WORKSPACES) {
    throw new ValidationError(
      `Você já é proprietário de ${MAX_OWNED_WORKSPACES} espaços. Exclua um espaço que não usa mais para criar outro.`,
    );
  }
  return db.transaction(async (tx) => {
    const workspaceId = await createWorkspace(tx, { name: input.name, kind: input.kind, ownerId: userId });
    // Financial rows go through the tenant role (RLS). Last step: the role lasts until commit.
    await withTenant(tx, workspaceId, async (t) => {
      await seedDefaultCategories(t, workspaceId, input.kind);
      if (input.kind === 'business') await seedTaskCategories(t, workspaceId);
    });
    return workspaceId;
  });
}

export async function renameWorkspace(db: DbExecutor, access: Access, name: string): Promise<void> {
  await db.update(workspaces).set({ name }).where(eq(workspaces.id, access.workspaceId));
}

/**
 * Deletes the workspace: rows cascade and the wrapped data key goes with the row. Backups taken before the
 * deletion still hold the wrapped key and open with the same master key until they age out of the backup
 * retention (audit 13/12/2026): the deletion is complete in the live database, not retroactive in backups.
 */
export async function deleteWorkspaceRow(db: DbExecutor, workspaceId: string): Promise<void> {
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  forgetWorkspaceKey(workspaceId);
}

export async function getSubscriptionRow(db: DbExecutor, workspaceId: string) {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.workspaceId, workspaceId));
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export async function listMembers(db: DbExecutor, access: Pick<Access, 'workspaceId' | 'userId'>): Promise<Member[]> {
  const rows = await db
    .select({ member: workspaceMembers, name: users.name, email: users.email, photoUpdatedAt: userPhotos.updatedAt })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .leftJoin(userPhotos, eq(userPhotos.userId, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, access.workspaceId))
    .orderBy(sql`${workspaceMembers.role} = 'owner' desc`, asc(users.name));
  return rows.map((r) => ({
    userId: r.member.userId,
    name: r.name,
    email: r.email,
    role: r.member.role,
    permissionOverrides: r.member.role === 'owner' ? {} : sanitizePermissionOverrides(r.member.permissions),
    photoUpdatedAt: r.photoUpdatedAt?.toISOString() ?? null,
    dailyDigest: r.member.dailyDigest,
    joinedAt: r.member.createdAt.toISOString(),
    isYou: r.member.userId === access.userId,
  }));
}

export async function memberCount(db: DbExecutor, workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, workspaceId));
  return row?.n ?? 0;
}

/** "Ninguém concede o que não tem": the keys a change grants must all be held by who makes it. */
export function assertGrantable(actor: PermissionMap, before: PermissionMap, after: PermissionMap): void {
  const missing = grantedPermissions(before, after).filter((k) => !actor[k]);
  if (missing.length > 0) {
    throw new ForbiddenError(
      `Você não pode conceder uma permissão que não tem: ${missing.map((k) => PERMISSION_LABELS[k]).join(', ')}.`,
      { keys: missing },
    );
  }
}

/**
 * What a change by `actor` stores: the member goes to `role` with the `requested` adjustments, but only
 * in the keys the actor holds. Nobody changes — grants or revokes — a key they do not have: those keep
 * their current effective value, whatever the request or the new role's defaults say ("voltar ao padrão
 * do papel" or a demotion never takes away a key the editor cannot give back). A request that would
 * turn on a key the actor does not hold is refused (403 with `details.keys`).
 */
export function resolvePermissionChange(
  actor: PermissionMap,
  current: { role: MemberRole; permissions: PermissionOverrides },
  role: Exclude<MemberRole, 'owner'>,
  requested: PermissionOverrides,
  opts: { normalize: boolean },
): { before: PermissionMap; after: PermissionMap; overrides: PermissionOverrides } {
  const before = effectivePermissions(current.role, current.permissions);
  const desired = effectivePermissions(role, requested);
  assertGrantable(actor, before, desired);
  const kept: PermissionOverrides = { ...requested };
  for (const k of PERMISSION_KEYS) if (!actor[k] && desired[k] !== before[k]) kept[k] = before[k];
  // A role change keeps the stored adjustments as they are; the permissions sheet stores only what differs.
  const overrides = opts.normalize ? normalizePermissionOverrides(role, kept) : kept;
  return { before, after: effectivePermissions(role, overrides), overrides };
}

interface MembershipRow {
  userId: string;
  role: MemberRole;
  permissions: PermissionOverrides;
  name: string;
}

/** 404 unless `userId` is a member of the workspace (the owner's actions on a member, e.g. the photo). */
export async function assertMemberOf(db: DbExecutor, workspaceId: string, userId: string): Promise<void> {
  await getMembershipOrThrow(db, workspaceId, userId);
}

async function getMembershipOrThrow(db: DbExecutor, workspaceId: string, userId: string): Promise<MembershipRow> {
  const [row] = await db
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, permissions: workspaceMembers.permissions, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  if (!row) throw new NotFoundError('Membro não encontrado');
  return { ...row, permissions: row.role === 'owner' ? {} : sanitizePermissionOverrides(row.permissions) };
}

export interface MemberRoleChange {
  member: Member;
  from: MemberRole;
  changes: ReturnType<typeof permissionChanges>;
}

/**
 * Changes a member's role (permission `members`; by default the owner, as before). The adjustments are
 * kept (only what was not adjusted follows the new role). Nobody grants what they do not have: every key
 * the new role turns on must be held by the requester; the keys the requester does not hold keep their
 * value (`resolvePermissionChange`).
 */
export async function changeMemberRole(
  db: DbExecutor,
  access: Access,
  userId: string,
  role: Exclude<MemberRole, 'owner'>,
): Promise<MemberRoleChange> {
  if (userId === access.userId) throw new ValidationError('Você não pode alterar o seu próprio papel');
  const current = await getMembershipOrThrow(db, access.workspaceId, userId);
  if (current.role === 'owner') throw new NotFoundError('Membro não encontrado');
  const { before, after, overrides } = resolvePermissionChange(access.permissions, current, role, current.permissions, { normalize: false });
  const [row] = await db
    .update(workspaceMembers)
    .set({ role, permissions: overrides })
    .where(
      and(
        eq(workspaceMembers.workspaceId, access.workspaceId),
        eq(workspaceMembers.userId, userId),
        sql`${workspaceMembers.role} <> 'owner'`,
      ),
    )
    .returning();
  if (!row) throw new NotFoundError('Membro não encontrado');
  const member = (await listMembers(db, access)).find((m) => m.userId === userId);
  return { member: member!, from: current.role, changes: permissionChanges(before, after) };
}

function toMemberPermissions(access: Access, row: MembershipRow): MemberPermissions {
  const editable = row.role !== 'owner' && row.userId !== access.userId;
  return {
    userId: row.userId,
    name: row.name,
    role: row.role,
    overrides: row.permissions,
    defaults: rolePermissions(row.role),
    effective: effectivePermissions(row.role, row.permissions),
    editable,
    grantable: editable ? PERMISSION_KEYS.filter((k) => access.permissions[k] && !isOwnerOnlyPermission(k)) : [],
  };
}

/** The adjustments of a member, with the role's defaults and what the requester may change. */
export async function getMemberPermissions(db: DbExecutor, access: Access, userId: string): Promise<MemberPermissions> {
  return toMemberPermissions(access, await getMembershipOrThrow(db, access.workspaceId, userId));
}

export interface MemberPermissionsChange {
  result: MemberPermissions;
  from: { role: MemberRole; effective: PermissionMap };
  changes: ReturnType<typeof permissionChanges>;
}

/**
 * Saves the adjustments of a member (and, optionally, the role). Rules (spec §13.10 and §18.11): the
 * owner has every key and is never adjusted; nobody changes their own permissions; nobody grants a key
 * they do not have, and a key the requester does not have keeps its value whatever is sent (its switch is
 * disabled on screen; `resolvePermissionChange`). Only the keys that differ from the role's default are
 * stored.
 */
/** Who receives the daily e-mail of pending tasks (the owner, for anyone, themselves included). */
export async function setMemberDailyDigest(db: DbExecutor, access: Pick<Access, 'workspaceId'>, userId: string, dailyDigest: boolean): Promise<{ from: boolean; to: boolean }> {
  const [current] = await db
    .select({ dailyDigest: workspaceMembers.dailyDigest })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, access.workspaceId), eq(workspaceMembers.userId, userId)));
  if (!current) throw new NotFoundError('Membro não encontrado');
  await db
    .update(workspaceMembers)
    .set({ dailyDigest })
    .where(and(eq(workspaceMembers.workspaceId, access.workspaceId), eq(workspaceMembers.userId, userId)));
  return { from: current.dailyDigest, to: dailyDigest };
}

export async function setMemberPermissions(
  db: DbExecutor,
  access: Access,
  userId: string,
  input: { role?: Exclude<MemberRole, 'owner'>; overrides: PermissionOverrides },
): Promise<MemberPermissionsChange> {
  if (userId === access.userId) throw new ValidationError('Você não pode alterar as suas próprias permissões');
  const current = await getMembershipOrThrow(db, access.workspaceId, userId);
  if (current.role === 'owner') {
    throw new ValidationError('O proprietário tem todas as permissões, sempre, e não pode ser ajustado');
  }
  const role = input.role ?? (current.role as Exclude<MemberRole, 'owner'>);
  const { before, after, overrides } = resolvePermissionChange(
    access.permissions,
    current,
    role,
    normalizePermissionOverrides(role, input.overrides),
    { normalize: true },
  );
  const [row] = await db
    .update(workspaceMembers)
    .set({ role, permissions: overrides })
    .where(
      and(
        eq(workspaceMembers.workspaceId, access.workspaceId),
        eq(workspaceMembers.userId, userId),
        sql`${workspaceMembers.role} <> 'owner'`,
      ),
    )
    .returning({ userId: workspaceMembers.userId });
  if (!row) throw new NotFoundError('Membro não encontrado');
  return {
    result: toMemberPermissions(access, { ...current, role, permissions: overrides }),
    from: { role: current.role, effective: before },
    changes: permissionChanges(before, after),
  };
}

/**
 * Removes a member (permission `members`; by default the owner), or a member leaves. The owner cannot
 * leave (delete the workspace) nor be removed. Every open task has a responsible and every recurring
 * task a default responsible (migration 0024): a member who still answers for any of them (or for a
 * waiting process step) needs `replacementId` — the member who takes it all over
 * (tasks/member-handover.ts) — else 409 with `details: MemberHandoverCounts`. The hand-over commits
 * before the membership is deleted (two phases: the tenant role cannot touch `workspace_members`); a
 * task assigned to them in between makes the deletion fail on the database (409, nothing removed).
 */
export async function removeMember(
  db: DbExecutor,
  access: Access,
  userId: string,
  replacementId?: string,
): Promise<'removed' | 'left'> {
  const leaving = userId === access.userId;
  if (leaving && access.role === 'owner') {
    throw new ValidationError('O proprietário não pode sair do espaço. Exclua o espaço se não for mais usá-lo.');
  }
  if (!leaving && !access.permissions.members) throw new ForbiddenError('Somente o proprietário do escritório pode remover membros');
  const members = await loadMembers(db, access.workspaceId);
  const target = members.get(userId);
  if (!target || target.role === 'owner') throw new NotFoundError('Membro não encontrado');
  // Nobody revokes a key they do not hold (`resolvePermissionChange`): removing a member takes all of
  // theirs away, so a manager may only remove someone whose every key they hold too (the owner holds all).
  if (!leaving) {
    const held = effectivePermissions(target.role, target.permissionOverrides ?? {});
    const missing = PERMISSION_KEYS.filter((k) => held[k] && !access.permissions[k]);
    if (missing.length > 0) {
      throw new ForbiddenError(
        `Você não pode remover quem tem uma permissão que você não tem: ${missing.map((k) => PERMISSION_LABELS[k]).join(', ')}.`,
        { keys: missing },
      );
    }
  }
  if (replacementId !== undefined) {
    if (replacementId === userId) throw new ValidationError('Escolha outra pessoa para assumir as tarefas.');
    if (!members.has(replacementId)) throw new ValidationError('Quem assume as tarefas precisa ser membro deste espaço.');
  }
  await inTenant(db, access.workspaceId, async (tx, cipher) => {
    const ctx = { db: tx, workspaceId: access.workspaceId, userId: access.userId, members, cipher };
    const work = await memberWork(ctx, userId);
    if (!hasWork(work)) return;
    if (!replacementId) {
      const parts = [
        work.openTasks ? `${work.openTasks} ${work.openTasks === 1 ? 'tarefa aberta' : 'tarefas abertas'}` : null,
        work.recurringTasks
          ? `${work.recurringTasks} ${work.recurringTasks === 1 ? 'tarefa recorrente' : 'tarefas recorrentes'}`
          : null,
        work.flowSteps ? `${work.flowSteps} ${work.flowSteps === 1 ? 'etapa de processo' : 'etapas de processo'}` : null,
      ].filter(Boolean);
      const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}` : parts[0];
      throw new ConflictError(
        `${leaving ? 'Você ainda é responsável' : `${target.name} ainda é responsável`} por ${list}. Escolha quem vai assumir antes de ${leaving ? 'sair' : 'remover'}.`,
        work,
      );
    }
    await handOverMemberWork(ctx, userId, replacementId);
  });
  const rows = await db
    .delete(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, access.workspaceId),
        eq(workspaceMembers.userId, userId),
        sql`${workspaceMembers.role} <> 'owner'`,
      ),
    )
    .returning({ userId: workspaceMembers.userId });
  if (rows.length === 0) throw new NotFoundError('Membro não encontrado');
  return leaving ? 'left' : 'removed';
}

/**
 * Account deletion: in each workspace the user does not own, their open tasks, recurring tasks and
 * waiting process steps go to that workspace's owner (no one else can be asked), so the membership can
 * go (migration 0024). Runs before the deletion, one tenant transaction per workspace.
 */
export async function handOverBeforeAccountDeletion(db: DbExecutor, userId: string): Promise<void> {
  const memberships = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, userId), sql`${workspaceMembers.role} <> 'owner'`));
  for (const { workspaceId } of memberships) {
    const members = await loadMembers(db, workspaceId);
    const owner = [...members.values()].find((m) => m.role === 'owner');
    if (!owner) continue;
    await inTenant(db, workspaceId, (tx, cipher) =>
      handOverMemberWork({ db: tx, workspaceId, userId, members, cipher }, userId, owner.id, { system: true }),
    );
  }
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

function toInvite(row: typeof workspaceInvites.$inferSelect, inviteUrl?: string): Invite {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    ...(inviteUrl ? { inviteUrl } : {}),
  };
}

function pendingInvitesWhere(workspaceId: string) {
  return and(
    eq(workspaceInvites.workspaceId, workspaceId),
    isNull(workspaceInvites.acceptedAt),
    gt(workspaceInvites.expiresAt, new Date()),
  );
}

/** Expired invites stay listed this long (to send again), then only a new invite brings the person. */
export const EXPIRED_INVITE_LISTED_MS = 30 * DAY_MS;

/**
 * Invites not accepted yet — pending, and expired in the last 30 days (owner, 14/12/2026: "Reenviar") —
 * with how their last e-mail went (email_log, `ref = invite:<id>`).
 */
export async function listInvites(db: DbExecutor, access: Access): Promise<Invite[]> {
  const rows = await db
    .select()
    .from(workspaceInvites)
    .where(
      and(
        eq(workspaceInvites.workspaceId, access.workspaceId),
        isNull(workspaceInvites.acceptedAt),
        gt(workspaceInvites.expiresAt, new Date(Date.now() - EXPIRED_INVITE_LISTED_MS)),
      ),
    )
    .orderBy(desc(workspaceInvites.createdAt));
  if (rows.length === 0) return [];
  const mails = await db
    .selectDistinctOn([emailLog.ref], { ref: emailLog.ref, status: emailLog.status, error: emailLog.lastError, at: emailLog.updatedAt })
    .from(emailLog)
    .where(
      and(
        eq(emailLog.workspaceId, access.workspaceId),
        eq(emailLog.kind, 'invite'),
        inArray(emailLog.ref, rows.map((r) => `invite:${r.id}`)),
      ),
    )
    .orderBy(emailLog.ref, desc(emailLog.createdAt));
  const byRef = new Map(mails.map((m) => [m.ref, m]));
  return rows.map((r) => {
    const mail = byRef.get(`invite:${r.id}`);
    return { ...toInvite(r), delivery: mail ? { status: mail.status, error: mail.error, at: mail.at.toISOString() } : null };
  });
}

/**
 * Every invite e-mail counts against the same hourly cap (spam through our sender). The count, the check
 * and the audit row that the next count sees run in one transaction under the office's lock, so parallel
 * requests cannot all read the same count (security audit 15/12/2026, L15-6). `record` writes what the
 * cap counts (the invite and its `member.invited` row).
 */
async function withInviteBudget<T>(db: DbExecutor, workspaceId: string, record: (tx: DbExecutor) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`invites:${workspaceId}`}, 0))`);
    const [sent] = await tx
      .select({ n: count() })
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.action, INVITED_ACTION), gt(auditLogs.createdAt, sql`now() - interval '1 hour'`)));
    if ((sent?.n ?? 0) >= MAX_INVITES_PER_HOUR) {
      throw new TooManyRequestsError('Muitos convites enviados na última hora. Tente novamente mais tarde.');
    }
    return record(tx);
  });
}

/**
 * "Reenviar" (owner, 14/12/2026), step 1: counts the e-mail against the hourly cap (audited as an
 * invite, `resent: true`) and draws the new link. The stored link is NOT changed yet: the caller sends
 * the e-mail and then calls {@link rotateInviteToken}, so an e-mail that fails leaves the old link
 * working (security audit 15/12/2026, L15-7).
 */
export async function resendInvite(
  db: DbExecutor,
  access: Access,
  id: string,
  ctx: AuditContext = {},
): Promise<{ invite: Invite; token: string; tokenHash: string }> {
  return withInviteBudget(db, access.workspaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(workspaceInvites)
      .where(and(eq(workspaceInvites.id, id), eq(workspaceInvites.workspaceId, access.workspaceId), isNull(workspaceInvites.acceptedAt)));
    if (!row) throw new NotFoundError('Convite não encontrado');
    await audit(tx, { ...ctx, action: INVITED_ACTION, workspaceId: access.workspaceId, userId: access.userId, entity: 'invite', entityId: row.id, metadata: { role: row.role, resent: true } });
    const token = randomToken();
    return { invite: toInvite(row), token, tokenHash: await sha256Hex(token) };
  });
}

/**
 * "Reenviar", step 2 (after the e-mail went out): the new link replaces the old one, with 7 more days;
 * same person, role and modules. 404 when the invite was accepted or revoked meanwhile.
 */
export async function rotateInviteToken(db: DbExecutor, access: Access, id: string, tokenHash: string): Promise<Invite> {
  const [row] = await db
    .update(workspaceInvites)
    .set({ tokenHash, expiresAt: new Date(Date.now() + INVITE_TTL_MS) })
    .where(and(eq(workspaceInvites.id, id), eq(workspaceInvites.workspaceId, access.workspaceId), isNull(workspaceInvites.acceptedAt)))
    .returning();
  if (!row) throw new NotFoundError('Convite não encontrado');
  return toInvite(row);
}

async function assertMemberSlot(db: DbExecutor, workspaceId: string, kind: WorkspaceKind, extra: number) {
  const subscription = await getSubscriptionRow(db, workspaceId);
  const max = maxMembersFor(kind, subscription);
  const members = await memberCount(db, workspaceId);
  if (members + extra > max) {
    throw new ValidationError(
      max === 1
        ? 'Seu plano é individual. Assine o plano Família para convidar pessoas.'
        : `Seu plano permite até ${max} membros. Faça upgrade para convidar mais pessoas.`,
    );
  }
}

/**
 * Returns the invite and the raw token (sent by e-mail; only its hash is stored). The invite and its
 * `member.invited` audit row are written together under the hourly cap (see {@link withInviteBudget}).
 */
export async function createInvite(
  db: DbExecutor,
  access: Access,
  input: { name?: string | null; email: string; role: Exclude<MemberRole, 'owner'>; overrides?: PermissionOverrides; dailyDigest?: boolean },
  ctx: AuditContext = {},
): Promise<{ invite: Invite; token: string }> {
  // Nobody grants what they do not have: the invited role's defaults must be held by the requester.
  assertGrantable(access.permissions, rolePermissions(null), rolePermissions(input.role));
  const [existing] = await db
    .select({ id: users.id })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, access.workspaceId), eq(users.email, input.email)));
  if (existing) throw new ConflictError('Esta pessoa já participa do espaço');

  const overrides = normalizePermissionOverrides(input.role, input.overrides ?? {});
  // Every invite sends an e-mail with a name the owner chose: cap them (spam through our sender).
  return withInviteBudget(db, access.workspaceId, async (tx) => {
    // A new invite to the same e-mail replaces the pending one.
    await tx
      .delete(workspaceInvites)
      .where(and(eq(workspaceInvites.workspaceId, access.workspaceId), eq(workspaceInvites.email, input.email), isNull(workspaceInvites.acceptedAt)));
    const [pending] = await tx.select({ n: count() }).from(workspaceInvites).where(pendingInvitesWhere(access.workspaceId));
    await assertMemberSlot(tx, access.workspaceId, access.workspaceKind, 1 + (pending?.n ?? 0));

    const token = randomToken();
    const [row] = await tx
      .insert(workspaceInvites)
      .values({
        workspaceId: access.workspaceId,
        name: input.name ?? null,
        email: input.email,
        role: input.role,
        permissionOverrides: overrides,
        dailyDigest: input.dailyDigest ?? true,
        tokenHash: await sha256Hex(token),
        invitedBy: access.userId,
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      })
      .returning();
    await audit(tx, { ...ctx, action: INVITED_ACTION, workspaceId: access.workspaceId, userId: access.userId, entity: 'invite', entityId: row!.id, metadata: { role: row!.role, overrides } });
    return { invite: toInvite(row!), token };
  });
}

export function inviteUrl(appUrl: string, token: string): string {
  return `${appUrl}/convite/${token}`;
}

export async function revokeInvite(db: DbExecutor, access: Access, id: string): Promise<void> {
  const rows = await db
    .delete(workspaceInvites)
    .where(and(eq(workspaceInvites.id, id), eq(workspaceInvites.workspaceId, access.workspaceId), isNull(workspaceInvites.acceptedAt)))
    .returning({ id: workspaceInvites.id });
  if (rows.length === 0) throw new NotFoundError('Convite não encontrado');
}

async function findInvite(db: DbExecutor, token: string, includeAccepted = false) {
  const [row] = await db
    .select({ invite: workspaceInvites, workspace: workspaces, invitedBy: users.name })
    .from(workspaceInvites)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInvites.workspaceId))
    .leftJoin(users, eq(users.id, workspaceInvites.invitedBy))
    .where(eq(workspaceInvites.tokenHash, await sha256Hex(token)));
  if (!row || (row.invite.acceptedAt && !includeAccepted)) throw new NotFoundError('Convite inválido ou já utilizado');
  return row;
}

export async function previewInvite(db: DbExecutor, token: string): Promise<InvitePreview> {
  // An accepted invite still opens (to whoever holds it): the page says "você já faz parte".
  const row = await findInvite(db, token, true);
  // A used invite only says "você já faz parte" (no e-mail, name or account), and not after it expired (audit N2).
  if (row.invite.acceptedAt) {
    if (row.invite.expiresAt <= new Date()) throw new NotFoundError('Convite inválido ou já utilizado');
    return {
      workspaceName: row.workspace.name,
      workspaceKind: row.workspace.kind,
      invitedBy: '',
      name: null,
      email: '',
      role: row.invite.role,
      expired: false,
      hasAccount: false,
      accepted: true,
    };
  }
  const [account] = await db.select({ id: users.id }).from(users).where(eq(users.email, row.invite.email)).limit(1);
  return {
    hasAccount: Boolean(account),
    accepted: row.invite.acceptedAt !== null,
    workspaceName: row.workspace.name,
    workspaceKind: row.workspace.kind,
    invitedBy: row.invitedBy ?? 'Um membro',
    name: row.invite.name,
    email: row.invite.email,
    role: row.invite.role,
    expired: row.invite.expiresAt <= new Date(),
  };
}

type InviteRow = Awaited<ReturnType<typeof findInvite>>;

/**
 * The pending invite of `token`, usable by whoever has `email`: not expired and sent to that e-mail.
 * `hint` ends the mismatch message (signing in to accept, or signing up).
 */
export async function usableInvite(
  db: DbExecutor,
  token: string,
  email: string,
  hint = 'Entre com esse e-mail para aceitar.',
): Promise<InviteRow> {
  const row = await findInvite(db, token);
  if (row.invite.expiresAt <= new Date()) throw new ValidationError('Este convite expirou. Peça um novo convite.');
  if (email.toLowerCase() !== row.invite.email.toLowerCase()) {
    throw new ForbiddenError(`Este convite foi enviado para ${row.invite.email}. ${hint}`);
  }
  return row;
}

/**
 * Adds `userId` to the invite's workspace with the invited role (unless already a member) and uses the
 * invite up — inside the caller's transaction. A concurrent use of the same invite fails (404).
 */
export async function joinByInvite(tx: DbExecutor, row: InviteRow, userId: string): Promise<string> {
  const workspaceId = row.workspace.id;
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  if (!member) {
    await assertMemberSlot(tx, workspaceId, row.workspace.kind, 1);
    // The module access chosen when the person was included comes with the membership.
    await tx.insert(workspaceMembers).values({
      workspaceId,
      userId,
      role: row.invite.role,
      permissions: normalizePermissionOverrides(row.invite.role, row.invite.permissionOverrides),
      dailyDigest: row.invite.dailyDigest,
    });
  }
  const used = await tx
    .update(workspaceInvites)
    .set({ acceptedAt: new Date() })
    .where(and(eq(workspaceInvites.id, row.invite.id), isNull(workspaceInvites.acceptedAt)))
    .returning({ id: workspaceInvites.id });
  if (used.length === 0) throw new NotFoundError('Convite inválido ou já utilizado');
  await tx.update(users).set({ lastWorkspaceId: workspaceId }).where(eq(users.id, userId));
  return workspaceId;
}

/** Adds the signed-in user (whose e-mail must match the invite) to the workspace. */
/** Role and module adjustments of a member, for the audit trail of joining (audit 02/12/2026, L3). */
export async function membershipSummary(db: DbExecutor, workspaceId: string, userId: string): Promise<{ role: MemberRole; overrides: PermissionOverrides } | null> {
  const [row] = await db
    .select({ role: workspaceMembers.role, permissions: workspaceMembers.permissions })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  return row ? { role: row.role, overrides: row.role === 'owner' ? {} : sanitizePermissionOverrides(row.permissions) } : null;
}

export async function acceptInvite(db: DbExecutor, userId: string, token: string): Promise<string> {
  const user = await getUserRow(db, userId);
  const row = await usableInvite(db, token, user.email);
  return db.transaction((tx) => joinByInvite(tx, row, userId));
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export async function listAudit(
  db: DbExecutor,
  workspaceId: string,
  page: number,
  pageSize: number,
): Promise<Paginated<AuditLogEntry>> {
  const where = eq(auditLogs.workspaceId, workspaceId);
  const [rows, [total]] = await Promise.all([
    db
      .select({ log: auditLogs, userName: users.name })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.userId))
      .where(where)
      .orderBy(desc(auditLogs.createdAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(auditLogs).where(where),
  ]);
  return {
    items: rows.map((r) => ({
      id: r.log.id,
      action: r.log.action,
      entity: r.log.entity,
      entityId: r.log.entityId,
      userName: r.userName,
      ip: r.log.ip,
      createdAt: r.log.createdAt.toISOString(),
    })),
    total: total?.n ?? 0,
    page,
    pageSize,
  };
}
