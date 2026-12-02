// Permissions per person (spec §13.10, phase 3): the role gives the defaults — exactly the behavior of
// phases 1 and 2 — and the adjustments of a member turn keys on or off, checked by the API on each
// operation. Nobody grants what they do not have, nobody adjusts the owner or themselves, and every
// change is audited (who, when, from, to). Today is pinned to 2026-10-20 (vitest.config.ts).

import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isOwnerOnlyPermission, PERMISSION_KEYS, rolePermissions } from '@effinance/shared';
import type { App } from '../src/app';
import { auditLogs } from '../src/db/schema';
import { FINANCE_FORBIDDEN_MESSAGE } from '../src/lib/finance-access';
import { PERMISSION_FORBIDDEN_MESSAGES } from '../src/lib/permissions';
import { TASK_ADMIN_MESSAGE } from '../src/modules/tasks/access';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { createClient, member, office } from './task-helpers';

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

const put = (c: Client, userId: string, body: unknown) => c.put(`/workspaces/current/members/${userId}/permissions`, body);

async function lastAudit(action: string, entityId: string) {
  const rows = await admin()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId)));
  return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
}

describe('permissions: defaults are the behavior of phases 1 and 2', () => {
  it('the session, the task options and the members list carry them', async () => {
    const { ana, bruno, carla } = await office(app);
    for (const [c, role] of [
      [ana, 'owner'],
      [bruno, 'editor'],
      [carla, 'viewer'],
    ] as const) {
      const me = await c.get('/auth/me');
      expect(me.body.workspace.permissions).toEqual(rolePermissions(role));
      // Each workspace of the list carries the permissions of the user in it (guests own a company too).
      const listed = me.body.workspaces.find((w: { id: string }) => w.id === me.body.workspace.id);
      expect(listed.permissions).toEqual(rolePermissions(role));
      for (const w of me.body.workspaces) expect(w.permissions).toEqual(rolePermissions(w.role));
      const options = await c.get('/tasks/options');
      expect(options.body.me.permissions).toEqual(rolePermissions(role));
      expect(options.body.members.every((m: { permissionOverrides: object }) => Object.keys(m.permissionOverrides).length === 0)).toBe(true);
    }
    const members = await carla.get('/workspaces/current/members');
    expect(members.status).toBe(200);
    expect(members.body.map((m: { permissionOverrides: object; photoUpdatedAt: null }) => [m.permissionOverrides, m.photoUpdatedAt])).toEqual([
      [{}, null],
      [{}, null],
      [{}, null],
    ]);
    // Only who manages members reads the adjustments sheet (by default the owner).
    expect((await bruno.get(`/workspaces/current/members/${carla.userId}/permissions`)).status).toBe(403);
    expect((await carla.get(`/workspaces/current/members/${bruno.userId}/permissions`)).status).toBe(403);
    const sheet = await ana.get(`/workspaces/current/members/${carla.userId}/permissions`);
    expect(sheet.body).toMatchObject({
      userId: carla.userId,
      role: 'viewer',
      overrides: {},
      defaults: rolePermissions('viewer'),
      effective: rolePermissions('viewer'),
      editable: true,
      // The owner's keys (office, deleteTasks, members) are never granted.
      grantable: PERMISSION_KEYS.filter((k) => !isOwnerOnlyPermission(k)),
    });
    const own = await ana.get(`/workspaces/current/members/${ana.userId}/permissions`);
    expect(own.body).toMatchObject({ role: 'owner', editable: false, grantable: [] });
  });
});

describe('permissions: adjustments change what the API accepts', () => {
  it('a collaborator with `finance` uses the finances; an administrator without it does not', async () => {
    const { ana, bruno, carla } = await office(app);
    expect((await carla.get('/accounts')).status).toBe(403);

    const granted = await put(ana, carla.userId, { overrides: { finance: true, unknownKey: true, registry: 'yes' } });
    expect(granted.status).toBe(200);
    expect(granted.body).toMatchObject({ role: 'viewer', overrides: { finance: true } });
    expect(granted.body.effective.finance).toBe(true);
    expect((await carla.get('/accounts')).status).toBe(200);
    expect((await carla.post('/accounts', { name: 'Conta da Carla', type: 'checking' })).status).toBe(201);
    expect((await carla.get('/auth/me')).body.workspace.permissions.finance).toBe(true);
    const fees = await createClient(ana);
    expect((await carla.get(`/clients/${fees}/fees`)).status).toBe(200);

    expect((await put(ana, bruno.userId, { overrides: { finance: false } })).status).toBe(200);
    const refused = await bruno.get('/accounts');
    expect(refused).toMatchObject({ status: 403, body: { message: FINANCE_FORBIDDEN_MESSAGE } });
    // Clients stay visible, without fees; writing them is finance.
    const client = await bruno.get(`/clients/${fees}`);
    expect(client.status).toBe(200);
    expect(client.body.currentFee).toBeNull();
    expect((await bruno.put(`/clients/${fees}`, {})).status).toBe(403);

    // Every change is audited: who, from, to.
    const entry = await lastAudit('member.permissions_changed', bruno.userId);
    expect(entry).toMatchObject({ userId: ana.userId, entity: 'user' });
    expect(entry!.metadata).toMatchObject({ role: { from: 'editor', to: 'editor' }, changes: { finance: { from: true, to: false } } });
    const list = await ana.get('/workspaces/current/members');
    expect(list.body.find((m: { userId: string }) => m.userId === bruno.userId).permissionOverrides).toEqual({ finance: false });
  });

  it('registry, deleteRegistry and deleteTasks are checked per route; page keys guard their own data', async () => {
    const { ana, carla, fiscal } = await office(app);
    expect((await carla.post('/tasks/categories', { name: 'Certidões de teste' })).status).toBe(403);
    expect((await put(ana, carla.userId, { overrides: { registry: true, 'page.reports': false } })).status).toBe(200);
    const category = await carla.post('/tasks/categories', { name: 'Certidões de teste' });
    expect(category.status).toBe(201);
    const refused = await carla.del(`/tasks/categories/${category.body.id}`);
    expect(refused).toMatchObject({ status: 403, body: { message: TASK_ADMIN_MESSAGE } });
    // The department picker of the home page goes with `registry`.
    expect((await carla.get('/tasks/home?departmentId=all')).status).toBe(200);
    // Threat model T4: where the data exists only for the page (task reports, their CSV, the monthly
    // audit) the API checks the page key too; the other page keys only hide (their data feeds pickers).
    expect((await carla.get('/tasks/reports?from=2026-10-01&to=2026-10-31')).status).toBe(403);
    expect((await carla.get('/tasks/reports/export.csv?from=2026-10-01&to=2026-10-31')).status).toBe(403);
    expect((await carla.get('/tasks/audit?competence=2026-10')).status).toBe(200);

    const task = await ana.post('/tasks', { title: 'Balancete', assigneeId: ana.userId, departmentId: fiscal });
    const comment = await ana.post(`/tasks/${task.body.id}/comments`, { text: 'Comentário da Ana' });
    expect((await carla.del(`/tasks/${task.body.id}/comments/${comment.body.id}`)).status).toBe(403);
    expect((await carla.del(`/tasks/${task.body.id}`)).status).toBe(403);
    // `deleteTasks` is the owner's alone (02/12/2026): the adjustment is dropped.
    const adjusted = await put(ana, carla.userId, { overrides: { registry: true, deleteRegistry: true, deleteTasks: true } });
    expect(adjusted.status).toBe(200);
    expect(adjusted.body.effective).toMatchObject({ deleteRegistry: true, deleteTasks: false });
    expect((await carla.get(`/tasks/${task.body.id}`)).body.comments[0].canDelete).toBe(false);
    expect((await carla.del(`/tasks/${task.body.id}/comments/${comment.body.id}`)).status).toBe(403);
    expect((await carla.del(`/tasks/categories/${category.body.id}`)).status).toBe(204);
    expect(await carla.del(`/tasks/${task.body.id}`)).toMatchObject({ status: 403, body: { message: PERMISSION_FORBIDDEN_MESSAGES.deleteTasks } });
    expect((await ana.del(`/tasks/${task.body.id}/comments/${comment.body.id}`)).status).toBe(204);
    expect((await ana.del(`/tasks/${task.body.id}`)).status).toBe(204);
  });

  it('reopenOthers: who may reopen an occurrence someone else concluded', async () => {
    process.env.EFFINANCE_NOW = '2026-10-20T15:00:00Z';
    try {
      const { ana, bruno, carla, fiscal } = await office(app);
      const client = await createClient(ana, { tradeName: 'Padaria' });
      expect((await ana.post('/tasks/recurring', { name: 'DAS', departmentId: fiscal, assigneeId: carla.userId, dueDay: 20, clientIds: [client] })).status).toBe(201);
      const cell = (await ana.get('/tasks/audit?competence=2026-10')).body.cells[0];
      expect((await ana.patch(`/tasks/${cell.taskId}/status`, { status: 'done' })).status).toBe(200);
      process.env.EFFINANCE_NOW = '2026-10-20T17:00:00Z';
      // Default: the responsible (Carla) cannot reopen what the owner concluded.
      expect((await carla.get(`/tasks/${cell.taskId}`)).body.canReopen).toBe(false);
      expect((await carla.patch(`/tasks/${cell.taskId}/status`, { status: 'todo', reason: 'Errado' })).status).toBe(403);
      // Carla's task is not Bruno's: even with `reopenOthers`, only the owner changes someone else's task.
      expect((await bruno.get(`/tasks/${cell.taskId}`)).body.canReopen).toBe(false);
      expect((await bruno.patch(`/tasks/${cell.taskId}/status`, { status: 'todo', reason: 'Errado' })).status).toBe(403);
      // Adjusted: the responsible can.
      expect((await put(ana, carla.userId, { overrides: { reopenOthers: true } })).status).toBe(200);
      expect((await carla.get(`/tasks/${cell.taskId}`)).body.canReopen).toBe(true);
      expect((await carla.patch(`/tasks/${cell.taskId}/status`, { status: 'todo', reason: 'Guia errada' })).status).toBe(200);
    } finally {
      delete process.env.EFFINANCE_NOW;
    }
  });

  it('a change takes effect on the next request; a role change keeps the adjustments', async () => {
    const { ana, carla } = await office(app);
    const range = 'from=2026-10-01&to=2026-10-31';
    expect((await put(ana, carla.userId, { overrides: { 'page.reports': false } })).status).toBe(200);
    expect((await carla.get(`/tasks/reports?${range}`)).status).toBe(403);
    expect((await ana.patch(`/workspaces/current/members/${carla.userId}`, { role: 'editor' })).status).toBe(200);
    const after = (await ana.get(`/workspaces/current/members/${carla.userId}/permissions`)).body;
    expect(after).toMatchObject({ role: 'editor', overrides: { 'page.reports': false } });
    expect(after.effective.finance).toBe(true);
    const roleAudit = await lastAudit('member.role_changed', carla.userId);
    expect(roleAudit!.metadata).toMatchObject({ role: 'editor', from: 'viewer', changes: { finance: { from: false, to: true } } });
    // Going back to the defaults removes the adjustments.
    expect((await put(ana, carla.userId, { role: 'viewer', overrides: {} })).body).toMatchObject({ role: 'viewer', overrides: {} });
    expect((await carla.get(`/tasks/reports?${range}`)).status).toBe(200);
  });
});

describe('permissions: only the owner manages members (02/12/2026)', () => {
  it('`members` is never granted: the adjustment is dropped and every member route answers 403 to anyone else', async () => {
    const { ana, bruno, carla } = await office(app);
    const granted = await put(ana, bruno.userId, { overrides: { members: true, finance: false } });
    expect(granted.status).toBe(200);
    expect(granted.body.effective.members).toBe(false);
    expect(granted.body.overrides).toEqual({ finance: false });

    expect((await put(bruno, carla.userId, { overrides: { registry: true } })).status).toBe(403);
    expect((await bruno.patch(`/workspaces/current/members/${carla.userId}`, { role: 'editor' })).status).toBe(403);
    expect((await bruno.post('/workspaces/current/invites', { email: `x-${randomUUID()}@teste.com`, role: 'viewer' })).status).toBe(403);
    expect((await bruno.del(`/workspaces/current/members/${carla.userId}`)).status).toBe(403);
    expect((await bruno.get('/workspaces/current/invites')).status).toBe(403);
  });

  it('the owner includes a Sócio with chosen modules; the access comes with the membership on accept', async () => {
    const { ana } = await office(app);
    const email = `socio-${randomUUID()}@teste.com`;
    const invite = await ana.post('/workspaces/current/invites', { name: 'Marcos Lima', email, role: 'partner', overrides: { clientCredentials: false, members: true } });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    expect(invite.body).toMatchObject({ name: 'Marcos Lima', role: 'partner' });
    const guest = await registerUser(app, 'Marcos Lima', email);
    expect((await guest.post(`/invites/${invite.body.inviteUrl.split('/convite/')[1]}/accept`)).status).toBe(200);
    const perms = (await ana.get(`/workspaces/current/members/${guest.userId}/permissions`)).body;
    expect(perms).toMatchObject({ role: 'partner', overrides: { clientCredentials: false } });
    expect(perms.effective).toMatchObject({ finance: true, office: false, deleteTasks: false, clientCredentials: false, members: false });
  });

  it('the owner is never adjusted, nobody adjusts themselves, and other workspaces are not found', async () => {
    const { ana } = await office(app);
    expect((await put(ana, ana.userId, { overrides: {} })).status).toBe(422);
    const other = await registerUser(app, 'Outra Dona');
    const foreign = await put(other, ana.userId, { overrides: {} });
    expect([403, 404, 422]).toContain(foreign.status);
  });
});
