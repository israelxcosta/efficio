import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { cepParamsSchema } from '@effinance/shared';
import { AppError, NotFoundError } from '../../lib/errors';
import { rateLimited } from '../../lib/platform';
import { tenantGuards } from '../../lib/tenant-scope';
import { CepProviderError } from './provider';

/** `GET /cep/:cep`: the address of a CEP, for the address fields of the forms (any member). */
export const cepRoutes: FastifyPluginAsyncZod = async (app) => {
  tenantGuards(app);
  app.get('/:cep', { schema: { params: cepParamsSchema }, config: rateLimited(app.platform, 60, '1 minute') }, async (req) => {
    const provider = app.platform.cep;
    if (!provider) throw new AppError(503, 'cep_lookup_disabled', 'A consulta de CEP não está habilitada');
    let address;
    try {
      address = await provider.lookup(req.params.cep);
    } catch (error) {
      if (!(error instanceof CepProviderError)) throw error;
      req.log?.warn('cep lookup failed');
      throw new AppError(502, 'cep_unavailable', 'Não foi possível consultar o CEP agora. Preencha o endereço à mão.');
    }
    if (!address) throw new NotFoundError('CEP não encontrado');
    return address;
  });
};
