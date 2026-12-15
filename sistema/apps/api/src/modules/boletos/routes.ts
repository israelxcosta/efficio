// Boletos Bradesco em lote under /api/boletos. Financial module (`finance` reads); saving the collection
// settings also needs `office`. Mounted outside lib/tenant-routes (lib/tenant-scope.ts); shared with the demo.

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { billingSettingsInputSchema, boletoListQuerySchema, boletoPreviewQuerySchema, generateRemessaSchema, importRetornoSchema } from '@effinance/shared';
import { audit } from '../../lib/audit';
import { financeOnly } from '../../lib/finance-access';
import { requirePermission } from '../../lib/permissions';
import { requestContext } from '../../lib/request-context';
import { runScoped, type ScopedContext } from '../../lib/scoped-context';
import { inTenant, tenantGuards } from '../../lib/tenant-scope';
import { idParams } from '../common/params';
import { boletosPdf, buildTestPdf } from './pdf-service';
import { importRetorno } from './retorno';
import { buildTestFile, generateRemessa, getBoletoFile, listBoletoFiles, listBoletos, previewBoletos, rejectRemessa, requestCancel, type BoletoCtx } from './service';
import { changedSettingsFields, getBillingSettings, saveBillingSettings } from './settings';

export const BILLING_SETTINGS_AUDIT_ACTION = 'billing_settings.updated';

export const boletoRoutes: FastifyPluginAsyncZod = async (app) => {
  tenantGuards(app);
  financeOnly(app);

  app.get('/settings', async (req) => inTenant(app.db, req.workspaceId, (tx) => getBillingSettings(tx, req.workspaceId)));

  app.put('/settings', { onRequest: requirePermission('office'), schema: { body: billingSettingsInputSchema } }, async (req) => {
    const { before, after } = await inTenant(app.db, req.workspaceId, async (tx) => ({
      before: await getBillingSettings(tx, req.workspaceId),
      after: await saveBillingSettings(tx, req.workspaceId, req.body),
    }));
    // After the tenant transaction commits (the tenant role cannot write the audit trail): field names only.
    await audit(app.db, {
      ...requestContext(req),
      action: BILLING_SETTINGS_AUDIT_ACTION,
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'billing_settings',
      entityId: req.workspaceId,
      metadata: { fields: changedSettingsFields(before, after) },
    });
    return after;
  });

  const run = <T>(req: Parameters<typeof runScoped>[1], fn: (ctx: BoletoCtx) => Promise<T>) =>
    runScoped(app.db, req, (ctx: ScopedContext) => fn({ ...ctx, workspaceName: req.access.workspaceName }));

  app.get('/preview', { schema: { querystring: boletoPreviewQuerySchema } }, async (req) => run(req, (ctx) => previewBoletos(ctx, req.query)));

  app.get('/', { schema: { querystring: boletoListQuerySchema } }, async (req) => run(req, (ctx) => listBoletos(ctx, req.query)));

  app.post('/:id/cancel', { schema: { params: idParams } }, async (req) => {
    const result = await run(req, (ctx) => requestCancel(ctx, req.params.id));
    await audit(app.db, {
      ...requestContext(req),
      action: 'boletos.cancel_requested',
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'boleto',
      entityId: result.id,
    });
    return result;
  });

  app.post('/remessa', { schema: { body: generateRemessaSchema } }, async (req, reply) => {
    const result = await run(req, (ctx) => generateRemessa(ctx, req.body));
    await audit(app.db, {
      ...requestContext(req),
      action: 'boletos.remessa_generated',
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'boleto_file',
      entityId: result.fileId,
      metadata: { boletos: result.boletos, total: result.total },
    });
    return reply.code(201).send(result);
  });

  // Homologation file (.TST) with fictitious payers: writes nothing and advances no counter.
  app.post('/test-file', async (req, reply) => {
    const file = await run(req, (ctx) => buildTestFile(ctx));
    return reply
      .header('Content-Type', 'text/plain; charset=us-ascii')
      .header('Content-Disposition', `attachment; filename="${file.name.replace(/[^A-Za-z0-9 ._-]/g, '_')}"`)
      .send(file.content);
  });

  app.post('/retorno', { bodyLimit: 3 * 1024 * 1024, schema: { body: importRetornoSchema } }, async (req) => {
    const { fileId, ...result } = await run(req, (ctx) => importRetorno(ctx, req.body));
    await audit(app.db, {
      ...requestContext(req),
      action: 'boletos.retorno_imported',
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'boleto_file',
      entityId: fileId,
      metadata: { name: req.body.name, paid: result.paid, divergent: result.divergent, registered: result.registered, rejected: result.rejected.length, canceled: result.canceled },
    });
    return result;
  });

  app.get('/files', async (req) => run(req, (ctx) => listBoletoFiles(ctx)));

  // The bank refused the whole remessa (no retorno comes): its boletos still `sent` are rejected and unlocked.
  app.post('/files/:id/reject', { schema: { params: idParams } }, async (req) => {
    const { name, rejected } = await run(req, (ctx) => rejectRemessa(ctx, req.params.id));
    await audit(app.db, {
      ...requestContext(req),
      action: 'boletos.remessa_rejected',
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'boleto_file',
      entityId: req.params.id,
      metadata: { name, boletos: rejected },
    });
    return { rejected };
  });

  const sendPdf = (reply: { header: (k: string, v: string) => typeof reply; send: (b: Buffer) => unknown }, file: { name: string; pdf: Uint8Array }) =>
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${file.name.replace(/[^A-Za-z0-9 ._-]/g, '_')}"`)
      .send(Buffer.from(file.pdf));

  // Boleto em PDF (empresa emite): one boleto, or every open boleto of a remessa.
  // PDF of the homologation file (the same 10 fictitious boletos as the .TST): nothing saved.
  app.post('/test-file/pdf', async (req, reply) => sendPdf(reply, await run(req, (ctx) => buildTestPdf(ctx))));
  app.get('/:id/pdf', { schema: { params: idParams } }, async (req, reply) => sendPdf(reply, await run(req, (ctx) => boletosPdf(ctx, { boletoId: req.params.id }))));
  app.get('/files/:id/pdf', { schema: { params: idParams } }, async (req, reply) => sendPdf(reply, await run(req, (ctx) => boletosPdf(ctx, { fileId: req.params.id }))));

  app.get('/files/:id/download', { schema: { params: idParams } }, async (req, reply) => {
    const file = await run(req, (ctx) => getBoletoFile(ctx, req.params.id));
    return reply
      .header('Content-Type', 'text/plain; charset=us-ascii')
      .header('Content-Disposition', `attachment; filename="${file.name.replace(/[^A-Za-z0-9 ._-]/g, '_')}"`)
      .send(file.content);
  });
};
