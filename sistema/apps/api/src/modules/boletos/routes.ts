// Boletos Bradesco em lote under /api/boletos. Financial module (`finance` reads); saving the collection
// settings also needs `office`. Mounted outside lib/tenant-routes (lib/tenant-scope.ts); shared with the demo.

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { billingSettingsInputSchema } from '@effinance/shared';
import { financeOnly } from '../../lib/finance-access';
import { requirePermission } from '../../lib/permissions';
import { inTenant, tenantGuards } from '../../lib/tenant-scope';
import { getBillingSettings, saveBillingSettings } from './settings';

export const boletoRoutes: FastifyPluginAsyncZod = async (app) => {
  tenantGuards(app);
  financeOnly(app);

  app.get('/settings', async (req) => inTenant(app.db, req.workspaceId, (tx) => getBillingSettings(tx, req.workspaceId)));

  app.put('/settings', { onRequest: requirePermission('office'), schema: { body: billingSettingsInputSchema } }, async (req) =>
    inTenant(app.db, req.workspaceId, (tx) => saveBillingSettings(tx, req.workspaceId, req.body)),
  );
};
