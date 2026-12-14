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

  it('excluir exige deleteRegistry (como sindicatos): com registry e sem deleteRegistry → 403', async () => {
    const { ana } = await office();
    const bruno = await member(app, ana, 'editor', 'Bruno Editor');
    expect((await ana.put(`/workspaces/current/members/${bruno.userId}/permissions`, { overrides: { deleteRegistry: false } })).status).toBe(200);
    const g = await bruno.post('/client-groups', { name: 'Folha' });
    expect(g.status).toBe(201);
    expect((await bruno.put(`/client-groups/${g.body.id}`, { name: 'Folha 2' })).status).toBe(200);
    expect((await bruno.del(`/client-groups/${g.body.id}`)).status).toBe(403);
    expect((await ana.del(`/client-groups/${g.body.id}`)).status).toBe(204);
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

/** Occurrences of the recurring task by client: { clientId → statuses }. */
async function occurrences(recurringTaskId: string): Promise<Map<string, string[]>> {
  const rows = (await admin().execute(
    sql`select client_id, status from tasks where recurring_task_id = ${recurringTaskId} order by competence`,
  )) as unknown as { client_id: string; status: string }[];
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.client_id, [...(out.get(r.client_id) ?? []), r.status]);
  return out;
}

const live = (statuses: string[] | undefined) => (statuses ?? []).filter((s) => s !== 'canceled');

describe('recorrentes por grupo', () => {
  it('recorrente só com grupo gera para os clientes ativos do grupo', async () => {
    const { ana, departmentId } = await office();
    const [c1, c2, out] = [await createClient(ana), await createClient(ana), await createClient(ana)];
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1, c2] });
    const r = await recurring(ana, departmentId, { groupIds: [g.body.id] });
    const occ = await occurrences(r.id);
    expect(live(occ.get(c1)).length).toBeGreaterThan(0);
    expect(live(occ.get(c2)).length).toBeGreaterThan(0);
    expect(occ.has(out)).toBe(false);
  });

  it('cliente que entra no grupo ganha as ocorrências "A fazer"; o que sai perde as "A fazer"', async () => {
    const { ana, departmentId } = await office();
    const [c1, c2] = [await createClient(ana), await createClient(ana)];
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1] });
    const r = await recurring(ana, departmentId, { groupIds: [g.body.id] });
    expect((await occurrences(r.id)).has(c2)).toBe(false);
    expect((await ana.put(`/client-groups/${g.body.id}`, { name: 'Folha', clientIds: [c1, c2] })).status).toBe(200);
    expect(live((await occurrences(r.id)).get(c2)).every((s) => s === 'todo')).toBe(true);
    expect(live((await occurrences(r.id)).get(c2)).length).toBeGreaterThan(0);
    expect((await ana.put(`/client-groups/${g.body.id}`, { name: 'Folha', clientIds: [c2] })).status).toBe(200);
    expect(live((await occurrences(r.id)).get(c1))).toEqual([]);
  });

  it('ocorrência em andamento não muda quando o cliente sai do grupo', async () => {
    const { ana, departmentId } = await office();
    const c1 = await createClient(ana);
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1] });
    const r = await recurring(ana, departmentId, { groupIds: [g.body.id] });
    const [first] = (await admin().execute(
      sql`select id from tasks where recurring_task_id = ${r.id} and client_id = ${c1} order by competence limit 1`,
    )) as unknown as { id: string }[];
    expect((await ana.patch(`/tasks/${first!.id}/status`, { status: 'in_progress' })).status).toBe(200);
    await ana.put(`/client-groups/${g.body.id}`, { name: 'Folha', clientIds: [] });
    expect(live((await occurrences(r.id)).get(c1))).toEqual(['in_progress']);
  });

  it('exceção vence o grupo', async () => {
    const { ana, departmentId } = await office();
    const [c1, c2] = [await createClient(ana), await createClient(ana)];
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1, c2] });
    const r = await recurring(ana, departmentId, { groupIds: [g.body.id], excludedClientIds: [c2] });
    const occ = await occurrences(r.id);
    expect(live(occ.get(c1)).length).toBeGreaterThan(0);
    expect(live(occ.get(c2))).toEqual([]);
  });

  it('cliente em dois grupos da mesma recorrente e escolhido à mão → uma ocorrência só', async () => {
    const { ana, departmentId } = await office();
    const c1 = await createClient(ana);
    const g1 = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1] });
    const g2 = await ana.post('/client-groups', { name: 'Comércio', clientIds: [c1] });
    const r = await recurring(ana, departmentId, { groupIds: [g1.body.id, g2.body.id], clientIds: [c1], regimes: ['simples_nacional'] });
    const counts = (await admin().execute(
      sql`select competence, count(*)::int as n from tasks where recurring_task_id = ${r.id} and client_id = ${c1} group by competence`,
    )) as unknown as { n: number }[];
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every((c) => c.n === 1)).toBe(true);
  });

  it('cliente inativo ou com contrato futuro no grupo → nada gerado', async () => {
    const { ana, departmentId } = await office();
    const inactive = await createClient(ana);
    expect((await ana.post(`/clients/${inactive}/inactivate`, { date: '2025-06-30', reason: 'contract_end' })).status).toBe(200);
    const future = await createClient(ana, { contractStartDate: '2028-01-10' });
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [inactive, future] });
    const r = await recurring(ana, departmentId, { groupIds: [g.body.id] });
    const occ = await occurrences(r.id);
    expect(live(occ.get(inactive))).toEqual([]);
    expect(live(occ.get(future))).toEqual([]);
  });

  it('groupId de outro escritório na recorrente → 404', async () => {
    const { ana, departmentId } = await office();
    const eve = await registerUser(app, 'Eve Outra');
    const foreign = await eve.post('/client-groups', { name: 'Dela' });
    const res = await ana.post('/tasks/recurring', { name: 'DCTFWeb', departmentId, assigneeId: ana.userId, dueDay: 15, regimes: [], groupIds: [foreign.body.id] });
    expect(res.status).toBe(404);
    expect((await admin().execute(sql`select 1 from recurring_task_groups where group_id = ${foreign.body.id}`)) as unknown as unknown[]).toEqual([]);
  });

  it('GET /tasks/recurring?groupId=… lista só as recorrentes do grupo; GET /tasks/recurring/:id traz groupIds e groups', async () => {
    const { ana, departmentId } = await office();
    const g = await ana.post('/client-groups', { name: 'Empresas com empregados', clientIds: [await createClient(ana)] });
    const withGroup = await recurring(ana, departmentId, { groupIds: [g.body.id] });
    await recurring(ana, departmentId, { regimes: ['mei'] });
    const list = await ana.get(`/tasks/recurring?groupId=${g.body.id}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((r: { id: string }) => r.id)).toEqual([withGroup.id]);
    const one = await ana.get(`/tasks/recurring/${withGroup.id}`);
    expect(one.body).toMatchObject({ groupIds: [g.body.id], groups: [{ id: g.body.id, name: 'Empresas com empregados' }] });
  });
});

describe('exportação e relatório cadastral', () => {
  it('exportação LGPD traz os grupos e seus membros', async () => {
    const { ana, departmentId } = await office();
    const c1 = await createClient(ana);
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1] });
    const r = await recurring(ana, departmentId, { groupIds: [g.body.id] });
    const exported = await ana.get('/workspaces/current/export');
    expect(exported.status).toBe(200);
    const body = JSON.stringify(exported.body);
    expect(body).toContain('"clientGroups"');
    const groups = (exported.body.clientGroups ?? exported.body.tasks?.clientGroups) as { id: string; name: string }[];
    expect(groups).toEqual([expect.objectContaining({ id: g.body.id, name: 'Folha' })]);
    const members = (exported.body.clientGroupMembers ?? exported.body.tasks?.clientGroupMembers) as { clientId: string }[];
    expect(members).toEqual([expect.objectContaining({ groupId: g.body.id, clientId: c1 })]);
    const links = (exported.body.recurringTaskGroups ?? exported.body.tasks?.recurringTaskGroups) as { recurringTaskId: string }[];
    expect(links).toEqual([expect.objectContaining({ recurringTaskId: r.id, groupId: g.body.id })]);
  });

  it('relatório cadastral traz byGroup com a contagem de clientes ativos', async () => {
    const { ana } = await office();
    const [c1, c2] = [await createClient(ana), await createClient(ana)];
    expect((await ana.post(`/clients/${c2}/inactivate`, { date: '2025-06-30', reason: 'contract_end' })).status).toBe(200);
    const g = await ana.post('/client-groups', { name: 'Folha', clientIds: [c1, c2] });
    await ana.post('/client-groups', { name: 'Arquivo morto', clientIds: [] });
    const report = await ana.get('/tasks/registry-report');
    expect(report.status).toBe(200);
    expect(report.body.byGroup).toEqual([
      { id: expect.any(String), name: 'Arquivo morto', count: 0 },
      { id: g.body.id, name: 'Folha', count: 1 },
    ]);
  });
});
