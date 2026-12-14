import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  idSchema,
  loginSchema,
  mfaCodeSchema,
  mfaVerifySchema,
  reauthenticateSchema,
  recoveryCodesSchema,
  registerSchema,
  resetPasswordSchema,
  SIGNUP_DISABLED_ERROR,
  SIGNUP_DISABLED_MESSAGE,
  switchWorkspaceSchema,
  updateProfileSchema,
  type AuthResponse,
  type MfaChallengeResponse,
} from '@effinance/shared';
import { sessions, type UserRow } from '../../db/schema';
import { env } from '../../env';
import { audit } from '../../lib/audit';
import {
  REFRESH_COOKIE,
  clearAuthCookies,
  isUuid,
  issueSessionCookies,
  signMfaToken,
  type AccessClaims,
  type MfaClaims,
} from '../../lib/auth';
import { sha256Hex } from '../../lib/crypto/encoding';
import { AppError, NotFoundError, UnauthorizedError } from '../../lib/errors';
import { billingEnabled, requireMfa, signupEnabled } from '../../lib/platform';
import { requestContext } from '../../lib/request-context';
import { prepareWorkspaceDeletion } from '../workspaces/deletion';
import { getMe, getUserRow, joinByInvite, membershipSummary, resolveWorkspaceFor, switchWorkspace, usableInvite } from '../workspaces/service';
import { disableMfa, enableMfa, regenerateRecoveryCodes, setupMfa, verifyMfaCode } from './mfa';
import { assertStepUp } from './step-up';
import {
  changePassword,
  checkPassword,
  deleteAccount,
  isUniqueViolation,
  LOGIN_FAILED_MESSAGE,
  passwordResetLink,
  register,
  requestPasswordReset,
  resetPassword,
  toUser,
  updateProfile,
} from './service';
import {
  createSession,
  listSessions,
  revokeFamily,
  revokeUserSession,
  rotateSession,
  setSessionWorkspace,
} from './sessions';

const MFA_CHALLENGE_EXPIRED = 'A verificação expirou. Entre novamente.';

/** Minimum duration of `POST /auth/password/forgot`, whether or not the e-mail has an account. */
export const FORGOT_PASSWORD_MIN_MS = 250;

/** E-mails that tell the account holder a credential changed (audit 30/11/2026, A4; ASVS 5.0 6.3.7). */
const SECURITY_NOTICES = {
  password_changed: { subject: 'Sua senha foi alterada — Efficio', what: 'a senha da sua conta foi alterada' },
  password_reset: { subject: 'Sua senha foi redefinida — Efficio', what: 'a senha da sua conta foi redefinida pelo link de recuperação' },
  mfa_disabled: {
    subject: 'Verificação em duas etapas desligada — Efficio',
    what: 'a verificação em duas etapas da sua conta foi desligada',
  },
} as const;

const NOTICE_TIME = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

const relaxed = env.NODE_ENV === 'test';
const limit = (max: number, timeWindow = '1 minute') => ({ rateLimit: { max: relaxed ? 1000 : max, timeWindow } });

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  /** `REQUIRE_MFA` and no factor yet: the new session is limited to the enrollment (lib/auth.ts). */
  const enrollment = (user: Pick<UserRow, 'mfaEnabled'>): Pick<AuthResponse, 'mfaEnrollmentRequired'> =>
    requireMfa(app.platform) && !user.mfaEnabled ? { mfaEnrollmentRequired: true } : {};
  /** Routes a session owing the enrollment may still reach. */
  const enrollmentRoute = { mfaEnrollment: true } as const;

  /** Not awaited: a slow or failing mailbox must not fail the change itself. Failures are logged. */
  function notifySecurityChange(req: FastifyRequest, user: Pick<UserRow, 'email' | 'name'>, kind: keyof typeof SECURITY_NOTICES) {
    const notice = SECURITY_NOTICES[kind];
    app.platform.mailer
      .send({
        to: user.email,
        subject: notice.subject,
        text:
          `Olá, ${user.name}.\n\nAvisamos que ${notice.what} em ${NOTICE_TIME.format(new Date())} (horário de Brasília).\n\n` +
          `Se foi você, não precisa fazer nada. Se não foi, redefina a senha agora em ${app.platform.appUrl}/esqueci-senha ` +
          `e avise o administrador do escritório.`,
        meta: { kind: 'security' },
      })
      .catch((err: unknown) => req.log.error({ err }, 'security notice e-mail failed'));
  }

  /** Opens a session on the user's preferred workspace and sets the cookies. */
  async function startSession(
    req: FastifyRequest,
    reply: FastifyReply,
    user: UserRow,
    method: string,
    /** The MFA challenge (jti) this login consumes: it becomes the session id (primary key = single use). */
    challengeId?: string,
  ): Promise<AuthResponse> {
    const workspaceId = await resolveWorkspaceFor(app.db, user.id);
    // Same answer as a wrong password: the login must not confirm the password of a removed member (A6).
    if (!workspaceId) throw new UnauthorizedError(LOGIN_FAILED_MESSAGE);
    let session;
    try {
      session = await createSession(app.db, { userId: user.id, workspaceId, id: challengeId, ...requestContext(req) });
    } catch (error) {
      if (challengeId && isUniqueViolation(error)) throw new UnauthorizedError(MFA_CHALLENGE_EXPIRED);
      throw error;
    }
    const token = await issueSessionCookies(reply, session, workspaceId);
    await audit(app.db, { ...requestContext(req), action: 'auth.login', userId: user.id, workspaceId, metadata: { method } });
    return { user: toUser(user), token, ...enrollment(user) };
  }

  app.post('/register', { schema: { body: registerSchema }, config: limit(5) }, async (req, reply) => {
    // Sign-up by invite only when public sign-up is off (production default): refused before anything
    // is read or written. The invite link still creates the account (into the inviting workspace).
    if (!req.body.inviteToken && !signupEnabled(app.platform)) {
      throw new AppError(403, SIGNUP_DISABLED_ERROR, SIGNUP_DISABLED_MESSAGE);
    }
    const { user, workspaceId, viaInvite } = await register(app.db, req.body);
    const session = await createSession(app.db, { userId: user.id, workspaceId, ...requestContext(req) });
    const token = await issueSessionCookies(reply, session, workspaceId);
    const context = { ...requestContext(req), userId: user.id, workspaceId };
    await audit(app.db, { ...context, action: 'auth.register', metadata: { invite: viaInvite } });
    if (viaInvite) await audit(app.db, { ...context, action: 'member.joined', entity: 'user', entityId: user.id, metadata: workspaceId ? await membershipSummary(app.db, workspaceId, user.id) : null });
    return reply.code(201).send({ user: toUser(user), token, ...enrollment(user) } satisfies AuthResponse);
  });

  app.post('/login', { schema: { body: loginSchema }, config: limit(10) }, async (req, reply) => {
    // Records the failure itself (with the account, for the per-account budget).
    const user = await checkPassword(app.db, req.body, requestContext(req));
    // No workspace left (removed member): refused like a wrong password, before the MFA challenge (A6),
    // unless the sign-in comes from a valid invite for this e-mail (invited again): it is accepted here.
    if (!(await resolveWorkspaceFor(app.db, user.id))) {
      const invite = req.body.inviteToken ? await usableInvite(app.db, req.body.inviteToken, user.email).catch(() => null) : null;
      if (!invite) throw new UnauthorizedError(LOGIN_FAILED_MESSAGE);
      // With two-step verification the invite waits for the code (/mfa/verify gets it again; audit N1).
      if (user.mfaEnabled) return { mfaRequired: true, mfaToken: await signMfaToken(reply, user.id) } satisfies MfaChallengeResponse;
      const workspaceId = await app.db.transaction((tx) => joinByInvite(tx, invite, user.id));
      await audit(app.db, { ...requestContext(req), action: 'member.joined', workspaceId, userId: user.id, entity: 'user', entityId: user.id, metadata: await membershipSummary(app.db, workspaceId, user.id) });
    }
    if (user.mfaEnabled) {
      return { mfaRequired: true, mfaToken: await signMfaToken(reply, user.id) } satisfies MfaChallengeResponse;
    }
    return startSession(req, reply, user, 'password');
  });

  app.post('/mfa/verify', { schema: { body: mfaVerifySchema }, config: limit(5) }, async (req, reply) => {
    let claims: MfaClaims;
    try {
      claims = app.jwt.verify<MfaClaims>(req.body.mfaToken);
    } catch {
      throw new UnauthorizedError(MFA_CHALLENGE_EXPIRED);
    }
    if (claims.typ !== 'mfa' || !isUuid(claims.sub) || !isUuid(claims.jti)) throw new UnauthorizedError(MFA_CHALLENGE_EXPIRED);
    // Single use: once a code succeeded with this challenge, the token is spent (a stolen or replayed
    // token cannot open a second session with another code). Checked first, enforced by the insert.
    const [spent] = await app.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, claims.jti)).limit(1);
    if (spent) throw new UnauthorizedError(MFA_CHALLENGE_EXPIRED);
    const user = await getUserRow(app.db, claims.sub);
    // Per-account attempt budget and failure audit live in verifyMfaCode (429 when exhausted).
    const method = await verifyMfaCode(app.db, user, req.body.code, requestContext(req));
    if (!method) throw new UnauthorizedError('Código inválido');
    // Removed from every team, back through an invite: accepted only now, after the second step.
    if (req.body.inviteToken && !(await resolveWorkspaceFor(app.db, user.id))) {
      const invite = await usableInvite(app.db, req.body.inviteToken, user.email).catch(() => null);
      if (invite) {
        const workspaceId = await app.db.transaction((tx) => joinByInvite(tx, invite, user.id));
        await audit(app.db, { ...requestContext(req), action: 'member.joined', workspaceId, userId: user.id, entity: 'user', entityId: user.id, metadata: await membershipSummary(app.db, workspaceId, user.id) });
      }
    }
    return startSession(req, reply, user, method === 'recovery' ? 'mfa_recovery' : 'mfa', claims.jti);
  });

  app.post('/refresh', { config: limit(30) }, async (req, reply) => {
    const token = req.cookies[REFRESH_COOKIE];
    if (!token) throw new UnauthorizedError();
    const result = await rotateSession(app.db, token, requestContext(req));
    if (result.status === 'grace') return reply.code(204).send();
    if (result.status !== 'rotated') {
      clearAuthCookies(reply);
      if (result.status === 'reuse') {
        await audit(app.db, {
          ...requestContext(req),
          action: 'auth.refresh_token_reuse',
          userId: result.userId,
          entity: 'session',
          entityId: result.familyId,
        });
      }
      throw new UnauthorizedError();
    }
    const { session } = result;
    // The membership may have been removed since: fall back to another workspace of the user.
    const workspaceId = await resolveWorkspaceFor(app.db, session.userId, session.workspaceId);
    if (!workspaceId) {
      await revokeFamily(app.db, session.familyId);
      clearAuthCookies(reply);
      throw new UnauthorizedError();
    }
    if (workspaceId !== session.workspaceId) await setSessionWorkspace(app.db, session.familyId, workspaceId);
    await issueSessionCookies(reply, session, workspaceId);
    return reply.code(204).send();
  });

  app.post('/logout', async (req, reply) => {
    const token = req.cookies[REFRESH_COOKIE];
    if (token) {
      const [row] = await app.db.select().from(sessions).where(eq(sessions.tokenHash, await sha256Hex(token)));
      if (row) {
        await revokeFamily(app.db, row.familyId);
        await audit(app.db, { ...requestContext(req), action: 'auth.logout', userId: row.userId, entity: 'session', entityId: row.familyId });
      }
    } else {
      try {
        const claims = await req.jwtVerify<AccessClaims | MfaClaims>();
        if (claims.typ === 'access') await revokeFamily(app.db, claims.sid);
      } catch {
        // already signed out
      }
    }
    clearAuthCookies(reply);
    return reply.code(204).send();
  });

  app.post('/password/forgot', { schema: { body: forgotPasswordSchema }, config: limit(5, '15 minutes') }, async (req, reply) => {
    const started = performance.now();
    let result: Awaited<ReturnType<typeof requestPasswordReset>>;
    try {
      result = await requestPasswordReset(app.db, req.body.email, requestContext(req));
    } finally {
      // An existing account costs several more queries (budget, token, audit) than an unknown e-mail:
      // every answer takes at least the same time, so the duration does not tell them apart (CWE-208).
      const wait = FORGOT_PASSWORD_MIN_MS - (performance.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (result) {
      const link = passwordResetLink(app.platform.appUrl, result.token);
      // Not awaited: the answer must take the same time whether or not the e-mail has an account
      // (waiting for SES/the webhook would reveal it). Delivery failures are logged.
      app.platform.mailer
        .send({
          to: result.user.email,
          subject: 'Redefinição de senha — Efficio',
          text: `Olá, ${result.user.name}.\n\nPara criar uma nova senha, acesse o link abaixo (válido por 30 minutos):\n${link}\n\nSe você não pediu a redefinição, ignore este e-mail.`,
          meta: { kind: 'security' },
        })
        .catch((err: unknown) => req.log.error({ err }, 'password reset e-mail failed'));
    }
    return reply.code(204).send();
  });

  app.post('/password/reset', { schema: { body: resetPasswordSchema }, config: limit(10, '15 minutes') }, async (req, reply) => {
    const userId = await resetPassword(app.db, req.body.token, req.body.password);
    await audit(app.db, { ...requestContext(req), action: 'auth.password_reset', userId });
    notifySecurityChange(req, await getUserRow(app.db, userId), 'password_reset');
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ authenticated

  const authenticated: FastifyPluginAsyncZod = async (authed) => {
    authed.addHook('onRequest', app.authenticate);

    authed.get('/me', { config: enrollmentRoute }, async (req) =>
      getMe(app.db, req.userId, req.workspaceId, billingEnabled(app.platform), requireMfa(app.platform)),
    );

    authed.put('/me', { schema: { body: updateProfileSchema } }, async (req) => updateProfile(app.db, req.userId, req.body));

    // Step-up (threat model T2): the password checks here and in the service; with 2FA on, also the code
    // (unless the session re-authenticated within the window).
    authed.delete('/me', { schema: { body: deleteAccountSchema }, config: limit(5) }, async (req, reply) => {
      await assertStepUp(app.db, await getUserRow(app.db, req.userId), req.sessionId, req.body, requestContext(req));
      const deleted = await deleteAccount(app.db, req.userId, req.body.password, (ids) =>
        prepareWorkspaceDeletion(app.db, app.platform, ids, req.log),
      );
      await audit(app.db, {
        ...requestContext(req),
        action: 'account.deleted',
        entity: 'user',
        entityId: req.userId,
        metadata: { deletedWorkspaces: deleted.length },
      });
      clearAuthCookies(reply);
      return reply.code(204).send();
    });

    authed.post('/password', { schema: { body: changePasswordSchema }, config: limit(5) }, async (req, reply) => {
      const user = await getUserRow(app.db, req.userId);
      await assertStepUp(
        app.db,
        user,
        req.sessionId,
        { password: req.body.currentPassword, code: req.body.code },
        requestContext(req),
        { wrongPasswordMessage: 'Senha atual incorreta' },
      );
      await changePassword(app.db, req.userId, req.sessionId, req.body);
      await audit(app.db, { ...requestContext(req), action: 'auth.password_changed', userId: req.userId });
      notifySecurityChange(req, user, 'password_changed');
      return reply.code(204).send();
    });

    authed.get('/sessions', async (req) => listSessions(app.db, req.userId, req.sessionId));

    authed.delete('/sessions/:id', { schema: { params: z.object({ id: idSchema }) } }, async (req, reply) => {
      // 404, never 401 (the client would refresh/sign out), and the same for another user's session.
      if (!(await revokeUserSession(app.db, req.userId, req.params.id))) throw new NotFoundError('Sessão não encontrada');
      await audit(app.db, {
        ...requestContext(req),
        action: 'auth.session_revoked',
        userId: req.userId,
        entity: 'session',
        entityId: req.params.id,
      });
      if (req.params.id === req.sessionId) clearAuthCookies(reply);
      return reply.code(204).send();
    });

    authed.post('/mfa/setup', { config: { ...enrollmentRoute, ...limit(10) } }, async (req) => setupMfa(app.db, req.userId));

    authed.post('/mfa/enable', { schema: { body: mfaCodeSchema }, config: { ...enrollmentRoute, ...limit(10) } }, async (req) => {
      const result = await enableMfa(app.db, req.userId, req.body.code, {
        password: req.body.password,
        sessionId: req.sessionId,
      }, requestContext(req));
      await audit(app.db, { ...requestContext(req), action: 'auth.mfa_enabled', userId: req.userId });
      return result;
    });

    authed.post('/mfa/disable', { schema: { body: mfaCodeSchema }, config: limit(10) }, async (req, reply) => {
      // The code is checked by disableMfa; the step-up asks the password (unless recent).
      const user = await getUserRow(app.db, req.userId);
      await assertStepUp(app.db, user, req.sessionId, { password: req.body.password }, requestContext(req), { skipMfa: true });
      await disableMfa(app.db, req.userId, req.body.code, requestContext(req));
      await audit(app.db, { ...requestContext(req), action: 'auth.mfa_disabled', userId: req.userId });
      notifySecurityChange(req, user, 'mfa_disabled');
      return reply.code(204).send();
    });

    // Step-up on its own (the client then repeats the sensitive action): password, plus the code with 2FA.
    authed.post('/reauthenticate', { schema: { body: reauthenticateSchema }, config: limit(10) }, async (req, reply) => {
      await assertStepUp(app.db, await getUserRow(app.db, req.userId), req.sessionId, req.body, requestContext(req));
      return reply.code(204).send();
    });

    authed.post('/mfa/recovery-codes', { schema: { body: recoveryCodesSchema }, config: limit(5) }, async (req) => {
      await assertStepUp(app.db, await getUserRow(app.db, req.userId), req.sessionId, req.body, requestContext(req));
      const result = await regenerateRecoveryCodes(app.db, req.userId);
      await audit(app.db, { ...requestContext(req), action: 'auth.recovery_codes_regenerated', userId: req.userId });
      return result;
    });

    authed.post('/switch-workspace', { schema: { body: switchWorkspaceSchema } }, async (req, reply) => {
      await switchWorkspace(app.db, req.userId, req.body.workspaceId);
      await app.switchSession(req, reply, req.body.workspaceId);
      return getMe(app.db, req.userId, req.body.workspaceId, billingEnabled(app.platform), requireMfa(app.platform));
    });
  };
  await app.register(authenticated);
};
