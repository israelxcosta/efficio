// Grupos de empresas (owner, 14/12/2026): cadastro, recorrentes por grupo e o banco (0045).

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { createClient, member, ownDepartment } from './task-helpers';

let app: App;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await resetDb(app);
  await app.close();
});

const NEW_TABLES = ['client_groups', 'client_group_members', 'recurring_task_groups'];

describe('banco (0045)', () => {
  it('RLS: as três tabelas novas têm ENABLE + FORCE e política por escritório', async () => {
    for (const table of NEW_TABLES) {
      const [rls] = (await admin().execute(
        sql`select relrowsecurity as on, relforcerowsecurity as forced from pg_class where relname = ${table}`,
      )) as unknown as { on: boolean; forced: boolean }[];
      expect(rls, table).toEqual({ on: true, forced: true });
      const policies = (await admin().execute(
        sql`select policyname from pg_policies where tablename = ${table}`,
      )) as unknown as { policyname: string }[];
      expect(policies.map((p) => p.policyname), table).toEqual([`${table}_tenant_isolation`]);
    }
  });
});

async function office() {
  const ana = await registerUser(app, 'Ana Grupos');
  const departmentId = await ownDepartment(ana);
  return { ana, departmentId };
}

async function recurring(owner: Client, departmentId: string, body: Record<string, unknown>) {
  const res = await owner.post('/tasks/recurring', { name: 'DCTFWeb', departmentId, assigneeId: owner.userId, dueDay: 15, regimes: [], ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string };
}

describe('cadastro de grupos', () => {
  it('cria, lista, renomeia e exclui grupo', async () => {
    const { ana } = await office();
    const c1 = await createClient(ana);
    const c2 = await createClient(ana);
    const created = await ana.post('/client-groups', { name: 'Empresas com empregados', clientIds: [c1, c2] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ name: 'Empresas com empregados', clientCount: 2, recurringCount: 0 });
    expect([...created.body.clientIds].sort()).toEqual([c1, c2].sort());
    const list = await ana.get('/client-groups');
    expect(list.body.data.map((g: { name: string }) => g.name)).toEqual(['Empresas com empregados']);
    const renamed = await ana.put(`/client-groups/${created.body.id}`, { name: 'Folha', clientIds: [c1] });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: 'Folha', clientIds: [c1], clientCount: 1 });
    expect((await ana.del(`/client-groups/${created.body.id}`)).status).toBe(204);
    expect((await ana.get('/client-groups')).body.data).toEqual([]);
  });

  it('nome repetido (maiúsculas) → 409 "Já existe um grupo com esse nome"', async () => {
    const { ana } = await office();
    expect((await ana.post('/client-groups', { name: 'Folha' })).status).toBe(201);
    const dup = await ana.post('/client-groups', { name: 'FOLHA' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toBe('Já existe um grupo com esse nome');
  });

  it('colaborador sem registry → 403 nas escritas; GET 200', async () => {
    const { ana } = await office();
    const carla = await member(app, ana, 'viewer', 'Carla Colaboradora');
    const g = await ana.post('/client-groups', { name: 'Folha' });
    expect((await carla.get('/client-groups')).status).toBe(200);
    expect((await carla.post('/client-groups', { name: 'Outro' })).status).toBe(403);
    expect((await carla.put(`/client-groups/${g.body.id}`, { name: 'X' })).status).toBe(403);
    expect((await carla.del(`/client-groups/${g.body.id}`)).status).toBe(403);
  });

  it('cliente de outro escritório em clientIds → 404 e nada gravado', async () => {
    const { ana } = await office();
    const eve = await registerUser(app, 'Eve Outra');
    const foreign = await createClient(eve);
    const res = await ana.post('/client-groups', { name: 'Folha', clientIds: [foreign] });
    expect(res.status).toBe(404);
    expect((await ana.get('/client-groups')).body.data).toEqual([]);
  });

  it('excluir grupo usado por recorrente ativa → 409 com recurringTasks: 1; usado só por recorrente encerrada → 204', async () => {
    const { ana, departmentId } = await office();
    const c1 = await createClient(ana);
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1] });
    const r = await recurring(ana, departmentId, { groupIds: [g.body.id] });
    expect((await ana.get('/client-groups')).body.data[0].recurringCount).toBe(1);
    const blocked = await ana.del(`/client-groups/${g.body.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toBe('Este grupo está em tarefas recorrentes: tire-o delas antes de excluir.');
    expect(blocked.body.recurringTasks ?? blocked.body.details?.recurringTasks).toBe(1);
    // Encerrada antes da competência atual: não segura o grupo.
    await admin().execute(sql`update recurring_tasks set start_competence = '2020-01', end_competence = '2020-02' where id = ${r.id}`);
    expect((await ana.del(`/client-groups/${g.body.id}`)).status).toBe(204);
  });
});
