CREATE TABLE "drive_connections" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"account_email" text,
	"refresh_token" text NOT NULL,
	"connected_by" uuid,
	"connected_by_name" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	CONSTRAINT "drive_connections_provider_chk" CHECK ("drive_connections"."provider" in ('google', 'fake')),
	CONSTRAINT "drive_connections_lengths_chk" CHECK (length("drive_connections"."connected_by_name") between 1 and 120 and length("drive_connections"."last_error") <= 300),
	CONSTRAINT "drive_connections_account_email_chk" CHECK ("drive_connections"."account_email" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and length("drive_connections"."account_email") <= 2000),
	CONSTRAINT "drive_connections_refresh_token_chk" CHECK ("drive_connections"."refresh_token" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and length("drive_connections"."refresh_token") <= 4000)
);
--> statement-breakpoint
CREATE TABLE "drive_folders" (
	"workspace_id" uuid NOT NULL,
	"path" text NOT NULL,
	"folder_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_folders_workspace_id_path_pk" PRIMARY KEY("workspace_id","path"),
	CONSTRAINT "drive_folders_lengths_chk" CHECK (length("drive_folders"."path") between 1 and 1000 and length("drive_folders"."folder_id") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "task_attachments" ADD COLUMN "drive_file_id" text;--> statement-breakpoint
ALTER TABLE "task_attachments" ADD COLUMN "drive_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_attachments" ADD COLUMN "drive_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "task_attachments" ADD COLUMN "drive_error" text;--> statement-breakpoint
ALTER TABLE "drive_connections" ADD CONSTRAINT "drive_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_connections" ADD CONSTRAINT "drive_connections_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "drive_connections_connected_by_idx" ON "drive_connections" USING btree ("connected_by") WHERE "drive_connections"."connected_by" is not null;--> statement-breakpoint
CREATE INDEX "task_attachments_drive_pending_idx" ON "task_attachments" USING btree ("workspace_id","created_at") WHERE "task_attachments"."drive_file_id" is null;--> statement-breakpoint
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_drive_chk" CHECK (length("task_attachments"."drive_file_id") <= 200 and length("task_attachments"."drive_error") <= 300 and "task_attachments"."drive_attempts" between 0 and 100);
--> statement-breakpoint
-- The office's Google Drive (02/12/2026): tenant isolation like every workspace table; the name of who
-- connected becomes "Usuário excluído" when the account is deleted (LGPD).
--> statement-breakpoint
ALTER TABLE "drive_connections" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "drive_connections" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "drive_connections_tenant_isolation" ON "drive_connections";
--> statement-breakpoint
CREATE POLICY "drive_connections_tenant_isolation" ON "drive_connections" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON "drive_connections" FROM PUBLIC;
--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON "drive_connections" FROM effinance_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "drive_connections" TO effinance_app;
--> statement-breakpoint
ALTER TABLE "drive_folders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "drive_folders" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "drive_folders_tenant_isolation" ON "drive_folders";
--> statement-breakpoint
CREATE POLICY "drive_folders_tenant_isolation" ON "drive_folders" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON "drive_folders" FROM PUBLIC;
--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON "drive_folders" FROM effinance_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "drive_folders" TO effinance_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."drive_connections_forget_connector"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW."connected_by_name" := CASE WHEN NEW."connected_by_name" IS NULL THEN NULL ELSE 'Usuário excluído' END;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."drive_connections_forget_connector"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "drive_connections_forget_connector" ON "drive_connections";
--> statement-breakpoint
CREATE TRIGGER "drive_connections_forget_connector" BEFORE UPDATE OF "connected_by" ON "drive_connections" FOR EACH ROW
  WHEN (OLD."connected_by" IS NOT NULL AND NEW."connected_by" IS NULL)
  EXECUTE FUNCTION "public"."drive_connections_forget_connector"();
