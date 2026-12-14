-- 0045 (owner, 14/12/2026): "Grupos de empresas". A group is a name and its clients; a recurring task
-- targets groups like tax regimes (recurring_task_groups), resolved at every generation. Re-runnable; PGlite too.
CREATE TABLE IF NOT EXISTS "client_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_groups_workspace_id_id_uq" UNIQUE("workspace_id","id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_group_members" (
	"workspace_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"client_kind" text GENERATED ALWAYS AS ('client') STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_group_members_pk" PRIMARY KEY("workspace_id","group_id","client_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "recurring_task_groups" (
	"workspace_id" uuid NOT NULL,
	"recurring_task_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_task_groups_pk" PRIMARY KEY("workspace_id","recurring_task_id","group_id")
);--> statement-breakpoint
ALTER TABLE "client_groups" DROP CONSTRAINT IF EXISTS "client_groups_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "client_groups" ADD CONSTRAINT "client_groups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "client_group_members" DROP CONSTRAINT IF EXISTS "client_group_members_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "client_group_members" ADD CONSTRAINT "client_group_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "client_group_members" DROP CONSTRAINT IF EXISTS "client_group_members_group_fk";--> statement-breakpoint
ALTER TABLE "client_group_members" ADD CONSTRAINT "client_group_members_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."client_groups"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "client_group_members" DROP CONSTRAINT IF EXISTS "client_group_members_client_fk";--> statement-breakpoint
ALTER TABLE "client_group_members" ADD CONSTRAINT "client_group_members_client_fk" FOREIGN KEY ("workspace_id","client_id","client_kind") REFERENCES "public"."contacts"("workspace_id","id","kind") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "recurring_task_groups" DROP CONSTRAINT IF EXISTS "recurring_task_groups_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "recurring_task_groups" ADD CONSTRAINT "recurring_task_groups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "recurring_task_groups" DROP CONSTRAINT IF EXISTS "recurring_task_groups_task_fk";--> statement-breakpoint
ALTER TABLE "recurring_task_groups" ADD CONSTRAINT "recurring_task_groups_task_fk" FOREIGN KEY ("workspace_id","recurring_task_id") REFERENCES "public"."recurring_tasks"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "recurring_task_groups" DROP CONSTRAINT IF EXISTS "recurring_task_groups_group_fk";--> statement-breakpoint
ALTER TABLE "recurring_task_groups" ADD CONSTRAINT "recurring_task_groups_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."client_groups"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_groups_name_uq" ON "client_groups" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_group_members_client_idx" ON "client_group_members" USING btree ("workspace_id","client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recurring_task_groups_group_idx" ON "recurring_task_groups" USING btree ("workspace_id","group_id");--> statement-breakpoint
ALTER TABLE "client_groups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "client_groups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "client_groups_tenant_isolation" ON "client_groups";--> statement-breakpoint
CREATE POLICY "client_groups_tenant_isolation" ON "client_groups" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "client_groups" TO effinance_app;--> statement-breakpoint
ALTER TABLE "client_group_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "client_group_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "client_group_members_tenant_isolation" ON "client_group_members";--> statement-breakpoint
CREATE POLICY "client_group_members_tenant_isolation" ON "client_group_members" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "client_group_members" TO effinance_app;--> statement-breakpoint
ALTER TABLE "recurring_task_groups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "recurring_task_groups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "recurring_task_groups_tenant_isolation" ON "recurring_task_groups";--> statement-breakpoint
CREATE POLICY "recurring_task_groups_tenant_isolation" ON "recurring_task_groups" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "recurring_task_groups" TO effinance_app;--> statement-breakpoint
-- A client entering a group, or a group entering a recurring task, changes which occurrences exist: bump
-- the generation version (as recurring_task_clients does, 0018). Leaving needs no generation (the sync cancels).
DROP TRIGGER IF EXISTS "client_group_members_generation_bump_insert" ON "client_group_members";--> statement-breakpoint
CREATE TRIGGER "client_group_members_generation_bump_insert" AFTER INSERT ON "client_group_members"
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT
  EXECUTE FUNCTION "public"."task_generation_bump_links"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "recurring_task_groups_generation_bump_insert" ON "recurring_task_groups";--> statement-breakpoint
CREATE TRIGGER "recurring_task_groups_generation_bump_insert" AFTER INSERT ON "recurring_task_groups"
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT
  EXECUTE FUNCTION "public"."task_generation_bump_links"();
