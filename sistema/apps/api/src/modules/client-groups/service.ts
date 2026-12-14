// Groups of companies (owner, 14/12/2026; migration 0045): a name and its clients, under Cadastros. A
// recurring task targets groups like tax regimes (`recurring_task_groups`), resolved at every generation
// (tasks/generation.ts `loadDefs`). Changing the members re-syncs the recurring tasks of the group, the same
// path a regime change takes: "A fazer" occurrences from the current competence on follow; in progress and
// concluded never change. A group targeted by a recurring task not ended cannot be deleted (409).

import { and, asc, count, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { monthKey, type ClientGroup, type clientGroupInputSchema, type ClientGroupListResponse } from '@effinance/shared';
import type { z } from 'zod';
import { clientGroupMembers, clientGroups, contacts, recurringTaskGroups, recurringTasks } from '../../db/schema';
import { groupBy } from '../../lib/collections';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { inChunks } from '../../lib/sql';
import type { TaskContext } from '../tasks/access';
import { syncOpenOccurrences } from '../tasks/generation';

type Input = z.output<typeof clientGroupInputSchema>;

const NAME_TAKEN = 'Já existe um grupo com esse nome';

/** Recurring tasks of the office not ended before the current competence. */
const notEnded = (today: string) => or(isNull(recurringTasks.endCompetence), gte(recurringTasks.endCompetence, monthKey(today)));

export async function listGroups(ctx: TaskContext): Promise<ClientGroupListResponse> {
  const [rows, members, uses] = await Promise.all([
    ctx.db
      .select({ id: clientGroups.id, name: clientGroups.name })
      .from(clientGroups)
      .where(eq(clientGroups.workspaceId, ctx.workspaceId))
      .orderBy(sql`lower(${clientGroups.name})`, asc(clientGroups.id)),
    ctx.db
      .select({ groupId: clientGroupMembers.groupId, clientId: clientGroupMembers.clientId })
      .from(clientGroupMembers)
      .where(eq(clientGroupMembers.workspaceId, ctx.workspaceId)),
    ctx.db
      .select({ groupId: recurringTaskGroups.groupId, n: count() })
      .from(recurringTaskGroups)
      .innerJoin(
        recurringTasks,
        and(eq(recurringTasks.workspaceId, recurringTaskGroups.workspaceId), eq(recurringTasks.id, recurringTaskGroups.recurringTaskId)),
      )
      .where(and(eq(recurringTaskGroups.workspaceId, ctx.workspaceId), notEnded(ctx.today)))
      .groupBy(recurringTaskGroups.groupId),
  ]);
  const byGroup = groupBy(members, (m) => m.groupId);
  const used = new Map(uses.map((u) => [u.groupId, Number(u.n)]));
  return {
    data: rows.map((g) => {
      const clientIds = (byGroup.get(g.id) ?? []).map((m) => m.clientId);
      return { id: g.id, name: g.name, clientIds, clientCount: clientIds.length, recurringCount: used.get(g.id) ?? 0 };
    }),
  };
}

async function getGroup(ctx: TaskContext, id: string): Promise<ClientGroup> {
  const group = (await listGroups(ctx)).data.find((g) => g.id === id);
  if (!group) throw new NotFoundError('Grupo não encontrado');
  return group;
}

/** Every id is a client of the office (404 otherwise, before anything is written). */
async function assertClients(ctx: TaskContext, clientIds: string[]): Promise<void> {
  let found = 0;
  for (const chunk of inChunks(clientIds, 1000)) {
    const [row] = await ctx.db
      .select({ n: count() })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, ctx.workspaceId), eq(contacts.kind, 'client'), inArray(contacts.id, chunk)));
    found += Number(row?.n ?? 0);
  }
  if (found !== clientIds.length) throw new NotFoundError('Cliente não encontrado');
}

function isNameTaken(error: unknown): boolean {
  const e = (error as { cause?: unknown })?.cause ?? error;
  const pg = e as { code?: string; constraint_name?: string; constraint?: string };
  return pg?.code === '23505' && (pg.constraint_name ?? pg.constraint) === 'client_groups_name_uq';
}

async function nameFree(ctx: TaskContext, name: string, exceptId?: string): Promise<void> {
  const [taken] = await ctx.db
    .select({ id: clientGroups.id })
    .from(clientGroups)
    .where(and(eq(clientGroups.workspaceId, ctx.workspaceId), sql`lower(${clientGroups.name}) = lower(${name})`))
    .limit(1);
  if (taken && taken.id !== exceptId) throw new ConflictError(NAME_TAKEN);
}

async function replaceMembers(ctx: TaskContext, groupId: string, clientIds: string[]): Promise<void> {
  await ctx.db
    .delete(clientGroupMembers)
    .where(and(eq(clientGroupMembers.workspaceId, ctx.workspaceId), eq(clientGroupMembers.groupId, groupId)));
  for (const chunk of inChunks(clientIds, 1000)) {
    await ctx.db.insert(clientGroupMembers).values(chunk.map((clientId) => ({ workspaceId: ctx.workspaceId, groupId, clientId })));
  }
}

/** The recurring tasks of the group follow its members (as a regime change does). */
export async function resyncGroup(ctx: TaskContext, groupId: string): Promise<void> {
  const links = await ctx.db
    .select({ id: recurringTaskGroups.recurringTaskId })
    .from(recurringTaskGroups)
    .where(and(eq(recurringTaskGroups.workspaceId, ctx.workspaceId), eq(recurringTaskGroups.groupId, groupId)));
  for (const { id } of links) await syncOpenOccurrences(ctx, id);
}

export async function createGroup(ctx: TaskContext, input: Input): Promise<ClientGroup> {
  await assertClients(ctx, input.clientIds);
  await nameFree(ctx, input.name);
  let id: string;
  try {
    const [row] = await ctx.db
      .insert(clientGroups)
      .values({ workspaceId: ctx.workspaceId, name: input.name })
      .returning({ id: clientGroups.id });
    id = row!.id;
  } catch (error) {
    if (isNameTaken(error)) throw new ConflictError(NAME_TAKEN);
    throw error;
  }
  await replaceMembers(ctx, id, input.clientIds);
  return getGroup(ctx, id);
}

export async function updateGroup(ctx: TaskContext, id: string, input: Input): Promise<ClientGroup> {
  const current = await getGroup(ctx, id);
  await assertClients(ctx, input.clientIds);
  await nameFree(ctx, input.name, id);
  try {
    await ctx.db
      .update(clientGroups)
      .set({ name: input.name, updatedAt: new Date() })
      .where(and(eq(clientGroups.workspaceId, ctx.workspaceId), eq(clientGroups.id, id)));
  } catch (error) {
    if (isNameTaken(error)) throw new ConflictError(NAME_TAKEN);
    throw error;
  }
  const before = new Set(current.clientIds);
  const changed = before.size !== input.clientIds.length || input.clientIds.some((c) => !before.has(c));
  if (changed) {
    await replaceMembers(ctx, id, input.clientIds);
    await resyncGroup(ctx, id);
  }
  return getGroup(ctx, id);
}

export async function deleteGroup(ctx: TaskContext, id: string): Promise<void> {
  await getGroup(ctx, id);
  const [used] = await ctx.db
    .select({ n: count() })
    .from(recurringTaskGroups)
    .innerJoin(
      recurringTasks,
      and(eq(recurringTasks.workspaceId, recurringTaskGroups.workspaceId), eq(recurringTasks.id, recurringTaskGroups.recurringTaskId)),
    )
    .where(and(eq(recurringTaskGroups.workspaceId, ctx.workspaceId), eq(recurringTaskGroups.groupId, id), notEnded(ctx.today)));
  const n = Number(used?.n ?? 0);
  if (n > 0) throw new ConflictError('Este grupo está em tarefas recorrentes: tire-o delas antes de excluir.', { recurringTasks: n });
  // The links of ended recurring tasks go with it (cascade); their history stays.
  await ctx.db.delete(clientGroups).where(and(eq(clientGroups.workspaceId, ctx.workspaceId), eq(clientGroups.id, id)));
}
