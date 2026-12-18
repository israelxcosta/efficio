// Qualquer pessoa conclui a tarefa de outra (decisão do dono, 18/12/2026): fica registrado quem concluiu
// (completedBy e o histórico). Só a conclusão é liberada; o resto continua com o responsável.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createTestApp, resetDb } from './helpers';
import { office } from './task-helpers';

let app: App;

beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb();
});

describe('concluir a tarefa de outra pessoa', () => {
  it('outro membro conclui (de outro departamento também) e fica registrado; não altera mais nada; só desfaz a própria conclusão', async () => {
    const { ana, bruno, carla, fiscal } = await office(app);
    const created = await ana.post('/tasks', { title: 'Apurar ICMS', assigneeId: carla.userId, departmentId: fiscal, dueDate: '2026-12-20' });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    // Bruno (Pessoal) vê a tarefa da Carla (Fiscal) sem poder editar, mas conclui.
    expect((await bruno.get(`/tasks/${id}`)).body.canEdit).toBe(false);
    expect(await bruno.patch(`/tasks/${id}`, { priority: 'high' })).toMatchObject({ status: 403 });
    const done = await bruno.patch(`/tasks/${id}/status`, { status: 'done' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.task).toMatchObject({ status: 'done', completedBy: { id: bruno.userId, name: 'Bruno Carvalho' } });
    expect(done.body.task.assignee?.id ?? done.body.task.assigneeId).toBe(carla.userId);

    const history = (await ana.get(`/tasks/${id}/history`)).body.items;
    expect(history[0]).toMatchObject({ kind: 'status', actor: { name: 'Bruno Carvalho' } });

    // Cancelar ou mover continua só com o responsável/criador/proprietário.
    const other = await ana.post('/tasks', { title: 'Conferir DCTFWeb', assigneeId: carla.userId, departmentId: fiscal });
    expect(await bruno.patch(`/tasks/${other.body.id}/status`, { status: 'canceled' })).toMatchObject({ status: 403 });
    expect(await bruno.patch(`/tasks/${other.body.id}/status`, { status: 'in_progress' })).toMatchObject({ status: 403 });

    // Quem concluiu pode desfazer; outra pessoa sem vínculo com a tarefa não.
    const outsider = await ana.post('/tasks', { title: 'Do Bruno', assigneeId: bruno.userId });
    expect((await carla.patch(`/tasks/${outsider.body.id}/status`, { status: 'done' })).status).toBe(200);
    expect(await ana.patch(`/tasks/${outsider.body.id}/status`, { status: 'todo' })).toMatchObject({ status: 200 });
    expect((await carla.patch(`/tasks/${outsider.body.id}/status`, { status: 'done' })).status).toBe(200);
    const reopened = await carla.patch(`/tasks/${id}/status`, { status: 'todo' });
    expect(reopened.status).toBe(200); // a responsável reabre a própria tarefa
    expect((await bruno.patch(`/tasks/${id}/status`, { status: 'done' })).status).toBe(200);
    expect((await bruno.patch(`/tasks/${id}/status`, { status: 'todo' })).status).toBe(200); // desfaz a própria conclusão
  });
});
