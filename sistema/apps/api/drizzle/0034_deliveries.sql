CREATE TABLE "delivery_templates" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"email_subject" text NOT NULL,
	"email_body" text NOT NULL,
	"whatsapp_text" text NOT NULL,
	"signature" text DEFAULT '' NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_templates_lengths_chk" CHECK (length("delivery_templates"."email_subject") between 1 and 200 and length("delivery_templates"."email_body") between 1 and 5000 and length("delivery_templates"."whatsapp_text") between 1 and 2000 and length("delivery_templates"."signature") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "task_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"client_kind" text GENERATED ALWAYS AS ('client') STORED,
	"token_hash" text NOT NULL,
	"channel" text NOT NULL,
	"recipient" text NOT NULL,
	"recipient_name" text,
	"recipient_to" text NOT NULL,
	"attachment_ids" uuid[] NOT NULL,
	"created_by" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"revoked_by_name" text,
	CONSTRAINT "task_deliveries_workspace_id_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "task_deliveries_token_hash_chk" CHECK ("task_deliveries"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "task_deliveries_channel_chk" CHECK ("task_deliveries"."channel" in ('email', 'whatsapp')),
	CONSTRAINT "task_deliveries_recipient_chk" CHECK ("task_deliveries"."recipient" in ('company', 'responsible', 'group') and ("task_deliveries"."recipient" <> 'group' or "task_deliveries"."channel" = 'whatsapp')),
	CONSTRAINT "task_deliveries_files_chk" CHECK (cardinality("task_deliveries"."attachment_ids") between 1 and 50),
	CONSTRAINT "task_deliveries_expiry_chk" CHECK ("task_deliveries"."expires_at" > "task_deliveries"."created_at"),
	CONSTRAINT "task_deliveries_names_chk" CHECK (length("task_deliveries"."created_by_name") between 1 and 120 and length("task_deliveries"."revoked_by_name") between 1 and 120 and ("task_deliveries"."revoked_at" is not null or "task_deliveries"."revoked_by_name" is null)),
	CONSTRAINT "task_deliveries_recipient_name_chk" CHECK ("task_deliveries"."recipient_name" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and length("task_deliveries"."recipient_name") <= 2000),
	CONSTRAINT "task_deliveries_recipient_to_chk" CHECK ("task_deliveries"."recipient_to" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and length("task_deliveries"."recipient_to") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "task_delivery_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"attachment_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"device" text NOT NULL,
	"browser" text,
	"os" text,
	"ip" text,
	CONSTRAINT "task_delivery_events_workspace_id_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "task_delivery_events_kind_chk" CHECK ("task_delivery_events"."kind" in ('opened', 'downloaded') and ("task_delivery_events"."kind" = 'downloaded') = ("task_delivery_events"."attachment_id" is not null)),
	CONSTRAINT "task_delivery_events_device_chk" CHECK ("task_delivery_events"."device" in ('mobile', 'tablet', 'desktop', 'unknown')),
	CONSTRAINT "task_delivery_events_lengths_chk" CHECK (length("task_delivery_events"."browser") <= 40 and length("task_delivery_events"."os") <= 40 and length("task_delivery_events"."ip") <= 60)
);
--> statement-breakpoint
ALTER TABLE "contacts" DROP CONSTRAINT IF EXISTS "contacts_encrypted_fields_chk";--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "whatsapp_group" text;--> statement-breakpoint
ALTER TABLE "delivery_templates" ADD CONSTRAINT "delivery_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_templates" ADD CONSTRAINT "delivery_templates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_deliveries" ADD CONSTRAINT "task_deliveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_deliveries" ADD CONSTRAINT "task_deliveries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_deliveries" ADD CONSTRAINT "task_deliveries_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_deliveries" ADD CONSTRAINT "task_deliveries_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_deliveries" ADD CONSTRAINT "task_deliveries_client_fk" FOREIGN KEY ("workspace_id","client_id","client_kind") REFERENCES "public"."contacts"("workspace_id","id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_delivery_events" ADD CONSTRAINT "task_delivery_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_delivery_events" ADD CONSTRAINT "task_delivery_events_delivery_fk" FOREIGN KEY ("workspace_id","delivery_id") REFERENCES "public"."task_deliveries"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_templates_updated_by_idx" ON "delivery_templates" USING btree ("updated_by") WHERE "delivery_templates"."updated_by" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "task_deliveries_token_hash_uq" ON "task_deliveries" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "task_deliveries_task_idx" ON "task_deliveries" USING btree ("workspace_id","task_id","created_at");--> statement-breakpoint
CREATE INDEX "task_deliveries_client_idx" ON "task_deliveries" USING btree ("workspace_id","client_id");--> statement-breakpoint
CREATE INDEX "task_deliveries_created_by_idx" ON "task_deliveries" USING btree ("created_by") WHERE "task_deliveries"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "task_deliveries_revoked_by_idx" ON "task_deliveries" USING btree ("revoked_by") WHERE "task_deliveries"."revoked_by" is not null;--> statement-breakpoint
CREATE INDEX "task_delivery_events_delivery_idx" ON "task_delivery_events" USING btree ("workspace_id","delivery_id","at");--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_encrypted_fields_chk" CHECK (("contacts"."document" = '' or "contacts"."document" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."email" = '' or "contacts"."email" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."phone" = '' or "contacts"."phone" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."zip_code" = '' or "contacts"."zip_code" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."street" = '' or "contacts"."street" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."number" = '' or "contacts"."number" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."complement" = '' or "contacts"."complement" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."district" = '' or "contacts"."district" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."notes" = '' or "contacts"."notes" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."responsible_name" = '' or "contacts"."responsible_name" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."responsible_email" = '' or "contacts"."responsible_email" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."responsible_phone" = '' or "contacts"."responsible_phone" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."inactivation_notes" = '' or "contacts"."inactivation_notes" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and ("contacts"."whatsapp_group" = '' or "contacts"."whatsapp_group" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$')) NOT VALID;
--> statement-breakpoint
-- Deliveries to clients (02/12/2026): tenant isolation like every workspace table, plus the public page
-- (`/d/<token>`, no session): with no workspace and `app.delivery_token` = the SHA-256 of the token, the
-- tenant role sees that single delivery while it is active (set by that route alone).
--> statement-breakpoint
ALTER TABLE "delivery_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_templates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "delivery_templates_tenant_isolation" ON "delivery_templates";
--> statement-breakpoint
CREATE POLICY "delivery_templates_tenant_isolation" ON "delivery_templates" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON "delivery_templates" FROM PUBLIC;
--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON "delivery_templates" FROM effinance_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "delivery_templates" TO effinance_app;
--> statement-breakpoint
ALTER TABLE "task_deliveries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "task_deliveries" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "task_deliveries_tenant_isolation" ON "task_deliveries";
--> statement-breakpoint
CREATE POLICY "task_deliveries_tenant_isolation" ON "task_deliveries" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON "task_deliveries" FROM PUBLIC;
--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON "task_deliveries" FROM effinance_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "task_deliveries" TO effinance_app;
--> statement-breakpoint
ALTER TABLE "task_delivery_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "task_delivery_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "task_delivery_events_tenant_isolation" ON "task_delivery_events";
--> statement-breakpoint
CREATE POLICY "task_delivery_events_tenant_isolation" ON "task_delivery_events" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON "task_delivery_events" FROM PUBLIC;
--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON "task_delivery_events" FROM effinance_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "task_delivery_events" TO effinance_app;
--> statement-breakpoint
DROP POLICY IF EXISTS "task_deliveries_public_token" ON "task_deliveries";
--> statement-breakpoint
CREATE POLICY "task_deliveries_public_token" ON "task_deliveries" AS PERMISSIVE FOR SELECT TO effinance_app USING ("token_hash" = nullif(current_setting('app.delivery_token', true), '') AND "revoked_at" IS NULL AND "expires_at" > now());
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."task_deliveries_forget_creator"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW."created_by_name" := CASE WHEN NEW."created_by_name" IS NULL THEN NULL ELSE 'Usuário excluído' END;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."task_deliveries_forget_creator"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "task_deliveries_forget_creator" ON "task_deliveries";
--> statement-breakpoint
CREATE TRIGGER "task_deliveries_forget_creator" BEFORE UPDATE OF "created_by" ON "task_deliveries" FOR EACH ROW
  WHEN (OLD."created_by" IS NOT NULL AND NEW."created_by" IS NULL)
  EXECUTE FUNCTION "public"."task_deliveries_forget_creator"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."task_deliveries_forget_revoker"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW."revoked_by_name" := CASE WHEN NEW."revoked_by_name" IS NULL THEN NULL ELSE 'Usuário excluído' END;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."task_deliveries_forget_revoker"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "task_deliveries_forget_revoker" ON "task_deliveries";
--> statement-breakpoint
CREATE TRIGGER "task_deliveries_forget_revoker" BEFORE UPDATE OF "revoked_by" ON "task_deliveries" FOR EACH ROW
  WHEN (OLD."revoked_by" IS NOT NULL AND NEW."revoked_by" IS NULL)
  EXECUTE FUNCTION "public"."task_deliveries_forget_revoker"();
