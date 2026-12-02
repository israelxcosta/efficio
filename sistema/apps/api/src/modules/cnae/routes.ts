import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { cnaeParamsSchema } from '@effinance/shared';
import { AppError, NotFoundError } from '../../lib/errors';
import { rateLimited } from '../../lib/platform';
import { tenantGuards } from '../../lib/tenant-scope';
import { CnaeProviderError } from './provider';

/** `GET /cnae/:code`: the description of a CNAE subclass (official IBGE table), for the client form. */
export const cnaeRoutes: FastifyPluginAsyncZod = async (app) => {
  tenantGuards(app);
  app.get('/:code', { schema: { params: cnaeParamsSchema }, config: rateLimited(app.platform, 60, '1 minute') }, async (req) => {
    const provider = app.platform.cnae;
    if (!provider) throw new AppError(503, 'cnae_lookup_disabled', 'A consulta de CNAE não está habilitada');
    let found;
    try {
      found = await provider.lookup(req.params.code);
    } catch (error) {
      if (!(error instanceof CnaeProviderError)) throw error;
      req.log?.warn('cnae lookup failed');
      throw new AppError(502, 'cnae_unavailable', 'Não foi possível consultar a tabela CNAE agora. Escreva a atividade à mão.');
    }
    if (!found) throw new NotFoundError('CNAE não encontrado na tabela oficial');
    return found;
  });
};
