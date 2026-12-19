import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  cashflowReportQuerySchema,
  clientTotalsPdfQuerySchema,
  clientTotalsQuerySchema,
  categoryReportQuerySchema,
  comparisonReportQuerySchema,
  contactReportQuerySchema,
  delinquencyReportQuerySchema,
  evolutionReportQuerySchema,
  overviewReportQuerySchema,
  receiptsReportQuerySchema,
} from '@effinance/shared';
import { financeOnly } from '../../lib/finance-access';
import { rateLimited } from '../../lib/platform';
import { contentDisposition } from '../tasks/file-check';
import { idParams } from '../common/params';
import { cashflowReport, categoryReport, comparisonReport, contactReport, overviewReport } from './service';
import { clientTotalsReport } from './client-totals';
import { clientTotalsPdf } from './client-totals-pdf';
import { delinquencyReport } from './delinquency';
import { evolutionReport } from './evolution';
import { receiptsReport } from './receipts';
import { clientRework } from './rework';

/** No permission key gates reading tasks (every member reads them): see the rework route. */
const TASKS_READABLE_BY_EVERY_MEMBER = true;

export const reportRoutes: FastifyPluginAsyncZod = async (app) => {
  // Financial module: owner/editor only, reads included (lib/finance-access.ts).
  financeOnly(app);

  app.get('/overview', { schema: { querystring: overviewReportQuerySchema } }, async (req) =>
    overviewReport(req.db, req.workspaceId, req.query),
  );
  app.get('/categories', { schema: { querystring: categoryReportQuerySchema } }, async (req) =>
    categoryReport(req.db, req.workspaceId, req.query),
  );
  app.get('/client-totals', { schema: { querystring: clientTotalsQuerySchema } }, async (req) =>
    clientTotalsReport(req.db, req.workspaceId, req.query),
  );
  // Conferência em PDF (19/12/2026): the screen as it is (filters and order). Built on the event loop, so a
  // route limit of its own.
  app.get(
    '/client-totals/pdf',
    { schema: { querystring: clientTotalsPdfQuerySchema }, config: rateLimited(app.platform, 10, '1 minute') },
    async (req, reply) => {
      const file = await clientTotalsPdf(req.db, req.workspaceId, req.query);
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', contentDisposition(file.fileName))
        .header('cache-control', 'no-store')
        .send(file.pdf);
    },
  );
  app.get('/contacts', { schema: { querystring: contactReportQuerySchema } }, async (req) =>
    contactReport(req.db, req.workspaceId, req.query),
  );
  app.get('/comparison', { schema: { querystring: comparisonReportQuerySchema } }, async (req) =>
    comparisonReport(req.db, req.workspaceId, req.query),
  );
  app.get('/cashflow', { schema: { querystring: cashflowReportQuerySchema } }, async (req) =>
    cashflowReport(req.db, req.workspaceId, req.query),
  );
  app.get('/receipts', { schema: { querystring: receiptsReportQuerySchema } }, async (req) =>
    receiptsReport(req.db, req.workspaceId, req.query),
  );
  app.get('/delinquency', { schema: { querystring: delinquencyReportQuerySchema } }, async (req) =>
    delinquencyReport(req.db, req.workspaceId, req.query),
  );
  app.get('/evolution', { schema: { querystring: evolutionReportQuerySchema } }, async (req) =>
    evolutionReport(req.db, req.workspaceId, req.query),
  );
  // Rework of one client, read next to its history (`GET /transactions?contactId=…`) by the client report.
  // Titles go to who can read tasks: today every member reads every task (modules/tasks/access.ts has no
  // key for reading), so always; a permission that gates reading tasks is what this flag will carry.
  app.get('/clients/:id/rework', { schema: { params: idParams } }, async (req) =>
    clientRework(req.db, req.workspaceId, req.params.id, TASKS_READABLE_BY_EVERY_MEMBER),
  );
};
