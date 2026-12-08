import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { servicePriceInputSchema, servicePriceParamsSchema } from '@effinance/shared';
import { financeOnly } from '../../lib/finance-access';
import { listServicePrices, setServicePrice } from './service';

/** "Tabela de serviços" (Financeiro): inside the tenant boundary; financial module (owner/editor). */
export const servicePriceRoutes: FastifyPluginAsyncZod = async (app) => {
  financeOnly(app);

  app.get('/', async (req) => listServicePrices(req.db, req.workspaceId));

  app.put('/:categoryId', { schema: { params: servicePriceParamsSchema, body: servicePriceInputSchema } }, async (req) => {
    await setServicePrice(req.db, req.workspaceId, req.params.categoryId, req.body.amount);
    return listServicePrices(req.db, req.workspaceId);
  });
};
