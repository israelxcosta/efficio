// Boletos Bradesco em lote under /api/boletos. Financial module (`finance` reads); saving the collection
// settings and marking a remessa as refused also need `office`. Mounted outside lib/tenant-routes
// (lib/tenant-scope.ts); shared with the demo.
//
// Bank actions ask for a step-up (audit 15/12/2026, H2): saving the agency/account/convênio, generating a
// remessa, importing a retorno and refusing a remessa need the password (and the 2FA code) in the body or a
// re-authentication of the session within REAUTH_WINDOW_MINUTES; otherwise 422 `reauth_required` (the web
// asks and replays, lib/api.ts).

import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  billingSettingsBodySchema,
  boletoListQuerySchema,
  boletoPreviewQuerySchema,
  generateRemessaSchema,
  importRetornoSchema,
  rejectRemessaSchema,
} from '@effinance/shared';
import { and, eq } from 'drizzle-orm';
import { users, workspaceMembers } from '../../db/schema';
import { audit } from '../../lib/audit';
import { financeOnly } from '../../lib/finance-access';
import { requirePermission } from '../../lib/permissions';
import { rateLimited } from '../../lib/platform';
import { requestContext } from '../../lib/request-context';
import { runScoped, type ScopedContext } from '../../lib/scoped-context';
import { inTenant, tenantGuards } from '../../lib/tenant-scope';
import { assertStepUp, type StepUpInput } from '../auth/step-up';
import { idParams } from '../common/params';
import { getUserRow } from '../workspaces/service';
import { boletosPdf, type BoletoDownload } from './pdf-service';
import { importRetorno } from './retorno';
import { buildTestFile, generateRemessa, getBoletoFile, listBoletoFiles, listBoletos, previewBoletos, rejectRemessa, requestCancel, type BoletoCtx } from './service';
import { BANK_NOTICE_FIELDS, changedSettingsFields, getBillingSettings, saveBillingSettings } from './settings';

export const BILLING_SETTINGS_AUDIT_ACTION = 'billing_settings.updated';

/** Labels of the bank fields in the security notice (names only, never values). */
const BANK_FIELD_LABELS: Record<string, string> = {
  agency: 'agência',
  agencyDv: 'dígito da agência',
  account: 'conta',
  accountDv: 'dígito da conta',
  companyCode: 'código da empresa (convênio)',
};

const NOTICE_TIME = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

/** File names in Content-Disposition: printable ASCII without quotes, slashes or line breaks (comma kept). */
const headerFileName = (name: string) => name.replace(/[^A-Za-z0-9 .,_-]/g, '_');

export const boletoRoutes: FastifyPluginAsyncZod = async (app) => {
  tenantGuards(app);
  financeOnly(app);

  const stepUp = async (req: FastifyRequest, body: StepUpInput | undefined) =>
    assertStepUp(app.db, await getUserRow(app.db, req.userId), req.sessionId, { password: body?.password, code: body?.code }, requestContext(req));

  /**
   * Tells the office owners that the bank data of the collection changed (audit 15/12, M8; like the
   * SECURITY_NOTICES of auth/routes.ts). Field names only. The sending is not awaited (a slow mailbox does
   * not fail the save) and a failure only goes to the log.
   */
  async function notifyBankChange(log: FastifyBaseLogger, workspaceId: string, workspaceName: string, fields: string[]) {
    const changed = fields.filter((f) => (BANK_NOTICE_FIELDS as readonly string[]).includes(f));
    if (changed.length === 0) return;
    const what = changed.map((f) => BANK_FIELD_LABELS[f] ?? f).join(', ');
    try {
      const owners = await app.db
        .select({ email: users.email, name: users.name })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner')));
      for (const owner of owners) {
        app.platform.mailer
          .send({
            to: owner.email,
            subject: 'Dados bancários da cobrança alterados — Efficio',
            text:
              `Olá, ${owner.name}.\n\nAvisamos que os dados bancários da cobrança de ${workspaceName} (${what}) foram alterados em ` +
              `${NOTICE_TIME.format(new Date())} (horário de Brasília). Os próximos boletos usam os dados novos.\n\n` +
              `Se foi você, não precisa fazer nada. Se não foi, confira agora em Configurações › Cobrança, redefina a senha em ` +
              `${app.platform.appUrl}/esqueci-senha e encerre as outras sessões.`,
            meta: { kind: 'security' },
          })
          .catch((err: unknown) => log.error({ err }, 'billing settings notice e-mail failed'));
      }
    } catch (err) {
      log.error({ err }, 'billing settings notice e-mail failed');
    }
  }

  app.get('/settings', async (req) => inTenant(app.db, req.workspaceId, (tx, cipher) => getBillingSettings(tx, cipher, req.workspaceId)));

  app.put('/settings', { onRequest: requirePermission('office'), schema: { body: billingSettingsBodySchema } }, async (req) => {
    await stepUp(req, req.body);
    const { before, after } = await inTenant(app.db, req.workspaceId, async (tx, cipher) => ({
      before: await getBillingSettings(tx, cipher, req.workspaceId),
      after: await saveBillingSettings(tx, cipher, req.workspaceId, req.body),
    }));
    const fields = changedSettingsFields(before, after);
    // After the tenant transaction commits (the tenant role cannot write the audit trail): field names only.
    await audit(app.db, {
      ...requestContext(req),
      action: BILLING_SETTINGS_AUDIT_ACTION,
      workspaceId: req.workspaceId,
      userId: req.userId,
      entity: 'billing_settings',
      entityId: req.workspaceId,
      metadata: { fields },
    });
    // A first save (no bank data before) is not a change of the account that receives the money.
    if (before.configured) await notifyBankChange(req.log, req.workspaceId, req.access.workspaceName, fields);
    return after;
  });

  const run = <T>(req: Parameters<typeof runScoped>[1], fn: (ctx: BoletoCtx) => Promise<T>) =>
    runScoped(app.db, req, (ctx: ScopedContext) => fn({ ...ctx, workspaceName: req.access.workspaceName }));

  app.get('/preview', { schema: { querystring: boletoPreviewQuerySchema } }, async (req) => run(req, (ctx) => previewBoletos(ctx, req.query)));

  app.get('/', { schema: { querystring: boletoListQuerySchema } }, async (req) => run(req, (ctx) => listBoletos(ctx, req.query)));

  // Asking the bank to drop a registered boleto is a bank action like the others (audit 15/12): step-up.
  app.post('/:id/cancel', { schema: { params: idParams, body: rejectRemessaSchema } }, async (req) => {
    await stepUp(req, req.body);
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
    await stepUp(req, req.body);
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
  app.post('/test-file', { config: rateLimited(app.platform, 20, '1 minute') }, async (req, reply) => {
    const file = await run(req, (ctx) => buildTestFile(ctx));
    return reply
      .header('Content-Type', 'text/plain; charset=us-ascii')
      .header('Content-Disposition', `attachment; filename="${headerFileName(file.name)}"`)
      .send(file.content);
  });

  app.post('/retorno', { bodyLimit: 3 * 1024 * 1024, schema: { body: importRetornoSchema } }, async (req) => {
    await stepUp(req, req.body);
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
  // It frees receivables the bank may have registered: the owner (`office`) with a step-up (audit 15/12, M6).
  app.post(
    '/files/:id/reject',
    { onRequest: requirePermission('office'), schema: { params: idParams, body: rejectRemessaSchema } },
    async (req) => {
      await stepUp(req, req.body);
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
    },
  );

  const sendPdf = (reply: { header: (k: string, v: string) => typeof reply; send: (b: Buffer) => unknown }, file: BoletoDownload) =>
    reply
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `attachment; filename="${headerFileName(file.name)}"`)
      .send(Buffer.from(file.content));

  // Boleto em PDF (empresa emite): one boleto, or a ZIP with one PDF per open boleto of a remessa (at most
  // MAX_BOLETOS_PER_PDF).
  // Built on the event loop: a route limit of their own (audit 15/12, M4/PT-05).
  const pdfLimit = { config: rateLimited(app.platform, 30, '1 minute') };
  app.get('/:id/pdf', { ...pdfLimit, schema: { params: idParams } }, async (req, reply) =>
    sendPdf(reply, await run(req, (ctx) => boletosPdf(ctx, { boletoId: req.params.id }))),
  );
  app.get('/files/:id/pdf', { ...pdfLimit, schema: { params: idParams } }, async (req, reply) =>
    sendPdf(reply, await run(req, (ctx) => boletosPdf(ctx, { fileId: req.params.id }))),
  );

  app.get('/files/:id/download', { schema: { params: idParams } }, async (req, reply) => {
    const file = await run(req, (ctx) => getBoletoFile(ctx, req.params.id));
    return reply
      .header('Content-Type', 'text/plain; charset=us-ascii')
      .header('Content-Disposition', `attachment; filename="${headerFileName(file.name)}"`)
      .send(file.content);
  });
};
