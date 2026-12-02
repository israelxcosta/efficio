// Google Drive routes (docs/api.md → "Google Drive do escritório"): only the owner (the `members` key, which
// only the owner holds) sees, connects, disconnects and retries. The callback of Google's consent is public
// (a browser redirect): it trusts only the signed `state` and re-checks that its user is still the owner.

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { assertPermission } from '../../lib/permissions';
import { rateLimited } from '../../lib/platform';
import { requestContext } from '../../lib/request-context';
import { memberGuards } from '../../lib/scoped-context';
import { assertDriveAvailable, completeConnection, connectUrl, disconnect, driveStatus, DRIVE_OAUTH_COOKIE, DRIVE_OAUTH_COOKIE_PATH, syncPending } from './service';

const OWNER_ONLY = 'Só o proprietário gerencia o Google Drive do escritório.';

export const driveRoutes: FastifyPluginAsyncZod = async (app) => {
  memberGuards(app);
  app.addHook('onRequest', async (req) => assertPermission(req.access, 'members', OWNER_ONLY));

  app.get('/', async (req) => driveStatus(app.db, req.workspaceId, app.platform.drive));

  app.post('/google/connect', async (req, reply) => {
    const { url, browserSecret } = await connectUrl(app.platform.drive, app.platform.appUrl, req.workspaceId, req.userId);
    // Lax: sent on Google's top-level redirect back to the callback, never on cross-site subrequests.
    reply.setCookie(DRIVE_OAUTH_COOKIE, browserSecret, {
      path: DRIVE_OAUTH_COOKIE_PATH,
      httpOnly: true,
      sameSite: 'lax',
      secure: Boolean(app.platform.drive?.secureCookie),
      maxAge: 600,
    });
    return { url };
  });

  app.delete('/', async (req, reply) => {
    if (await disconnect(app.db, app.platform.drive, req.workspaceId)) {
      await audit(app.db, { ...requestContext(req), action: 'drive.disconnected', workspaceId: req.workspaceId, userId: req.userId, entity: 'workspace', entityId: req.workspaceId });
    }
    return reply.code(204).send();
  });

  app.post('/sync', { config: rateLimited(app.platform, 6, '1 minute') }, async (req) => {
    const setup = app.platform.drive;
    assertDriveAvailable(setup);
    return syncPending(app.db, setup, req.workspaceId, { all: true, log: req.log });
  });
};

const callbackQuery = z.object({
  code: z.string().max(2000).optional(),
  state: z.string().max(500).optional(),
  error: z.string().max(200).optional(),
});

/** No session: Google's redirect after the consent. Always answers with a redirect to the settings. */
export const publicDriveRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('referrer-policy', 'no-referrer');
  });
  app.get('/google/callback', { schema: { querystring: callbackQuery }, config: rateLimited(app.platform, 20, '1 minute') }, async (req, reply) => {
    const back = (result: 'ok' | 'erro') => `${app.platform.appUrl.replace(/\/+$/, '')}/configuracoes?aba=integracoes&drive=${result}`;
    const setup = app.platform.drive;
    const browserSecret = req.cookies?.[DRIVE_OAUTH_COOKIE];
    // One use: the cookie goes on any answer.
    reply.clearCookie(DRIVE_OAUTH_COOKIE, { path: DRIVE_OAUTH_COOKIE_PATH });
    if (!setup || !req.query.code || !req.query.state || req.query.error) return reply.redirect(back('erro'));
    try {
      const who = await completeConnection(app.db, setup, app.platform.appUrl, { code: req.query.code, state: req.query.state, browserSecret });
      await audit(app.db, { ...requestContext(req), action: 'drive.connected', workspaceId: who.workspaceId, userId: who.userId, entity: 'workspace', entityId: who.workspaceId });
      return reply.redirect(back('ok'));
    } catch (error) {
      req.log.warn({ err: error }, 'drive: connection failed');
      return reply.redirect(back('erro'));
    }
  });
};
