# Grupos de empresas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Named groups of client companies that a recurring task can target, resolved at generation time exactly like tax regimes.

**Architecture:** Three new tenant tables (`client_groups`, `client_group_members`, `recurring_task_groups`). `loadDefs` loads each recurring task's groups and their members into `GenDef.groupMembers`; `appliesTo` adds them next to regimes and hand-picked clients, after the exceptions. Changing a group's members re-syncs the recurring tasks that use it (`syncOpenOccurrences`), the same path a regime change takes.

**Tech Stack:** Zod (packages/shared), Fastify 5 + Drizzle + PostgreSQL 16 RLS (apps/api), React 19 + TanStack Query (apps/web).

**Spec:** `docs/superpowers/specs/2026-12-14-grupos-de-empresas-design.md`

## Global Constraints

- Contract first: `packages/shared` changes before API and web.
- Every query filters `workspace_id`; new tables get ENABLE + FORCE RLS, `<table>_tenant_isolation` policy and `GRANT SELECT, INSERT, UPDATE, DELETE … TO effinance_app` (copy the block of `apps/api/drizzle/0042_service_billing.sql`). Migration is re-runnable (`IF NOT EXISTS`, `DROP POLICY IF EXISTS`) and runs on PGlite (demo).
- Read: every member. Write: permission `registry` (same as unions/recurring registry).
- Group name: trimmed, 1–100 chars, unique per office ignoring case (`lower(name)` unique index); message `Já existe um grupo com esse nome`.
- Members: up to 5000 client ids; only `kind='client'` contacts of the office (FK with generated `client_kind`, like `union_clients`).
- Recurring rule: "Escolha ao menos um regime, grupo ou cliente" (replaces "regime ou cliente").
- Exceptions win over groups (an excluded client never gets the occurrence).
- Deleting a group used by a recurring task that is not ended → 409 `Este grupo está em tarefas recorrentes: tire-o delas antes de excluir.` with `{ recurringTasks: number }`. Used only by ended recurring tasks → the links go (cascade) and the group is deleted.
- In-progress and concluded occurrences never change on membership changes (existing `syncOpenOccurrences` rule).
- UI pt-BR, no explanatory texts on screens (CLAUDE.md).

## Review Focus

1. A client in a group and in the recurring task's exceptions → no occurrence (exception wins).
2. The same client in two groups of one recurring task (or in a group and picked by hand) → one occurrence, not two.
3. An inactive client, or one whose contract starts later, in a group → nothing generated (`clientActiveIn` still applies).
4. A client of another office in `clientIds`, or a `groupId` of another office in a recurring task → 404 (never linked).
5. Removing a client from a group whose occurrence is "Em andamento" → occurrence untouched; the "A fazer" ones from the current competence on are canceled.

---

### Task 1: Contract (packages/shared)

**Files:**
- Modify: `packages/shared/src/schemas.ts` (near `unionInputSchema` ~1824 and `recurringTaskInputSchema` ~1432, `recurringTaskQuerySchema` ~1500)
- Modify: `packages/shared/src/types.ts` (next to `RecurringTask` ~1759 and `RegistryReportResponse`)
- Test: `packages/shared/src/client-groups.test.ts`

**Interfaces:**
- Produces:
  - `clientGroupInputSchema = z.object({ name, clientIds: z.array(idSchema).max(5000).default([]) })` (clientIds deduplicated in `.transform`); `type ClientGroupInput = z.input<…>`.
  - `recurringTaskInputSchema` gains `groupIds: z.array(idSchema).max(200).default([])` (deduplicated); refine uses `regimes`, `groupIds`, `clientIds`.
  - `recurringTaskQuerySchema` gains `groupId: idSchema.optional()`.
  - Types: `interface ClientGroup { id: string; name: string; clientIds: string[]; clientCount: number; recurringCount: number }`, `interface ClientGroupListResponse { data: ClientGroup[] }`; `RecurringTask.groupIds: string[]` and `RecurringTask.groups: { id: string; name: string }[]` (ordered by name); `RegistryReportResponse.byGroup: { id: string; name: string; count: number }[]`.

- [ ] **Step 1: Write the failing test** — `client-groups.test.ts`:
  - `clientGroupInputSchema.parse({ name: '  Folha  ', clientIds: [a, a] })` → `{ name: 'Folha', clientIds: [a] }`.
  - `clientGroupInputSchema.safeParse({ name: '' }).success === false`; name of 101 chars fails.
  - `recurringTaskInputSchema.safeParse({ …minimal valid, regimes: [], clientIds: [], groupIds: [g] }).success === true`.
  - Same with `groupIds: []` → issue at path `['regimes']` with message `Escolha ao menos um regime, grupo ou cliente`.
- [ ] **Step 2: Run** `cd packages/shared && npx vitest run src/client-groups.test.ts` → FAIL (`clientGroupInputSchema` not exported).
- [ ] **Step 3: Implement** the schemas and types above; export from the package index as the other schemas are.
- [ ] **Step 4: Run** the test → PASS; `npx vitest run` in packages/shared → all pass.
- [ ] **Step 5: Commit** `feat(shared): contrato de grupos de empresas`.

### Task 2: Migration 0045 and Drizzle schema

**Files:**
- Create: `apps/api/drizzle/0045_client_groups.sql` (+ entry in `drizzle/meta/_journal.json`, following 0044)
- Modify: `apps/api/src/db/schema.ts` (after `unionClients` ~2280 and after `recurringTaskClients` ~1784)
- Test: `apps/api/test/client-groups.test.ts` (created here, extended in Tasks 3–4)

**Interfaces:**
- Produces Drizzle tables:
  - `clientGroups`: `id uuid pk default`, `workspaceId`, `name text not null`, `createdAt`, `updatedAt`; `tenantUnique('client_groups', t)`; unique index `client_groups_name_uq (workspace_id, lower(name))`.
  - `clientGroupMembers`: `workspaceId`, `groupId`, `clientId`, generated `clientKind 'client'`, `createdAt`; pk `(workspace_id, group_id, client_id)`; index `(workspace_id, client_id)`; FK group `on delete cascade`; FK client `(workspace_id, client_id, client_kind) → contacts` `on delete cascade`.
  - `recurringTaskGroups`: `workspaceId`, `recurringTaskId`, `groupId`, `createdAt`; pk `(workspace_id, recurring_task_id, group_id)`; index `(workspace_id, group_id)`; FK recurring task `on delete cascade`; FK group `on delete cascade` (the 409 rule lives in the service).

- [ ] **Step 1: Write the failing test** `it('RLS: as três tabelas novas têm ENABLE + FORCE e política por escritório')` — query `pg_class.relrowsecurity/relforcerowsecurity` and `pg_policies` for the three names; expect true/true and one `*_tenant_isolation` policy each.
- [ ] **Step 2: Run** `cd apps/api && PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_groups npx vitest run test/client-groups.test.ts` → FAIL.
- [ ] **Step 3: Write** the SQL (tables, indexes, FKs, RLS block ×3, grants) and the Drizzle definitions.
- [ ] **Step 4: Run** the test → PASS; `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: Commit** `feat(api): tabelas de grupos de empresas (0045)`.

### Task 3: Groups API (`apps/api/src/modules/client-groups`)

**Files:**
- Create: `apps/api/src/modules/client-groups/service.ts`, `routes.ts`
- Modify: `apps/api/src/routes.ts` (add `{ prefix: '/client-groups', plugin: clientGroupRoutes }` to `domainRoutes`, like `unionRoutes`)
- Test: `apps/api/test/client-groups.test.ts`

**Interfaces:**
- Consumes: Task 1 schemas/types, Task 2 tables, `syncOpenOccurrences(ctx, recurringTaskId)` from `modules/tasks/generation.ts`, the task context used by unions/tasks (`TaskContext`).
- Produces:
  - `listGroups(ctx): Promise<ClientGroupListResponse>` (ordered by `lower(name)`; `recurringCount` = recurring tasks not ended that link the group).
  - `createGroup(ctx, input): Promise<ClientGroup>`, `updateGroup(ctx, id, input): Promise<ClientGroup>` (replaces name and members), `deleteGroup(ctx, id): Promise<void>`.
  - `resyncGroup(ctx, groupId): Promise<void>` — `syncOpenOccurrences` for each recurring task linking the group (all of them, ended ones included, so ended ones cancel nothing new).
  - Routes: `GET /client-groups`, `POST /client-groups` (201), `PUT /client-groups/:id`, `DELETE /client-groups/:id` (204). Write routes require `registry` (403 otherwise).

- [ ] **Step 1: Write the failing tests** in `client-groups.test.ts`:
  - `cria, lista, renomeia e exclui grupo` (POST 201 with `clientCount`, GET lists it, PUT renames, DELETE 204).
  - `nome repetido (maiúsculas) → 409 "Já existe um grupo com esse nome"`.
  - `colaborador sem registry → 403 nas escritas; GET 200`.
  - `cliente de outro escritório em clientIds → 404 e nada gravado` (Review Focus 4).
  - `excluir grupo usado por recorrente ativa → 409 com recurringTasks: 1; usado só por recorrente encerrada → 204`.
- [ ] **Step 2: Run** the file → FAIL (404 on the routes).
- [ ] **Step 3: Implement** service and routes. Validate client ids with one `select id from contacts where workspace_id = … and kind = 'client' and id in (…)`, 404 `Cliente não encontrado` when counts differ. Map the unique-name violation to `ConflictError('Já existe um grupo com esse nome')`. `updateGroup` replaces members in chunks of 1000 (as `replaceLinks`) and then calls `resyncGroup` only when the member set changed.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): cadastro de grupos de empresas`.

### Task 4: Recurring tasks target groups

**Files:**
- Modify: `apps/api/src/modules/tasks/generation.ts` (`GenDef` ~86, `loadDefs` ~150, `appliesTo` ~134)
- Modify: `apps/api/src/modules/tasks/recurring.ts` (`validate`, `replaceLinks` ~308, `getRecurring`, `listRecurring` filter)
- Test: `apps/api/test/client-groups.test.ts`

**Interfaces:**
- Consumes: Task 2 tables, Task 3 `resyncGroup`.
- Produces: `GenDef.groupIds: string[]`, `GenDef.groupMembers: Set<string>`; `appliesTo(def, client)` = `!excluded && (included || groupMembers || regime)`; `RecurringTask.groupIds` and `RecurringTask.groups` filled by `getRecurring`/`listRecurring`; `listRecurring` honours `q.groupId`.

- [ ] **Step 1: Write the failing tests:**
  - `recorrente só com grupo gera para os clientes ativos do grupo` (2 clients in the group, 1 outside → occurrences for exactly the 2 in the current competence).
  - `cliente que entra no grupo ganha as ocorrências "A fazer"; o que sai perde as "A fazer"` (PUT group members, then count todo occurrences by client).
  - `ocorrência em andamento não muda quando o cliente sai do grupo` (Review Focus 5).
  - `exceção vence o grupo` (Review Focus 1).
  - `cliente em dois grupos da mesma recorrente e escolhido à mão → uma ocorrência só` (Review Focus 2).
  - `cliente inativo ou com contrato futuro no grupo → nada gerado` (Review Focus 3).
  - `groupId de outro escritório na recorrente → 404` (Review Focus 4).
  - `GET /tasks/recurring?groupId=… lista só as recorrentes do grupo; GET /tasks/recurring/:id traz groupIds`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `loadDefs` reads `recurring_task_groups` and `client_group_members` for the defs' groups in two queries (grouped once with `groupBy`, as the client links); `validate` checks every `groupId` exists in the office (404 `Grupo não encontrado`); `replaceLinks` replaces `recurring_task_groups` too.
- [ ] **Step 4: Run** this file plus `test/tasks-recurring*.test.ts` and `test/regime-groups*.test.ts` → all PASS.
- [ ] **Step 5: Commit** `feat(api): recorrentes por grupo de empresas`.

### Task 5: Export, registry report and docs

**Files:**
- Modify: `apps/api/src/modules/workspaces/export.ts` (add `clientGroups` with members, and `recurringTaskGroups`)
- Modify: `apps/api/src/modules/tasks/registry-report.ts` (`byGroup`: active clients per group)
- Modify: `docs/api.md` (new section "Grupos de empresas (migração 0045)" next to the recurring tasks section; routes table)
- Test: `apps/api/test/client-groups.test.ts`

- [ ] **Step 1: Write the failing tests:** `exportação LGPD traz os grupos e seus membros`; `relatório cadastral traz byGroup com a contagem de clientes ativos`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** both and write the docs section (rules from Global Constraints).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): grupos na exportação e no relatório cadastral`.

### Task 6: Web

**Files:**
- Create: `apps/web/src/features/client-groups/api.ts` (`useClientGroups()`, `useSaveClientGroup()`, `useDeleteClientGroup()`; query key `['client-groups']`; invalidate it and `['recurring']` on save/delete)
- Create: `apps/web/src/features/client-groups/components/client-groups-tab.tsx` (list: name, empresas, recorrentes; "Novo grupo"; row opens the sheet) and `client-group-sheet.tsx` (name + client picker with search and checkboxes, reusing the client multi-select already used in `recurring-sheet.tsx` for "Clientes específicos"; Excluir with the 409 message as toast)
- Modify: `apps/web/src/features/tasks/pages/registry.tsx` (tab `'grupos'`, label `Grupos de empresas`, icon `Boxes` from lucide-react, after `sindicatos`)
- Modify: `apps/web/src/features/tasks/components/recurring-sheet.tsx` (`groupIds` in `RecurringForm`, empty default, form ↔ API mapping; the "Regimes" checkbox list becomes "Regimes e grupos": groups first (by name), then the regimes, each as `<name> <Badge tone="neutral">grupo</Badge>` / `<Badge tone="neutral">regime</Badge>` followed by "· N clientes ativos"; exception candidates also include group members)
- Modify: `apps/web/src/features/tasks/recurring-rules.ts` (`appliesToText` and a new `appliesToItems(r): { label: string; kind: 'grupo' | 'regime' }[]` — groups first, then regimes); in `pages/recurring.tsx` the "aplica-se a" column renders the items as `<name> <Badge>grupo|regime</Badge>` (owner, 14/12/2026: "Empresas com empregados [grupo]", "Simples Nacional [regime]"); the title/tooltip text keeps `appliesToText` with the same `Nome (grupo)` / `Nome (regime)` form
- Modify: `apps/web/src/features/tasks/pages/recurring.tsx` (filter select "Todos os grupos" next to "Todos os regimes", URL param `grupo`)
- Modify: registry report page (`features/tasks/pages/registry-report.tsx`): section "Empresas por grupo" (name · count), same style as the by-regime section
- Test: `apps/web/src/features/client-groups/client-groups-tab.test.tsx`

- [ ] **Step 1: Write the failing tests:** `appliesToItems({ groups: [{ name: 'Empresas com empregados' }], regimes: ['simples_nacional'], … })` → `[{ label: 'Empresas com empregados', kind: 'grupo' }, { label: 'Simples Nacional', kind: 'regime' }]` (in `recurring-rules.test.ts`); and the tab test: renders the tab with a mocked `GET /client-groups` returning one group → shows its name and `3 empresas`; clicking "Novo grupo", typing a name and saving calls `POST` with `{ name, clientIds: [] }`.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run src/features/client-groups` → FAIL.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run** → PASS; `npx tsc --noEmit -p .` clean; `npx vitest run src/features/tasks` passes.
- [ ] **Step 5: Commit** `feat(web): grupos de empresas nos Cadastros e nas recorrentes`.

### Task 7: Verification and package

- [ ] `pnpm -r typecheck` → exit 0.
- [ ] Full suites: API (fresh DB), web, shared → all pass.
- [ ] `npx vite build` and `npx vite build --mode demo` in apps/web → OK.
- [ ] Compiled API smoke: `npx tsup`, `node dist/migrate.js` on a fresh DB (0045 applied), `node dist/server.js`, `GET /api/health/ready` → `{"status":"ok"}`.
- [ ] Commit, push to `claude/zealous-maxwell-81aseb`, build `efficio-v2026.12.16.zip` (VERSAO.txt `Efficio v2026.12.16 (14/12/2026)`), send with the deploy block.
