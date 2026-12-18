// Accounts: registration, password login, profile, password change/reset and account deletion.
// Browser-safe (the demo runs these same functions on PGlite).

import { withAttemptLock } from '../../lib/attempt-lock';
import { and, count, eq, gt, isNull, sql } from 'drizzle-orm';
import type {
  ChangePasswordInput,
  LoginInput,
  MeUser,
  RegisterInput,
  UpdateProfileInput,
  User,
} from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { seedTaskCategories } from '../tasks/default-categories';
import { accounts, auditLogs, passwordResets, users, workspaceMembers, workspaces, type UserRow } from '../../db/schema';
import { audit, type AuditContext } from '../../lib/audit';
import { randomToken, sha256Hex } from '../../lib/crypto/encoding';
import { ConflictError, UnauthorizedError, ValidationError } from '../../lib/errors';
import { hashPassword, verifyPassword } from '../../lib/password';
import { withTenant } from '../../lib/tenant';
import { seedDefaultCategories } from '../categories/service';
import {
  DEFAULT_COMPANY_NAME,
  createWorkspace,
  deleteWorkspaceRow,
  getUserRow,
  handOverBeforeAccountDeletion,
  joinByInvite,
  photoUpdatedAtOf,
  toMeUser,
  usableInvite,
} from '../workspaces/service';
import { revokeUserSessions } from './sessions';

export const PASSWORD_RESET_TTL_MS = 30 * 60_000;
/** Reset e-mails per account per hour (the per-IP limit alone lets many IPs flood one inbox). */
export const PASSWORD_RESET_MAX_PER_HOUR = 5;
export const PASSWORD_RESET_REQUESTED_ACTION = 'auth.password_reset_requested';

/**
 * Link of the reset screen. The token goes in the fragment: never sent to the server/CDN (no access
 * logs) nor leaked in Referer headers.
 */
export function passwordResetLink(appUrl: string, token: string): string {
  return `${appUrl}/redefinir-senha#token=${token}`;
}

export function toUser(row: UserRow): User {
  return { id: row.id, name: row.name, email: row.email, createdAt: row.createdAt.toISOString() };
}

// Used to keep login timing similar whether or not the e-mail exists.
let dummyHash: Promise<string> | null = null;
function timingGuardHash() {
  dummyHash ??= hashPassword('effinance-timing-guard-1');
  return dummyHash;
}

/**
 * Whether a stored scrypt hash is below the current cost (lib/password.ts: N=2^14, r=8, p=5) and is
 * re-hashed at the next successful login (security audit 15/12/2026, M9). Other formats (the demo's
 * PBKDF2 alias) are left alone. Kept here, not in lib/password (swapped for the demo by an alias).
 */
export function outdatedPasswordHash(stored: string): boolean {
  const [algo, n, r, p] = stored.split('$');
  if (algo !== 'scrypt') return false;
  return Number(n) < 16384 || Number(r) < 8 || Number(p) < 5;
}

/**
 * A wrong password against an outdated (cheaper) hash would answer faster than an unknown e-mail (checked
 * against a current-cost hash): the difference is spent on a throwaway hash of the missing cost, so the
 * time does not tell which accounts exist. Null when nothing is missing.
 */
function timingPadHash(stored: string): string | null {
  const [, n, r, p] = stored.split('$').map(Number);
  const missing = Math.round(5 - ((n ?? 0) * (r ?? 0) * (p ?? 0)) / (16384 * 8));
  return missing >= 1 ? `scrypt$16384$8$${Math.min(missing, 5)}$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAA==` : null;
}

export function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
}

/**
 * The data of a company created with an account: the business categories and a "Caixa" wallet.
 * Financial rows go through the tenant role (RLS), which lasts until commit: call it as the LAST step
 * of the transaction.
 */
export async function seedCompanyDefaults(tx: DbExecutor, workspaceId: string): Promise<void> {
  await withTenant(tx, workspaceId, async (t) => {
    await seedDefaultCategories(t, workspaceId, 'business');
    await seedTaskCategories(t, workspaceId);
    await t.insert(accounts).values({
      workspaceId,
      name: 'Caixa',
      type: 'wallet',
      color: '#12A150',
      icon: 'wallet',
      initialBalance: 0,
    });
  });
}

/**
 * Creates the user and their company: a business workspace (in trial) named `companyName` ("Minha
 * empresa" when blank), with the business categories and a "Caixa" wallet. With `inviteToken` the user
 * joins the inviting workspace instead (the e-mail must be the invited one; no company is created) and
 * the invite is used up — checked before anything is written, all in one transaction.
 */
export async function register(
  db: DbExecutor,
  input: RegisterInput,
): Promise<{ user: UserRow; workspaceId: string; viaInvite: boolean }> {
  // The invite first: with public sign-up off, a made-up token must not tell whether an e-mail has an
  // account (only whoever holds a valid invite for that e-mail reaches the check below).
  const invite = input.inviteToken
    ? await usableInvite(db, input.inviteToken, input.email, 'Crie a conta com esse e-mail.')
    : null;
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
  // Invited again after being removed from a team: the account is still there; signing in accepts.
  if (existing) {
    throw new ConflictError(invite ? 'Você já tem uma conta com este e-mail. Entre com a sua senha para aceitar o convite.' : 'Já existe uma conta com este e-mail');
  }

  const passwordHash = await hashPassword(input.password);
  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const [user] = await tx
        .insert(users)
        .values({ name: input.name, email: input.email, passwordHash, acceptedTermsAt: now, passwordChangedAt: now })
        .returning();
      if (invite) {
        const workspaceId = await joinByInvite(tx, invite, user!.id);
        return { user: { ...user!, lastWorkspaceId: workspaceId }, workspaceId, viaInvite: true };
      }
      const name = input.companyName?.trim() || DEFAULT_COMPANY_NAME;
      const workspaceId = await createWorkspace(tx, { name, kind: 'business', ownerId: user!.id });
      const [updated] = await tx.update(users).set({ lastWorkspaceId: workspaceId }).where(eq(users.id, user!.id)).returning();
      await seedCompanyDefaults(tx, workspaceId);
      return { user: updated!, workspaceId, viaInvite: false };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError('Já existe uma conta com este e-mail');
    throw error;
  }
}

/**
 * Failed password checks per account within {@link LOGIN_FAILURE_WINDOW_MINUTES}, whatever the source IP
 * (the per-IP limit alone lets a botnet guess one account's password at will; NIST SP 800-63B 5.2.2).
 * Counted since the last password change too: a reset or change frees the account at once.
 */
export const LOGIN_MAX_FAILURES = 20;
export const LOGIN_FAILURE_WINDOW_MINUTES = 15;
export const LOGIN_FAILED_ACTION = 'auth.login_failed';
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
export const LOGIN_FAILED_MESSAGE = 'E-mail ou senha incorretos';

/**
 * Checks e-mail and password and records a failure (`auth.login_failed`, with the account when there is
 * one). An account over its failure budget answers exactly like a wrong password — even to the right
 * one — so the lock tells nobody whether the e-mail has an account, and the guessing gains nothing.
 * Unknown and known e-mails run the same queries and one password hash (no timing difference).
 */
export async function checkPassword(db: DbExecutor, input: LoginInput, ctx: AuditContext = {}): Promise<UserRow> {
  // One attempt at a time per e-mail: parallel guesses cannot all read the same failure count.
  const user = await withAttemptLock(db, `login:${input.email}`, (tx) => checkPasswordOnce(tx, input, ctx));
  if (!user) throw new UnauthorizedError(LOGIN_FAILED_MESSAGE);
  return user;
}

/** The check itself, under the account's attempt lock; the failure is recorded (committed) and null returned. */
async function checkPasswordOnce(db: DbExecutor, input: LoginInput, ctx: AuditContext): Promise<UserRow | null> {
  const [row] = await db.select().from(users).where(eq(users.email, input.email));
  const [failures] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.userId, row?.id ?? NIL_UUID),
        eq(auditLogs.action, LOGIN_FAILED_ACTION),
        gt(auditLogs.createdAt, sql`now() - make_interval(mins => ${LOGIN_FAILURE_WINDOW_MINUTES})`),
        gt(auditLogs.createdAt, row?.passwordChangedAt ?? new Date(0)),
      ),
    );
  const locked = (failures?.n ?? 0) >= LOGIN_MAX_FAILURES;
  const ok = await verifyPassword(input.password, row && !locked ? row.passwordHash : await timingGuardHash());
  const pad = row && !locked && !ok && outdatedPasswordHash(row.passwordHash) ? timingPadHash(row.passwordHash) : null;
  if (pad) await verifyPassword(input.password, pad);
  if (!row || locked || !ok) {
    await audit(db, { ...ctx, action: LOGIN_FAILED_ACTION, userId: row?.id ?? null, metadata: locked ? { locked: true } : null });
    return null;
  }
  if (outdatedPasswordHash(row.passwordHash)) {
    // Same password, stronger hash. Only if the hash is still the one checked (a password change running
    // at the same time wins); not a password change (no revocation, no notice, `passwordChangedAt` kept).
    const passwordHash = await hashPassword(input.password);
    await db.update(users).set({ passwordHash }).where(and(eq(users.id, row.id), eq(users.passwordHash, row.passwordHash)));
    return { ...row, passwordHash };
  }
  return row;
}

export async function updateProfile(db: DbExecutor, userId: string, input: UpdateProfileInput): Promise<MeUser> {
  const [row] = await db.update(users).set({ name: input.name }).where(eq(users.id, userId)).returning();
  return toMeUser(row ?? (await getUserRow(db, userId)), await photoUpdatedAtOf(db, userId));
}

/** Changes the password and signs out every other session. */
export async function changePassword(
  db: DbExecutor,
  userId: string,
  currentSessionId: string | null,
  input: ChangePasswordInput,
): Promise<void> {
  const user = await getUserRow(db, userId);
  if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
    throw new ValidationError('Senha atual incorreta');
  }
  if (input.currentPassword === input.newPassword) throw new ValidationError('A nova senha deve ser diferente da atual');
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(input.newPassword), passwordChangedAt: new Date() })
    .where(eq(users.id, userId));
  // A reset link requested before the change (maybe by whoever knew the old password) stops working.
  await db.delete(passwordResets).where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)));
  await revokeUserSessions(db, userId, currentSessionId);
}

/**
 * Returns the raw token to e-mail, or null when the e-mail has no account or already received
 * {@link PASSWORD_RESET_MAX_PER_HOUR} links in the last hour (the caller answers 204 anyway).
 */
export async function requestPasswordReset(
  db: DbExecutor,
  email: string,
  ctx: AuditContext = {},
): Promise<{ token: string; user: UserRow } | null> {
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user) return null;
  const [recent] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.userId, user.id),
        eq(auditLogs.action, PASSWORD_RESET_REQUESTED_ACTION),
        gt(auditLogs.createdAt, sql`now() - interval '1 hour'`),
      ),
    );
  if ((recent?.n ?? 0) >= PASSWORD_RESET_MAX_PER_HOUR) return null;
  // Only the latest link works.
  await db.delete(passwordResets).where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt)));
  const token = randomToken();
  await db.insert(passwordResets).values({
    userId: user.id,
    tokenHash: await sha256Hex(token),
    expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS),
  });
  await audit(db, { ...ctx, action: PASSWORD_RESET_REQUESTED_ACTION, userId: user.id });
  return { token, user };
}

/** Sets a new password from a reset link (single use) and signs out every session. */
export async function resetPassword(db: DbExecutor, token: string, password: string): Promise<string> {
  const now = new Date();
  const [reset] = await db
    .update(passwordResets)
    .set({ usedAt: now })
    .where(and(eq(passwordResets.tokenHash, await sha256Hex(token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, now)))
    .returning();
  if (!reset) throw new ValidationError('Link inválido ou expirado. Peça um novo e-mail de recuperação.');
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(password), passwordChangedAt: now })
    .where(eq(users.id, reset.userId));
  await revokeUserSessions(db, reset.userId);
  return reset.userId;
}

/**
 * LGPD: deletes the account. Workspaces the user owns are deleted with all their data (and keys);
 * memberships in other workspaces disappear with the user row. Returns the deleted workspace ids.
 */
export async function deleteAccount(
  db: DbExecutor,
  userId: string,
  password: string,
  /** Runs after the password check, before anything is deleted (e.g. cancel paid subscriptions). */
  beforeDelete?: (ownedWorkspaceIds: string[]) => Promise<void>,
): Promise<string[]> {
  const user = await getUserRow(db, userId);
  if (!(await verifyPassword(password, user.passwordHash))) throw new ValidationError('Senha incorreta');
  const owned = await db
    .select({ id: workspaces.id })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.role, 'owner')));
  await beforeDelete?.(owned.map((w) => w.id));
  // Offices of others: their open work goes to each owner first (every open task has a responsible).
  await handOverBeforeAccountDeletion(db, userId);
  await db.transaction(async (tx) => {
    for (const w of owned) await deleteWorkspaceRow(tx, w.id);
    await tx.delete(users).where(eq(users.id, userId));
  });
  return owned.map((w) => w.id);
}
