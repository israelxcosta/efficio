// Boletos Bradesco em lote under /api/boletos. Financial module (`finance` reads); saving the collection
// settings also needs `office`. Mounted outside lib/tenant-routes (lib/tenant-scope.ts); shared with the demo.

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { billingSettingsInputSchema } from '@effinance/shared';
import { audit } from '../../lib/audit';
import { financeOnly } from '../../lib/finance-access';
import { requirePermission } from '../../lib/permissions';
import { requestContext } from '../../lib/request-context';
import { inTenant, tenantGuards } from '../../lib/tenant-scope';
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
};
