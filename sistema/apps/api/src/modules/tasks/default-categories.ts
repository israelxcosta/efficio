// The standard task categories of an accounting office (owner, 02/12/2026): every office starts with them
// (created with the workspace, and by migration 0037 for the offices that existed) and edits or deletes
// them like any other. A name already taken (any case) is kept as it is.

import { TASK_CATEGORY_DEFAULTS } from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { taskCategories } from '../../db/schema';

export async function seedTaskCategories(db: DbExecutor, workspaceId: string): Promise<void> {
  await db
    .insert(taskCategories)
    .values(TASK_CATEGORY_DEFAULTS.map((d) => ({ workspaceId, name: d.name, icon: d.icon, color: d.color, isRework: d.isRework ?? false })))
    .onConflictDoNothing();
}
