// Workspaces, members, invites, export and audit. Shared by the API and the browser demo, so it
// relies only on app decorations (db, platform, authenticate, switchSession), never on env.

import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  emailLogParamsSchema,
  emailLogQuerySchema,
  auditExportQuerySchema,
  auditQuerySchema,
  deleteWorkspaceSchema,
  idSchema,
  inviteInputSchema,
  memberDailyDigestSchema,
  profilePhotoInputSchema,
  memberPermissionsInputSchema,
  memberRemovalQuerySchema,
  memberRoleSchema,
  workspaceInputSchema,
  workspaceUpdateSchema,
  type Invite,
} from '@effinance/shared';
import { audit } from '../../lib/audit';
import { ForbiddenError, ValidationError } from '../../lib/errors';
import { outboxOf } from '../../lib/mail-outbox';
import { oneLine } from '../../lib/mailer';
import { auditLogRetentionMonths, billingEnabled, rateLimited, requireMfa, signupEnabled } from '../../lib/platform';
import { revokeWorkspaceSessions } from '../auth/sessions';
import { auditRetentionStatus, exportAuditCsv } from './audit-retention';
import { listEmailLog } from './email-log';
import { inviteEmailHtml, inviteEmailText, type InviteEmailInput } from './invite-email';
import { assertPermission } from '../../lib/permissions';
import { requestContext } from '../../lib/request-context';
import { assertOwner, assertSubscriptionAllowsWrite } from './access';
import { prepareWorkspaceDeletion } from './deletion';
import { exportWorkspace } from './export';
import { assertStepUp } from '../auth/step-up';
import { PROFILE_PHOTO_BODY_LIMIT } from '../profile/routes';
import { deleteProfilePhoto, setProfilePhoto } from '../profile/service';
import {
  acceptInvite,
  changeMemberRole,
  countOwnedWorkspaces,
  createInvite,
  createSharedWorkspace,
  deleteWorkspaceRow,
  getMe,
  getMemberPermissions,
  getUserRow,
  INVITE_TTL_MS,
  inviteUrl,
  resendInvite,
  rotateInviteToken,
  listAudit,
  listInvites,
  listMembers,
  listWorkspaceSummaries,
  previewInvite,
  removeMember,
  renameWorkspace,
  resolveWorkspaceFor,
  revokeInvite,
  assertMemberOf,
  membershipSummary,
  setMemberDailyDigest,
  setMemberPermissions,
} from './service';

const userParams = z.object({ userId: idSchema });
const tokenParams = z.object({ token: z.string().min(20).max(200) });

/** The role as written in the invite e-mail. */
const INVITE_ROLE_LABELS: Record<'partner' | 'editor' | 'viewer', string> = {
  partner: 'Sócio(a)',
  editor: 'Administrador(a)',
  viewer: 'Colaborador(a)',
};

export const workspaceRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  /**
   * Granting access (invite, resend an invite's link, role or permissions of a member) is a sensitive
   * action: a stolen session must not be enough to hand the office's finance (bank data, remessas) to
   * someone else. Password (and 2FA code) or a re-authentication of the session in the last minutes —
   * the screen asks on the 422 `reauth_required` (security audit 15/12/2026, H2/L15-2).
   */
  const assertGrantStepUp = async (req: FastifyRequest) =>
    assertStepUp(app.db, await getUserRow(app.db, req.userId), req.sessionId, {}, requestContext(req));

  const summaryOf = async (userId: string, workspaceId: string) =>
    (await listWorkspaceSummaries(app.db, userId, billingEnabled(app.platform))).find((w) => w.id === workspaceId)!;

  app.get('/', async (req) => listWorkspaceSummaries(app.db, req.userId, billingEnabled(app.platform)));

  app.post('/', { schema: { body: workspaceInputSchema }, config: rateLimited(app.platform, 10, '1 hour') }, async (req, reply) => {
    // Sign-up closed (production): a member (or an ex-member) cannot open a workspace of their own and
    // send invites from the office's mailbox; only an owner creates another one (pentest 30/11, M-1).
    if (!signupEnabled(app.platform) && (await countOwnedWorkspaces(app.db, req.userId)) === 0) {
      throw new ForbiddenError('Somente o proprietário de um espaço pode criar outro.');
    }
    const id = await createSharedWorkspace(app.db, req.userId, req.body);
    await audit(app.db, { ...requestContext(req), action: 'workspace.created', workspaceId: id, userId: req.userId, entity: 'workspace', entityId: id, metadata: { kind: req.body.kind } });
    return reply.code(201).send(await summaryOf(req.userId, id));
  });

  app.put('/current', { schema: { body: workspaceUpdateSchema } }, async (req) => {
    assertOwner(req.access);
    await renameWorkspace(app.db, req.access, req.body.name);
    await audit(app.db, { ...requestContext(req), action: 'workspace.renamed', workspaceId: req.workspaceId, userId: req.userId, entity: 'workspace', entityId: req.workspaceId });
    return summaryOf(req.userId, req.workspaceId);
  });

  app.delete('/current', { schema: { body: deleteWorkspaceSchema } }, async (req, reply) => {
    assertOwner(req.access);
    // Legacy personal workspaces go only with the account.
    if (req.access.workspaceKind === 'personal') {
      throw new ValidationError('O espaço pessoal só pode ser excluído junto com a sua conta');
    }
    // Every account keeps a company of its own (sessions always have somewhere to open).
    if ((await countOwnedWorkspaces(app.db, req.userId)) <= 1) {
      throw new ValidationError('Mantenha ao menos uma empresa; para sair de vez, exclua sua conta em Privacidade');
    }
    if (req.body.confirmName.trim() !== req.access.workspaceName.trim()) {
      throw new ValidationError('Digite o nome do espaço exatamente como aparece para confirmar');
    }
    // Step-up (threat model T2): password (and 2FA code) or a recent re-authentication of the session.
    await assertStepUp(app.db, await getUserRow(app.db, req.userId), req.sessionId, req.body, requestContext(req));
    await prepareWorkspaceDeletion(app.db, app.platform, [req.workspaceId], req.log);
    await deleteWorkspaceRow(app.db, req.workspaceId);
    await audit(app.db, { ...requestContext(req), action: 'workspace.deleted', userId: req.userId, entity: 'workspace', entityId: req.workspaceId });
    const next = await resolveWorkspaceFor(app.db, req.userId);
    if (next) await app.switchSession(req, reply, next);
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ members

  // ------------------------------------------------------------------ outgoing e-mails (owner, 03/12/2026)

  app.get('/current/email-log', { schema: { querystring: emailLogQuerySchema } }, async (req) => {
    assertPermission(req.access, 'members');
    return listEmailLog(app.db, req.workspaceId, req.query, { dailyLimit: app.platform.mailDailyLimit });
  });

  app.post('/current/email-log/:id/resend', { schema: { params: emailLogParamsSchema }, config: rateLimited(app.platform, 10, '1 minute') }, async (req, reply) => {
    assertPermission(req.access, 'members');
    assertSubscriptionAllowsWrite(req.access);
    const outbox = outboxOf(app.platform.mailer);
    if (!outbox || !(await outbox.resend(req.workspaceId, req.params.id))) {
      throw new ValidationError('Este e-mail não pode ser reenviado: envie de novo pela tela de origem.');
    }
    await audit(app.db, { ...requestContext(req), action: 'email.resent', workspaceId: req.workspaceId, userId: req.userId, entity: 'email', entityId: req.params.id });
    // Due now: goes out with the next pass of the queue (every minute), or right away here.
    void outbox.retryDue(5).catch((err: unknown) => req.log.error({ err }, 'e-mail resend failed'));
    return reply.code(202).send({ queued: true });
  });

  app.get('/current/members', async (req) => listMembers(app.db, req.access));

  // Members, invites and permissions: the `members` key (by default the owner only, as before).
  app.patch('/current/members/:userId', { schema: { params: userParams, body: memberRoleSchema } }, async (req) => {
    assertPermission(req.access, 'members');
    await assertGrantStepUp(req);
    const { member, from, changes } = await changeMemberRole(app.db, req.access, req.params.userId, req.body.role);
    await audit(app.db, {
      ...requestContext(req),
      action: 'member.role_changed',
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'user',
      entityId: req.params.userId,
      metadata: { role: req.body.role, from, changes },
    });
    return member;
  });

  app.get('/current/members/:userId/permissions', { schema: { params: userParams } }, async (req) => {
    assertPermission(req.access, 'members');
    return getMemberPermissions(app.db, req.access, req.params.userId);
  });

  app.put(
    '/current/members/:userId/permissions',
    { schema: { params: userParams, body: memberPermissionsInputSchema } },
    async (req) => {
      assertPermission(req.access, 'members');
      assertSubscriptionAllowsWrite(req.access);
      await assertGrantStepUp(req);
      const { result, from, changes } = await setMemberPermissions(app.db, req.access, req.params.userId, req.body);
      // Who (the audit row's user), when, and from/to of every effective key that changed — never names.
      await audit(app.db, {
        ...requestContext(req),
        action: 'member.permissions_changed',
        workspaceId: req.workspaceId,
        userId: req.userId,
        entity: 'user',
        entityId: req.params.userId,
        metadata: { role: { from: from.role, to: result.role }, overrides: result.overrides, changes },
      });
      return result;
    },
  );

  // Daily e-mail of pending tasks: the owner decides for each person (02/12/2026); nobody opts out alone.
  app.put('/current/members/:userId/daily-digest', { schema: { params: userParams, body: memberDailyDigestSchema } }, async (req) => {
    assertPermission(req.access, 'members');
    assertSubscriptionAllowsWrite(req.access);
    const change = await setMemberDailyDigest(app.db, req.access, req.params.userId, req.body.dailyDigest);
    await audit(app.db, {
      ...requestContext(req),
      action: 'member.daily_digest_changed',
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'user',
      entityId: req.params.userId,
      metadata: change,
    });
    return { dailyDigest: change.to };
  });

  // The owner changes or removes the profile photo of a member of the office (owner, 02/12/2026). The
  // photo is the person's (shown in every workspace they belong to): audited with who did it.
  app.put(
    '/current/members/:userId/photo',
    { bodyLimit: PROFILE_PHOTO_BODY_LIMIT, schema: { params: userParams, body: profilePhotoInputSchema }, config: rateLimited(app.platform, 20, '1 minute') },
    async (req) => {
      assertPermission(req.access, 'members');
      assertSubscriptionAllowsWrite(req.access);
      await assertMemberOf(app.db, req.workspaceId, req.params.userId);
      const at = await setProfilePhoto(app.db, req.params.userId, req.body.photo);
      await audit(app.db, { ...requestContext(req), action: 'member.photo_changed', workspaceId: req.workspaceId, userId: req.userId, entity: 'user', entityId: req.params.userId });
      return { photoUpdatedAt: at.toISOString() };
    },
  );

  app.delete('/current/members/:userId/photo', { schema: { params: userParams } }, async (req, reply) => {
    assertPermission(req.access, 'members');
    assertSubscriptionAllowsWrite(req.access);
    await assertMemberOf(app.db, req.workspaceId, req.params.userId);
    await deleteProfilePhoto(app.db, req.params.userId);
    await audit(app.db, { ...requestContext(req), action: 'member.photo_removed', workspaceId: req.workspaceId, userId: req.userId, entity: 'user', entityId: req.params.userId });
    return reply.code(204).send();
  });

  app.delete('/current/members/:userId', { schema: { params: userParams, querystring: memberRemovalQuerySchema } }, async (req, reply) => {
    const result = await removeMember(app.db, req.access, req.params.userId, req.query.replacementId);
    // Someone left with no workspace loses the sessions now, not at the next refresh (pentest 30/11, M-1);
    // with another workspace of their own, the refresh moves them there.
    if (result === 'removed' && !(await resolveWorkspaceFor(app.db, req.params.userId))) {
      await revokeWorkspaceSessions(app.db, req.params.userId, req.workspaceId);
    }
    await audit(app.db, { ...requestContext(req), action: result === 'left' ? 'member.left' : 'member.removed', workspaceId: req.workspaceId, userId: req.userId, entity: 'user', entityId: req.params.userId });
    if (result === 'left') {
      const next = await resolveWorkspaceFor(app.db, req.userId);
      if (next) await app.switchSession(req, reply, next);
    }
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ invites

  app.get('/current/invites', async (req) => {
    assertPermission(req.access, 'members');
    return listInvites(app.db, req.access);
  });

  app.post('/current/invites', { schema: { body: inviteInputSchema }, config: rateLimited(app.platform, 30, '1 hour') }, async (req, reply) => {
    assertPermission(req.access, 'members');
    assertSubscriptionAllowsWrite(req.access);
    await assertGrantStepUp(req);
    // The invite and its audit row (`member.invited`, counted by the hourly cap) are written together.
    const { invite, token } = await createInvite(app.db, req.access, req.body, requestContext(req));
    const url = await sendInviteEmail(req, invite, token);
    // Without real e-mail delivery the owner shares the link by hand.
    return reply.code(201).send(app.platform.mailer.delivers ? invite : { ...invite, inviteUrl: url });
  });

  /** The invite e-mail (new invite or "Reenviar"); returns the link. A failure reaches the screen. */
  async function sendInviteEmail(req: FastifyRequest, invite: Invite, token: string): Promise<string> {
    const url = inviteUrl(app.platform.appUrl, token);
    const me = await getUserRow(app.db, req.userId);
    const email: InviteEmailInput = {
      officeName: req.access.workspaceName,
      name: invite.name,
      invitedBy: me.name,
      roleLabel: INVITE_ROLE_LABELS[invite.role],
      url,
      validDays: INVITE_TTL_MS / 86_400_000,
    };
    await app.platform.mailer.send({
      to: invite.email,
      subject: oneLine(`Convite para a equipe ${req.access.workspaceName}`),
      text: inviteEmailText(email),
      html: inviteEmailHtml(email),
      meta: { kind: 'invite', workspaceId: req.workspaceId, ref: `invite:${invite.id}` },
    });
    return url;
  }

  // "Reenviar" (owner, 14/12/2026): new link and 7 more days for an invite not accepted yet. It counts
  // against the hourly cap of invites (audited as an invite, `resent: true`). The new link replaces the
  // old one only after its e-mail went out: a failed send leaves the old link working (audit 15/12, L15-7).
  app.post(
    '/current/invites/:id/resend',
    { schema: { params: z.object({ id: idSchema }) }, config: rateLimited(app.platform, 30, '1 hour') },
    async (req) => {
      assertPermission(req.access, 'members');
      assertSubscriptionAllowsWrite(req.access);
      await assertGrantStepUp(req);
      const { invite, token, tokenHash } = await resendInvite(app.db, req.access, req.params.id, requestContext(req));
      const url = await sendInviteEmail(req, invite, token);
      const renewed = await rotateInviteToken(app.db, req.access, req.params.id, tokenHash);
      return app.platform.mailer.delivers ? renewed : { ...renewed, inviteUrl: url };
    },
  );

  app.delete('/current/invites/:id', { schema: { params: z.object({ id: idSchema }) } }, async (req, reply) => {
    assertPermission(req.access, 'members');
    await revokeInvite(app.db, req.access, req.params.id);
    await audit(app.db, { ...requestContext(req), action: 'invite.revoked', workspaceId: req.workspaceId, userId: req.userId, entity: 'invite', entityId: req.params.id });
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ data protection

  app.get('/current/export', { config: rateLimited(app.platform, 5, '1 minute') }, async (req, reply) => {
    assertOwner(req.access);
    // Everything the workspace holds, decrypted: only after a recent re-authentication of the session
    // (POST /auth/reauthenticate; a GET carries no password) — threat model T2.
    await assertStepUp(app.db, await getUserRow(app.db, req.userId), req.sessionId, {}, requestContext(req));
    const data = await exportWorkspace(app.db, req.access, billingEnabled(app.platform));
    // The export carries the clients' accesses decrypted (owner only): the audit record says so.
    await audit(app.db, { ...requestContext(req), action: 'data.exported', workspaceId: req.workspaceId, userId: req.userId, entity: 'workspace', entityId: req.workspaceId, metadata: { includesCredentials: true } });
    reply.header('content-disposition', `attachment; filename="efficio-${data.exportedAt.slice(0, 10)}.json"`);
    reply.header('cache-control', 'no-store');
    return data;
  });

  app.get('/current/audit', { schema: { querystring: auditQuerySchema } }, async (req) => {
    assertOwner(req.access);
    return listAudit(app.db, req.workspaceId, req.query.page, req.query.pageSize);
  });

  // Retention of the audit trail (`members` permission): what the clean-up deletes within 30 days, and
  // the download of a period before it goes (CSV; audited).
  app.get('/current/audit/retention', async (req) => {
    assertPermission(req.access, 'members');
    return auditRetentionStatus(app.db, req.workspaceId, auditLogRetentionMonths(app.platform));
  });

  app.get(
    '/current/audit/export',
    { schema: { querystring: auditExportQuerySchema }, config: rateLimited(app.platform, 5, '1 minute') },
    async (req, reply) => {
      assertPermission(req.access, 'members');
      const result = await exportAuditCsv(app.db, req.workspaceId, auditLogRetentionMonths(app.platform), req.query);
      await audit(app.db, {
        ...requestContext(req),
        action: 'audit.exported',
        workspaceId: req.workspaceId,
        userId: req.userId,
        entity: 'workspace',
        entityId: req.workspaceId,
        metadata: { from: result.from, to: result.to, count: result.count },
      });
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="auditoria-${result.from}-a-${result.to}.csv"`);
      reply.header('cache-control', 'no-store');
      return result.csv;
    },
  );
};

/** Public preview + accept (the accept needs a signed-in user with the invited e-mail). */
export const inviteRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/:token', { schema: { params: tokenParams }, config: rateLimited(app.platform, 30, '1 minute') }, async (req) =>
    previewInvite(app.db, req.params.token),
  );

  app.post(
    '/:token/accept',
    { schema: { params: tokenParams }, onRequest: [app.authenticate], config: rateLimited(app.platform, 10, '1 minute') },
    async (req, reply) => {
      const workspaceId = await acceptInvite(app.db, req.userId, req.params.token);
      await app.switchSession(req, reply, workspaceId);
      await audit(app.db, { ...requestContext(req), action: 'member.joined', workspaceId, userId: req.userId, entity: 'user', entityId: req.userId, metadata: await membershipSummary(app.db, workspaceId, req.userId) });
      return getMe(app.db, req.userId, workspaceId, billingEnabled(app.platform), requireMfa(app.platform));
    },
  );
};
