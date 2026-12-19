// "Anexo obrigatório para concluir" (owner, 19/12/2026): a switch of the recurring task that only the owner
// ("usuário master") turns on or off. While on, an occurrence of it concludes only with at least one
// attachment (everyone, the owner included; the batch uses the same route). The rule reads the recurring
// task as it is now: turning it on holds the open occurrences, turning it off frees them. Reopening and
// canceling are not affected. Today is pinned to 2026-10-20.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { executeRows } from '../src/lib/sql';
import { OWNER_ONLY_MESSAGE } from '../src/modules/tasks/access';
import { admin, createTestApp, resetDb, type Client } from './helpers';
import { createClient, office, PDF_BASE64, workspaceOf } from './task-helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp({ billingEnabled: true });
});
afterAll(async () => {
  delete process.env.EFFINANCE_NOW;
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  process.env.EFFINANCE_NOW = '2026-10-20T15:00:00Z';
});

const MESSAGE = 'Anexe um documento para concluir esta tarefa.';

const das = (departmentId: string, assigneeId: string, extra: Record<string, unknown> = {}) => ({
  name: 'DAS',
  departmentId,
  assigneeId,
  dueDay: 20,
  nonBusinessDayRule: 'anticipate',
  regimes: ['simples_nacional'],
  ...extra,
});

async function octoberOccurrences(ws: string, recurringId: string): Promise<string[]> {
  const found = await executeRows<{ id: string }>(
    admin(),
    sql`select id from tasks where workspace_id = ${ws} and recurring_task_id = ${recurringId} and competence = '2026-10' order by id`,
  );
  return found.map((r) => r.id);
}

const conclude = (c: Client, id: string) => c.patch(`/tasks/${id}/status`, { status: 'done' });
const attach = (c: Client, id: string) =>
  c.post(`/tasks/${id}/attachments`, { fileName: 'guia.pdf', contentType: 'application/pdf', content: PDF_BASE64 });

describe('recurring task: attachment required to conclude', () => {
  it('only the owner turns the switch on or off; the others still edit the rest', async () => {
    const { ana, bruno, fiscal } = await office(app);
    const ws = await workspaceOf(ana);
    await createClient(ana, { tradeName: 'Padaria' });

    // Default off; the editor creates without it but cannot create with it.
    const plain = await bruno.post('/tasks/recurring', das(fiscal, ana.userId, { name: 'DCTFWeb' }));
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    expect(plain.body.requireAttachment).toBe(false);
    expect(await bruno.post('/tasks/recurring', das(fiscal, ana.userId, { requireAttachment: true }))).toMatchObject({
      status: 403,
      body: { message: OWNER_ONLY_MESSAGE },
    });

    const created = await ana.post('/tasks/recurring', das(fiscal, ana.userId, { requireAttachment: true }));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.requireAttachment).toBe(true);
    const id = created.body.id as string;
    expect((await ana.get(`/tasks/recurring/${id}`)).body.requireAttachment).toBe(true);

    // The editor: turning it off is refused; the same value, or none (older forms), edits the rest.
    expect(await bruno.put(`/tasks/recurring/${id}`, das(fiscal, ana.userId, { requireAttachment: false }))).toMatchObject({
      status: 403,
      body: { message: OWNER_ONLY_MESSAGE },
    });
    const renamed = await bruno.put(`/tasks/recurring/${id}`, das(fiscal, ana.userId, { name: 'DAS mensal', requireAttachment: true }));
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body).toMatchObject({ name: 'DAS mensal', requireAttachment: true });
    const omitted = await bruno.put(`/tasks/recurring/${id}`, das(fiscal, ana.userId, { name: 'DAS do Simples' }));
    expect(omitted.status, JSON.stringify(omitted.body)).toBe(200);
    expect(omitted.body).toMatchObject({ name: 'DAS do Simples', requireAttachment: true });
    // Nor turn it on in another one.
    expect((await bruno.put(`/tasks/recurring/${plain.body.id}`, das(fiscal, ana.userId, { name: 'DCTFWeb', requireAttachment: true }))).status).toBe(403);

    // The owner turns it off and on again; each change goes to the audit trail (ids and the value only).
    const off = await ana.put(`/tasks/recurring/${id}`, das(fiscal, ana.userId, { name: 'DAS do Simples', requireAttachment: false }));
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.requireAttachment).toBe(false);
    expect((await ana.put(`/tasks/recurring/${id}`, das(fiscal, ana.userId, { name: 'DAS do Simples', requireAttachment: true }))).body.requireAttachment).toBe(true);
    const trail = await executeRows<{ user_id: string; entity_id: string; metadata: { requireAttachment: boolean } }>(
      admin(),
      sql`select user_id, entity_id, metadata from audit_logs
           where workspace_id = ${ws} and action = 'recurring_task.attachment_rule_changed' order by created_at, id`,
    );
    expect(trail.map((t) => [t.entity_id, t.metadata.requireAttachment])).toEqual([
      [id, true],
      [id, false],
      [id, true],
    ]);
    expect(trail.every((t) => t.user_id === ana.userId)).toBe(true);
  });

  it('an occurrence concludes only with an attachment, for everyone; turning it off frees the open ones', async () => {
    const { ana, bruno, carla, fiscal } = await office(app);
    const ws = await workspaceOf(ana);
    await createClient(ana, { tradeName: 'Padaria' });
    await createClient(ana, { tradeName: 'Clínica' });
    await createClient(ana, { tradeName: 'Oficina' });
    // Created off: its October occurrences exist before the switch is turned on (the rule reads it now).
    const created = await ana.post('/tasks/recurring', das(fiscal, carla.userId));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id as string;
    const [first, second, third] = await octoberOccurrences(ws, id);
    expect((await carla.get(`/tasks/${first}`)).body.requiresAttachment).toBe(false);

    expect((await ana.put(`/tasks/recurring/${id}`, das(fiscal, carla.userId, { requireAttachment: true }))).status).toBe(200);
    const detail = await carla.get(`/tasks/${first}`);
    expect(detail.body).toMatchObject({ requiresAttachment: true, attachmentCount: 0 });

    // Without an attachment: refused for the responsible, a colleague and the owner alike.
    for (const who of [carla, bruno, ana]) expect(await conclude(who, first!)).toMatchObject({ status: 422, body: { message: MESSAGE } });
    // Other changes of situation are not held.
    expect((await carla.patch(`/tasks/${first}/status`, { status: 'in_progress' })).status).toBe(200);
    expect((await carla.patch(`/tasks/${third}/status`, { status: 'canceled' })).status).toBe(200);

    // With one: concludes (and reopening is not held either).
    expect((await attach(carla, first!)).status).toBe(201);
    const done = await conclude(carla, first!);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.task).toMatchObject({ status: 'done', requiresAttachment: true, attachmentCount: 1 });

    // The batch ("Concluir" on several) sends the same request per task: each one is checked.
    expect((await attach(carla, third!)).status).toBe(201);
    expect((await carla.patch(`/tasks/${third}/status`, { status: 'todo' })).status).toBe(200);
    const batch = await Promise.all([second!, third!].map((t) => conclude(carla, t)));
    expect(batch.map((r) => r.status)).toEqual([422, 200]);

    // The owner turns it off: the open occurrence without an attachment concludes.
    expect((await ana.put(`/tasks/recurring/${id}`, das(fiscal, carla.userId, { requireAttachment: false }))).status).toBe(200);
    expect((await carla.get(`/tasks/${second}`)).body.requiresAttachment).toBe(false);
    expect((await conclude(carla, second!)).status).toBe(200);
  });

  it('standalone tasks never require an attachment', async () => {
    const { ana, fiscal } = await office(app);
    const task = await ana.post('/tasks', { title: 'Conferir extrato', assigneeId: ana.userId, departmentId: fiscal });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    expect(task.body.requiresAttachment).toBe(false);
    expect((await conclude(ana, task.body.id)).status).toBe(200);
  });
});
