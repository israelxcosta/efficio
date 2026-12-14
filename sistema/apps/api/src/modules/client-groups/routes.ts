// Groups of companies under /api/client-groups (owner, 14/12/2026). Every member reads; `registry` creates
// and edits; `deleteRegistry` deletes (as unions, departments and the other registries).

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { clientGroupInputSchema } from '@effinance/shared';
import { idParams } from '../common/params';
import { requireTaskPermission, runTasks, taskGuards } from '../tasks/access';
import { createGroup, deleteGroup, listGroups, updateGroup } from './service';

const registry = { onRequest: requireTaskPermission('registry') };
const deleteRegistry = { onRequest: requireTaskPermission('deleteRegistry') };

export const clientGroupRoutes: FastifyPluginAsyncZod = async (app) => {
  taskGuards(app);
  const run = runTasks.bind(null, app.db);

  app.get('/', async (req) => run(req, (ctx) => listGroups(ctx)));

  app.post('/', { ...registry, schema: { body: clientGroupInputSchema } }, async (req, reply) =>
    reply.code(201).send(await run(req, (ctx) => createGroup(ctx, req.body))),
  );

  app.put('/:id', { ...registry, schema: { params: idParams, body: clientGroupInputSchema } }, async (req) =>
    run(req, (ctx) => updateGroup(ctx, req.params.id, req.body)),
  );

  app.delete('/:id', { ...deleteRegistry, schema: { params: idParams } }, async (req, reply) => {
    await run(req, (ctx) => deleteGroup(ctx, req.params.id));
    return reply.code(204).send();
  });
};
