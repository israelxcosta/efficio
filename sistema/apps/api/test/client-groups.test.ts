// Grupos de empresas (owner, 14/12/2026): cadastro, recorrentes por grupo e o banco (0045).

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { admin, createTestApp, resetDb } from './helpers';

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
