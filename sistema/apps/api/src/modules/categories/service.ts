import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type {
  Category,
  CategoryType,
  CategoryWithChildren,
  categoryInputSchema,
  categoryUpdateSchema,
  WorkspaceKind,
} from '@effinance/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../db/client';
import { categories, recurrences, transactions, type CategoryRow } from '../../db/schema';
import { ConflictError, ValidationError } from '../../lib/errors';
import { getCategoryOrThrow } from '../common/ownership';
import { BUSINESS_CATEGORIES, DEFAULT_CATEGORIES } from './defaults';

type CategoryInput = z.output<typeof categoryInputSchema>;
type CategoryUpdate = z.output<typeof categoryUpdateSchema>;

export function toCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    icon: row.icon,
    color: row.color,
    parentId: row.parentId,
    archived: row.archived,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listCategories(
  db: DbExecutor,
  workspaceId: string,
  opts: { type?: CategoryType; includeArchived?: boolean },
): Promise<CategoryWithChildren[]> {
  const rows = await db
    .select()
    .from(categories)
    .where(
      and(
        eq(categories.workspaceId, workspaceId),
        opts.type ? eq(categories.type, opts.type) : undefined,
        opts.includeArchived ? undefined : eq(categories.archived, false),
      ),
    )
    .orderBy(asc(categories.name));

  const parents = rows.filter((r) => !r.parentId);
  return parents.map((p) => ({
    ...toCategory(p),
    subcategories: rows.filter((c) => c.parentId === p.id).map(toCategory),
  }));
}

export async function createCategory(db: DbExecutor, workspaceId: string, input: CategoryInput): Promise<Category> {
  let type = input.type;
  if (input.parentId) {
    const parent = await getCategoryOrThrow(db, workspaceId, input.parentId);
    if (parent.parentId) throw new ValidationError('Subcategorias não podem ter subcategorias');
    // A subcategory always shares the parent's type.
    type = parent.type;
  }
  const [row] = await db
    .insert(categories)
    .values({ workspaceId, ...input, type })
    .returning();
  return toCategory(row!);
}

export async function updateCategory(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: CategoryUpdate,
): Promise<Category> {
  const current = await getCategoryOrThrow(db, workspaceId, id);
  const { parentId, ...fields } = input;
  if (parentId !== undefined && parentId !== current.parentId) {
    // Move a subcategory to another main category (owner, 02/12/2026): same type, never under itself
    // or under another subcategory; its entries and recurring series follow the new main category.
    if (!current.parentId) throw new ValidationError('Só subcategorias podem ser movidas para outra categoria');
    const parent = await getCategoryOrThrow(db, workspaceId, parentId);
    if (parent.parentId) throw new ValidationError('Escolha uma categoria principal');
    if (parent.type !== current.type) throw new ValidationError('A categoria principal precisa ser do mesmo tipo (receita ou despesa)');
    await db
      .update(transactions)
      .set({ categoryId: parent.id })
      .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.subcategoryId, id)));
    await db
      .update(recurrences)
      .set({ template: sql`jsonb_set(${recurrences.template}, '{categoryId}', to_jsonb(${parent.id}::text))` })
      .where(and(eq(recurrences.workspaceId, workspaceId), sql`${recurrences.template}->>'subcategoryId' = ${id}`));
    const [row] = await db
      .update(categories)
      .set({ ...fields, parentId: parent.id })
      .where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, id)))
      .returning();
    return toCategory(row!);
  }
  const [row] = await db.update(categories).set(fields).where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, id))).returning();
  return toCategory(row!);
}

export async function deleteCategory(db: DbExecutor, workspaceId: string, id: string): Promise<void> {
  const current = await getCategoryOrThrow(db, workspaceId, id);
  if (current.parentId) {
    // A subcategory (owner, 02/12/2026): its entries and series stay in the main category.
    await db
      .update(transactions)
      .set({ subcategoryId: null })
      .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.subcategoryId, id)));
    await db
      .update(recurrences)
      .set({ template: sql`jsonb_set(${recurrences.template}, '{subcategoryId}', 'null'::jsonb)` })
      .where(and(eq(recurrences.workspaceId, workspaceId), sql`${recurrences.template}->>'subcategoryId' = ${id}`));
    await db.delete(categories).where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, id)));
    return;
  }
  const children = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.workspaceId, workspaceId), eq(categories.parentId, id)));
  const ids = [id, ...children.map((c) => c.id)];
  const [used] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(or(inArray(transactions.categoryId, ids), inArray(transactions.subcategoryId, ids)))
    .limit(1);
  if (used) {
    throw new ConflictError('Esta categoria possui lançamentos. Arquive-a em vez de excluir.');
  }
  await db.delete(categories).where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, id)));
}

/** Creates the default category tree for a new workspace: business categories for companies. */
export async function seedDefaultCategories(db: DbExecutor, workspaceId: string, kind: WorkspaceKind = 'personal'): Promise<void> {
  for (const def of kind === 'business' ? BUSINESS_CATEGORIES : DEFAULT_CATEGORIES) {
    const [parent] = await db
      .insert(categories)
      .values({ workspaceId, name: def.name, type: def.type, icon: def.icon, color: def.color })
      .returning({ id: categories.id });
    if (def.subcategories?.length) {
      await db.insert(categories).values(
        def.subcategories.map((s) => ({
          workspaceId,
          parentId: parent!.id,
          name: s.name,
          type: def.type,
          icon: s.icon,
          color: def.color,
        })),
      );
    }
  }
}

export async function hasCategories(db: DbExecutor, workspaceId: string) {
  const [row] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.workspaceId, workspaceId), isNull(categories.parentId)))
    .limit(1);
  return !!row;
}

const normalizeName = (name: string) => name.trim().toLocaleLowerCase('pt-BR');

/**
 * A category and some of its subcategories, found by name (any case; an active one first) and created
 * when missing with the icon and color of the defaults. For flows that book into fixed categories
 * ("Gerar honorários", discounts granted). Creating runs one request at a time per workspace
 * (transaction-scoped advisory lock, re-read after it), so concurrent requests never duplicate them.
 */
export async function ensureCategoryPath<const S extends readonly string[]>(
  db: DbExecutor,
  workspaceId: string,
  type: CategoryType,
  name: string,
  subcategories: S,
): Promise<{ categoryId: string; subcategories: Record<S[number], string> }> {
  const read = () =>
    db
      .select()
      .from(categories)
      .where(and(eq(categories.workspaceId, workspaceId), eq(categories.type, type)));
  const find = (list: CategoryRow[], wanted: string) =>
    list
      .filter((r) => normalizeName(r.name) === normalizeName(wanted))
      .sort((a, b) => Number(a.archived) - Number(b.archived))[0];
  const resolve = (rows: CategoryRow[]) => {
    const parent = find(
      rows.filter((r) => !r.parentId),
      name,
    );
    const children = parent ? rows.filter((r) => r.parentId === parent.id) : [];
    return { parent, subs: subcategories.map((sub) => find(children, sub)) };
  };
  const result = (parent: CategoryRow, subs: (CategoryRow | undefined)[]) => ({
    categoryId: parent.id,
    subcategories: Object.fromEntries(subcategories.map((sub, i) => [sub, subs[i]!.id])) as Record<S[number], string>,
  });

  let found = resolve(await read());
  if (found.parent && found.subs.every(Boolean)) return result(found.parent, found.subs);
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`categories:${workspaceId}`}, 0))`);
  found = resolve(await read());

  const defaults = [...BUSINESS_CATEGORIES, ...DEFAULT_CATEGORIES].find((c) => c.type === type && c.name === name);
  let parent = found.parent;
  if (!parent) {
    [parent] = await db
      .insert(categories)
      .values({ workspaceId, name, type, icon: defaults?.icon ?? 'tag', color: defaults?.color ?? '#64748B' })
      .returning();
  }
  const subs = [...found.subs];
  for (const [i, sub] of subcategories.entries()) {
    if (subs[i]) continue;
    [subs[i]] = await db
      .insert(categories)
      .values({
        workspaceId,
        parentId: parent!.id,
        name: sub,
        type,
        icon: defaults?.subcategories?.find((s) => s.name === sub)?.icon ?? parent!.icon,
        color: parent!.color,
      })
      .returning();
  }
  return result(parent!, subs);
}
