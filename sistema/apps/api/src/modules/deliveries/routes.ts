// Delivery routes (docs/api.md → "Entregas ao cliente"):
// - /deliveries/templates: every member reads; saving needs `office` (the messages carry the office's name);
// - /tasks/:id/deliveries: any member who works on the task sends, lists and revokes (task guards: a
//   write needs an active subscription);
// - /public/deliveries/:token: no session, rate limited per IP, `no-store` and `noindex`; the download is
//   always an attachment (never rendered by the browser).
// Audit records are written after the tenant transaction commits; never texts, names or addresses.

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  DELIVERY_AUDIT_ACTIONS,
  deliveryInputSchema,
  deliveryTemplatesInputSchema,
  idSchema,
} from '@effinance/shared';
import type { FastifyReply } from 'fastify';
import { audit } from '../../lib/audit';
import { requirePermission } from '../../lib/permissions';
import { rateLimited } from '../../lib/platform';
import { requestContext } from '../../lib/request-context';
import { memberGuards, runScoped } from '../../lib/scoped-context';
import { runTasks, taskGuards } from '../tasks/access';
import { contentDisposition } from '../tasks/file-check';
import { deliveryReceipt } from './receipt';
import { downloadPublicFile, downloadPublicZip, openPublicDelivery } from './public';
import {
  createDelivery,
  getTemplates,
  listDeliveries,
  revokeDelivery,
  saveTemplates,
} from './service';

const params = z.object({ id: idSchema });
const deliveryParams = z.object({ id: idSchema, deliveryId: idSchema });
/** Validated in the service (same 404 for a malformed token). */
const tokenParams = z.object({ token: z.string().max(200) });
const fileParams = z.object({ token: z.string().max(200), fileId: idSchema });

export const deliveryTemplateRoutes: FastifyPluginAsyncZod = async (app) => {
  memberGuards(app);
  app.get('/templates', async (req) => runScoped(app.db, req, (ctx) => getTemplates(ctx)));
  app.put(
    '/templates',
    { onRequest: requirePermission('office'), schema: { body: deliveryTemplatesInputSchema } },
    async (req) => {
      const result = await runScoped(app.db, req, (ctx) => saveTemplates(ctx, req.body));
      await audit(app.db, {
        ...requestContext(req),
        action: DELIVERY_AUDIT_ACTIONS.templatesUpdated,
        workspaceId: req.workspaceId,
        userId: req.userId,
        entity: 'delivery_templates',
        entityId: req.workspaceId,
      });
      return result;
    },
  );
};

export const taskDeliveryRoutes: FastifyPluginAsyncZod = async (app) => {
  taskGuards(app);

  app.get('/:id/deliveries', { schema: { params } }, async (req) =>
    runTasks(app.db, req, (ctx) => listDeliveries(ctx, req.params.id)),
  );

  app.post(
    '/:id/deliveries',
    {
      schema: { params, body: deliveryInputSchema },
      config: rateLimited(app.platform, 30, '1 minute'),
    },
    async (req, reply) => {
      const { clientId, concluded, ...created } = await runTasks(app.db, req, (ctx) =>
        createDelivery(ctx, req.params.id, req.body, {
          appUrl: app.platform.appUrl,
          mailer: app.platform.mailer,
        }),
      );
      await audit(app.db, {
        ...requestContext(req),
        action: DELIVERY_AUDIT_ACTIONS.created,
        workspaceId: req.workspaceId,
        userId: req.userId,
        entity: 'task',
        entityId: req.params.id,
        metadata: {
          deliveryId: created.delivery.id,
          clientId,
          channel: req.body.channel,
          recipient: req.body.recipient,
          files: created.delivery.files.length,
          concluded,
        },
      });
      return reply.code(201).send(created);
    },
  );

  // Comprovante de entrega (PDF) for the office: same permissions and scope as the history.
  app.get(
    '/:id/deliveries/:deliveryId/receipt',
    { schema: { params: deliveryParams }, config: rateLimited(app.platform, 30, '1 minute') },
    async (req, reply) => {
      const receipt = await runTasks(app.db, req, (ctx) =>
        deliveryReceipt(ctx, req.params.id, req.params.deliveryId),
      );
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', contentDisposition(receipt.fileName))
        .header('cache-control', 'no-store')
        .send(Buffer.from(receipt.pdf));
    },
  );

  app.delete(
    '/:id/deliveries/:deliveryId',
    { schema: { params: deliveryParams } },
    async (req, reply) => {
      const changed = await runTasks(app.db, req, (ctx) =>
        revokeDelivery(ctx, req.params.id, req.params.deliveryId),
      );
      if (changed) {
        await audit(app.db, {
          ...requestContext(req),
          action: DELIVERY_AUDIT_ACTIONS.revoked,
          workspaceId: req.workspaceId,
          userId: req.userId,
          entity: 'task',
          entityId: req.params.id,
          metadata: { deliveryId: req.params.deliveryId },
        });
      }
      return reply.code(204).send();
    },
  );
};

function publicHeaders(reply: Pick<FastifyReply, 'header'>) {
  reply.header('cache-control', 'no-store');
  reply.header('x-robots-tag', 'noindex, nofollow');
  reply.header('referrer-policy', 'no-referrer');
}

function visitorOf(req: Parameters<typeof requestContext>[0]) {
  const ctx = requestContext(req);
  return { ip: ctx.ip, userAgent: ctx.userAgent };
}

/** No session: the token in the path is the only credential. */
export const publicDeliveryRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', async (_req, reply) => publicHeaders(reply));

  app.get(
    '/:token',
    { schema: { params: tokenParams }, config: rateLimited(app.platform, 30, '1 minute') },
    async (req) => openPublicDelivery(app.db, req.params.token, visitorOf(req)),
  );

  // "Baixar tudo": the files of the delivery in one zip (a route limit of its own: it builds the zip in memory).
  app.get(
    '/:token/zip',
    { schema: { params: tokenParams }, config: rateLimited(app.platform, 10, '1 minute') },
    async (req, reply) => {
      const zip = await downloadPublicZip(app.db, req.params.token, visitorOf(req));
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', contentDisposition(zip.fileName))
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .send(Buffer.from(zip.content));
    },
  );

  app.get(
    '/:token/files/:fileId',
    { schema: { params: fileParams }, config: rateLimited(app.platform, 60, '1 minute') },
    async (req, reply) => {
      const file = await downloadPublicFile(
        app.db,
        req.params.token,
        req.params.fileId,
        visitorOf(req),
      );
      return reply
        .header('content-type', file.contentType)
        .header('content-disposition', contentDisposition(file.fileName))
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .send(file.content);
    },
  );
};
