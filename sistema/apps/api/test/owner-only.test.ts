// Owner's request of 02/12/2026 (evening): what only the "usuário master" (the office's owner) changes or
// sees, with no key that would let anyone else do it — not a Sócio, not an Administrador, not an
// adjustment. Each `it` names the items of the request it covers.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ONBOARDING_DEFAULT_PARAMS } from '@effinance/shared';
import type { App } from '../src/app';
import { createTestApp, registerUser, resetDb, type Client } from './helpers';
import { member } from './task-helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
});

/** Owner Ana; Sócio Paulo, Administrador Bruno and collaborator Carla, each offered every key. */
async function team() {
  const ana = await registerUser(app, 'Ana Dona');
  const paulo = await member(app, ana, 'partner', 'Paulo Sócio');
  const bruno = await member(app, ana, 'editor', 'Bruno Administrador');
  const carla = await member(app, ana, 'viewer', 'Carla Colaboradora');
  for (const who of [paulo, bruno, carla]) {
    const res = await ana.put(`/workspaces/current/members/${who.userId}/permissions`, {
      overrides: { office: true, deleteTasks: true, members: true, registry: true },
    });
    expect(res.status).toBe(200);
    expect(res.body.effective).toMatchObject({ office: false, deleteTasks: false, members: false });
  }
  const fiscal = (await ana.post('/tasks/departments', { name: 'Fiscal', memberIds: [ana.userId, carla.userId] })).body.id as string;
  const pessoal = (await ana.post('/tasks/departments', { name: 'Pessoal', memberIds: [paulo.userId, bruno.userId] })).body.id as string;
  return { ana, paulo, bruno, carla, fiscal, pessoal, others: [paulo, bruno, carla] as Client[] };
}

const OFFICE = {
  name: 'Efficio Contabilidade',
  legalName: 'Efficio Contabilidade Ltda',
  document: '60.415.732/0001-74',
  zipCode: '13840-000',
  street: 'Rua das Palmeiras',
  number: '120',
  district: 'Centro',
  city: 'Mogi Guaçu',
  state: 'SP',
  responsibleName: 'Marina Costa',
  responsibleDocument: '987.654.321-00',
  pixKeyType: 'email',
  pixKey: 'financeiro@efficio.app',
};
const TEMPLATES = { emailSubject: 'Documentos', emailBody: 'Olá {cliente}', whatsappText: 'Oi {link}', signature: '' };

describe('owner only (02/12/2026)', () => {
  it('1, 2, 3 e 9: office registry, contract, onboarding and standard messages — read and write', async () => {
    const { ana, others } = await team();
    for (const who of others) {
      expect((await who.get('/office')).status).toBe(403);
      expect((await who.put('/office', OFFICE)).status).toBe(403);
      expect((await who.get('/office/contract-template')).status).toBe(403);
      expect((await who.put('/office/contract-template', { watermarkEnabled: false })).status).toBe(403);
      expect((await who.post('/office/contract-template/reset', {})).status).toBe(403);
      expect((await who.put('/onboarding/template', { params: ONBOARDING_DEFAULT_PARAMS, texts: {}, hidden: [] })).status).toBe(403);
      expect((await who.put('/deliveries/templates', TEMPLATES)).status).toBe(403);
      // The name and the logo of the office stay visible to everyone (the screens' header).
      expect((await who.get('/office/branding')).status).toBe(200);
    }
    expect((await ana.put('/office', OFFICE)).status).toBe(200);
    expect((await ana.put('/office/contract-template', { watermarkEnabled: false })).status).toBe(200);
    expect((await ana.put('/onboarding/template', { params: ONBOARDING_DEFAULT_PARAMS, texts: {}, hidden: [] })).status).toBe(200);
    expect((await ana.put('/deliveries/templates', TEMPLATES)).status).toBe(200);
  });

  it('4: the other people\'s data (role, permissions, photo, daily e-mail, removal)', async () => {
    const { ana, paulo, bruno, carla } = await team();
    for (const who of [paulo, bruno]) {
      expect((await who.patch(`/workspaces/current/members/${carla.userId}`, { role: 'editor' })).status).toBe(403);
      expect((await who.get(`/workspaces/current/members/${carla.userId}/permissions`)).status).toBe(403);
      expect((await who.put(`/workspaces/current/members/${carla.userId}/permissions`, { overrides: {} })).status).toBe(403);
      expect((await who.put(`/workspaces/current/members/${carla.userId}/daily-digest`, { dailyDigest: false })).status).toBe(403);
      expect((await who.del(`/workspaces/current/members/${carla.userId}/photo`)).status).toBe(403);
      expect((await who.del(`/workspaces/current/members/${carla.userId}`)).status).toBe(403);
    }
    expect((await ana.patch(`/workspaces/current/members/${carla.userId}`, { role: 'editor' })).status).toBe(200);
  });

  it('5: who is in each department — moving, adding or taking someone out; renaming stays with `registry`', async () => {
    const { ana, paulo, bruno, carla, fiscal, pessoal } = await team();
    for (const who of [paulo, bruno, carla]) {
      expect((await who.put(`/tasks/members/${carla.userId}/department`, { departmentId: pessoal })).status).toBe(403);
      expect((await who.put(`/tasks/members/${carla.userId}/department`, { departmentId: null })).status).toBe(403);
      expect((await who.put(`/tasks/departments/${fiscal}`, { name: 'Fiscal', memberIds: [ana.userId] })).status).toBe(403);
      expect((await who.put(`/tasks/departments/${pessoal}`, { name: 'Pessoal', memberIds: [paulo.userId, bruno.userId, carla.userId] })).status).toBe(403);
      expect((await who.post('/tasks/departments', { name: `Novo ${who.userId}`, memberIds: [carla.userId] })).status).toBe(403);
    }
    // Renaming (the same members, or none sent) is not moving anyone.
    expect((await bruno.put(`/tasks/departments/${fiscal}`, { name: 'Fiscal e tributos' })).status).toBe(200);
    expect((await bruno.put(`/tasks/departments/${fiscal}`, { name: 'Fiscal', memberIds: [carla.userId, ana.userId] })).status).toBe(200);
    expect((await bruno.post('/tasks/departments', { name: 'Societário', memberIds: [] })).status).toBe(201);
    const members = (await ana.get('/tasks/members')).body as { id: string; department: { id: string } | null }[];
    expect(members.find((m) => m.id === carla.userId)!.department!.id).toBe(fiscal);
    // The owner moves people.
    expect((await ana.put(`/tasks/members/${carla.userId}/department`, { departmentId: pessoal })).status).toBe(200);
    expect((await ana.put(`/tasks/departments/${fiscal}`, { name: 'Fiscal', memberIds: [ana.userId, carla.userId] })).status).toBe(200);
  });

  it('6: deleting tasks and processes, and other people\'s comments and attachments', async () => {
    const { ana, paulo, bruno, carla, fiscal } = await team();
    const own = await carla.post('/tasks', { title: 'Da Carla', assigneeId: carla.userId, departmentId: fiscal });
    expect(own.status).toBe(201);
    const comment = await ana.post(`/tasks/${own.body.id}/comments`, { text: 'Da dona' });
    const flow = await carla.post('/tasks/flows', { title: 'Abertura', steps: [{ title: 'Documentos', relativeDays: 1 }] });
    for (const who of [paulo, bruno, carla]) {
      expect((await who.del(`/tasks/${own.body.id}`)).status).toBe(403);
      expect((await who.del(`/tasks/flows/${flow.body.flow.id}`)).status).toBe(403);
      expect((await who.del(`/tasks/${own.body.id}/comments/${comment.body.id}`)).status).toBe(403);
    }
    expect((await carla.get(`/tasks/${own.body.id}`)).body.comments[0].canDelete).toBe(false);
    expect((await ana.del(`/tasks/flows/${flow.body.flow.id}`)).status).toBe(204);
    expect((await ana.del(`/tasks/${own.body.id}`)).status).toBe(204);
  });

  it('7: someone else\'s task — fields, situation, subtasks, reassigning; comments stay open to everyone', async () => {
    const { ana, paulo, bruno, carla, fiscal } = await team();
    const task = (await ana.post('/tasks', { title: 'Balancete', assigneeId: carla.userId, departmentId: fiscal })).body;
    const sub = (await carla.post(`/tasks/${task.id}/subtasks`, { title: 'Conciliar' })).body;
    for (const who of [paulo, bruno]) {
      expect((await who.get(`/tasks/${task.id}`)).body).toMatchObject({ canEdit: false, canReopen: false });
      expect((await who.patch(`/tasks/${task.id}`, { priority: 'high' })).status).toBe(403);
      expect((await who.patch(`/tasks/${task.id}`, { assigneeId: who.userId })).status).toBe(403);
      // Concluding is open to anyone since 18/12/2026 (tasks-conclude-others.test.ts); other changes are not.
      expect((await who.patch(`/tasks/${task.id}/status`, { status: 'canceled' })).status).toBe(403);
      expect((await who.post(`/tasks/${task.id}/subtasks`, { title: 'Outra' })).status).toBe(403);
      expect((await who.patch(`/tasks/${task.id}/subtasks/${sub.id}`, { done: true })).status).toBe(403);
      expect((await who.del(`/tasks/${task.id}/subtasks/${sub.id}`)).status).toBe(403);
      expect((await who.post(`/tasks/${task.id}/comments`, { text: 'Posso ajudar?' })).status).toBe(201);
    }
    // Theirs: the responsible and the author change it; the owner changes anyone's.
    expect((await carla.get(`/tasks/${task.id}`)).body.canEdit).toBe(true);
    expect((await carla.patch(`/tasks/${task.id}`, { priority: 'high' })).status).toBe(200);
    expect((await ana.patch(`/tasks/${task.id}/status`, { status: 'in_progress' })).status).toBe(200);
    const theirs = (await bruno.post('/tasks', { title: 'Do Bruno', assigneeId: bruno.userId })).body;
    expect((await ana.patch(`/tasks/${theirs.id}`, { assigneeId: carla.userId })).status).toBe(200);
    expect((await bruno.patch(`/tasks/${theirs.id}`, { priority: 'low' })).status).toBe(200);
  });

  it('8: every change of your own task stays in its history, subtasks included', async () => {
    const { carla, fiscal } = await team();
    const task = (await carla.post('/tasks', { title: 'Minha', assigneeId: carla.userId, departmentId: fiscal })).body;
    await carla.patch(`/tasks/${task.id}`, { priority: 'urgent', description: 'Pedir extrato' });
    const sub = (await carla.post(`/tasks/${task.id}/subtasks`, { title: 'Extrato' })).body;
    await carla.patch(`/tasks/${task.id}/subtasks/${sub.id}`, { done: true });
    await carla.del(`/tasks/${task.id}/subtasks/${sub.id}`);
    await carla.patch(`/tasks/${task.id}/status`, { status: 'done' });
    const history = (await carla.get(`/tasks/${task.id}/history`)).body.items as { kind: string; fields: string[]; actor: { id: string } | null }[];
    expect(history.map((h) => h.kind)).toEqual(['status', 'updated', 'created']);
    expect(history[1]!.fields.sort()).toEqual(['description', 'priority', 'subtasks']);
    expect(history.every((h) => h.actor?.id === carla.userId)).toBe(true);
  });
});
