import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { serviceAdjustmentInputSchema, servicePriceInputSchema, servicePriceParamsSchema, servicePricePeriodParamsSchema, TASK_TIME_ZONE } from '@effinance/shared';
import { todayIn } from '../../lib/clock';
import { financeOnly } from '../../lib/finance-access';
import { addServicePrice, adjustServicePrices, deleteServicePrice, listServicePrices, updateServicePrice } from './service';

/** "Tabela de serviços" (Financeiro): inside the tenant boundary; financial module (owner/editor). */
export const servicePriceRoutes: FastifyPluginAsyncZod = async (app) => {
  financeOnly(app);
  const today = () => todayIn(TASK_TIME_ZONE);

  app.get('/', async (req) => listServicePrices(req.db, req.workspaceId, today()));

  app.post('/:categoryId/periods', { schema: { params: servicePriceParamsSchema, body: servicePriceInputSchema } }, async (req) => {
    await addServicePrice(req.db, req.workspaceId, req.params.categoryId, req.body, today());
    return listServicePrices(req.db, req.workspaceId, today());
  });

  app.patch('/:categoryId/periods/:periodId', { schema: { params: servicePricePeriodParamsSchema, body: servicePriceInputSchema } }, async (req) => {
    await updateServicePrice(req.db, req.workspaceId, req.params.categoryId, req.params.periodId, req.body);
    return listServicePrices(req.db, req.workspaceId, today());
  });

  app.delete('/:categoryId/periods/:periodId', { schema: { params: servicePricePeriodParamsSchema } }, async (req) => {
    await deleteServicePrice(req.db, req.workspaceId, req.params.categoryId, req.params.periodId);
    return listServicePrices(req.db, req.workspaceId, today());
  });

  app.post('/adjust', { schema: { body: serviceAdjustmentInputSchema } }, async (req) => adjustServicePrices(req.db, req.workspaceId, req.body, today()));
};
