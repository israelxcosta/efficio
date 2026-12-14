-- 0046 (owner, 14/12/2026): Boletos Bradesco em lote (CNAB 400): configuração de cobrança, boletos, itens e arquivos
-- de remessa/retorno. Re-runnable; PGlite too.
CREATE TABLE IF NOT EXISTS "billing_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agency" text NOT NULL,
	"agency_dv" text,
	"account" text NOT NULL,
	"account_dv" text NOT NULL,
	"carteira" text DEFAULT '09' NOT NULL,
	"company_code" text NOT NULL,
	"issuer" text DEFAULT 'company' NOT NULL,
	"account_id" uuid NOT NULL,
	"next_nosso_numero" bigint DEFAULT 1 NOT NULL,
	"next_remessa_seq" integer DEFAULT 1 NOT NULL,
	"fine_bps" integer DEFAULT 200 NOT NULL,
	"interest_monthly_bps" integer DEFAULT 100 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_settings_workspace_id_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "billing_settings_workspace_uq" UNIQUE("workspace_id"),
	CONSTRAINT "billing_settings_agency_chk" CHECK ("billing_settings"."agency" ~ '^[0-9]{4}$'),
	CONSTRAINT "billing_settings_agency_dv_chk" CHECK ("billing_settings"."agency_dv" is null or "billing_settings"."agency_dv" ~ '^[0-9X]$'),
	CONSTRAINT "billing_settings_account_chk" CHECK ("billing_settings"."account" ~ '^[0-9]{1,7}$'),
	CONSTRAINT "billing_settings_account_dv_chk" CHECK ("billing_settings"."account_dv" ~ '^[0-9P]$'),
	CONSTRAINT "billing_settings_carteira_chk" CHECK ("billing_settings"."carteira" ~ '^[0-9]{2}$'),
	CONSTRAINT "billing_settings_company_code_chk" CHECK ("billing_settings"."company_code" ~ '^[0-9]{20}$'),
	CONSTRAINT "billing_settings_issuer_chk" CHECK ("billing_settings"."issuer" in ('company', 'bank')),
	CONSTRAINT "billing_settings_nosso_numero_chk" CHECK ("billing_settings"."next_nosso_numero" between 1 and 99999999999),
	CONSTRAINT "billing_settings_remessa_seq_chk" CHECK ("billing_settings"."next_remessa_seq" >= 1),
	CONSTRAINT "billing_settings_fine_chk" CHECK ("billing_settings"."fine_bps" between 0 and 2000),
	CONSTRAINT "billing_settings_interest_chk" CHECK ("billing_settings"."interest_monthly_bps" between 0 and 1000)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "boleto_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"sequence" integer,
	"content" text NOT NULL,
	"sha256" text NOT NULL,
	"summary" jsonb,
	"created_by" uuid,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boleto_files_workspace_id_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "boleto_files_sha256_uq" UNIQUE("workspace_id","kind","sha256"),
	CONSTRAINT "boleto_files_kind_chk" CHECK ("boleto_files"."kind" in ('remessa', 'retorno'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "boleto_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"boleto_id" uuid NOT NULL,
	"transaction_id" uuid,
	"amount" bigint NOT NULL,
	"description" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "boleto_items_amount_chk" CHECK ("boleto_items"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "boletos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"client_kind" text GENERATED ALWAYS AS ('client') STORED,
	"nosso_numero" bigint NOT NULL,
	"due_date" date NOT NULL,
	"amount" bigint NOT NULL,
	"discount" bigint DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"remessa_id" uuid,
	"cancel_requested_at" timestamp with time zone,
	"cancel_sent_file_id" uuid,
	"reasons" text[],
	"paid_at" date,
	"paid_amount" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boletos_workspace_id_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "boletos_nosso_numero_uq" UNIQUE("workspace_id","nosso_numero"),
	CONSTRAINT "boletos_amount_chk" CHECK ("boletos"."amount" > 0),
	CONSTRAINT "boletos_discount_chk" CHECK ("boletos"."discount" >= 0),
	CONSTRAINT "boletos_status_chk" CHECK ("boletos"."status" in ('sent', 'registered', 'rejected', 'paid', 'paid_divergent', 'cancel_requested', 'canceled'))
);
--> statement-breakpoint
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_account_fk";--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_account_fk" FOREIGN KEY ("workspace_id","account_id") REFERENCES "public"."accounts"("workspace_id","id") ON DELETE restrict;--> statement-breakpoint
ALTER TABLE "boleto_files" DROP CONSTRAINT IF EXISTS "boleto_files_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "boleto_files" ADD CONSTRAINT "boleto_files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "boleto_files" DROP CONSTRAINT IF EXISTS "boleto_files_created_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "boleto_files" ADD CONSTRAINT "boleto_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boleto_items" DROP CONSTRAINT IF EXISTS "boleto_items_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "boleto_items" ADD CONSTRAINT "boleto_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "boleto_items" DROP CONSTRAINT IF EXISTS "boleto_items_boleto_fk";--> statement-breakpoint
ALTER TABLE "boleto_items" ADD CONSTRAINT "boleto_items_boleto_fk" FOREIGN KEY ("workspace_id","boleto_id") REFERENCES "public"."boletos"("workspace_id","id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "boleto_items" DROP CONSTRAINT IF EXISTS "boleto_items_transaction_fk";--> statement-breakpoint
ALTER TABLE "boleto_items" ADD CONSTRAINT "boleto_items_transaction_fk" FOREIGN KEY ("workspace_id","transaction_id") REFERENCES "public"."transactions"("workspace_id","id") ON DELETE SET NULL ("transaction_id");--> statement-breakpoint
ALTER TABLE "boletos" DROP CONSTRAINT IF EXISTS "boletos_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "boletos" ADD CONSTRAINT "boletos_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "boletos" DROP CONSTRAINT IF EXISTS "boletos_client_fk";--> statement-breakpoint
ALTER TABLE "boletos" ADD CONSTRAINT "boletos_client_fk" FOREIGN KEY ("workspace_id","client_id","client_kind") REFERENCES "public"."contacts"("workspace_id","id","kind") ON DELETE restrict;--> statement-breakpoint
ALTER TABLE "boletos" DROP CONSTRAINT IF EXISTS "boletos_remessa_fk";--> statement-breakpoint
ALTER TABLE "boletos" ADD CONSTRAINT "boletos_remessa_fk" FOREIGN KEY ("workspace_id","remessa_id") REFERENCES "public"."boleto_files"("workspace_id","id") ON DELETE restrict;--> statement-breakpoint
ALTER TABLE "boletos" DROP CONSTRAINT IF EXISTS "boletos_cancel_file_fk";--> statement-breakpoint
ALTER TABLE "boletos" ADD CONSTRAINT "boletos_cancel_file_fk" FOREIGN KEY ("workspace_id","cancel_sent_file_id") REFERENCES "public"."boleto_files"("workspace_id","id") ON DELETE restrict;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "boleto_files_created_by_idx" ON "boleto_files" USING btree ("created_by") WHERE "boleto_files"."created_by" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "boleto_items_boleto_idx" ON "boleto_items" USING btree ("workspace_id","boleto_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "boleto_items_active_tx_uq" ON "boleto_items" USING btree ("workspace_id","transaction_id") WHERE "boleto_items"."active";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "boletos_client_idx" ON "boletos" USING btree ("workspace_id","client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "boletos_remessa_idx" ON "boletos" USING btree ("workspace_id","remessa_id");--> statement-breakpoint
ALTER TABLE "billing_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "billing_settings_tenant_isolation" ON "billing_settings";--> statement-breakpoint
CREATE POLICY "billing_settings_tenant_isolation" ON "billing_settings" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "billing_settings" TO effinance_app;--> statement-breakpoint
ALTER TABLE "boletos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "boletos" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "boletos_tenant_isolation" ON "boletos";--> statement-breakpoint
CREATE POLICY "boletos_tenant_isolation" ON "boletos" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "boletos" TO effinance_app;--> statement-breakpoint
ALTER TABLE "boleto_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "boleto_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "boleto_items_tenant_isolation" ON "boleto_items";--> statement-breakpoint
CREATE POLICY "boleto_items_tenant_isolation" ON "boleto_items" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "boleto_items" TO effinance_app;--> statement-breakpoint
ALTER TABLE "boleto_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "boleto_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "boleto_files_tenant_isolation" ON "boleto_files";--> statement-breakpoint
CREATE POLICY "boleto_files_tenant_isolation" ON "boleto_files" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "boleto_files" TO effinance_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."boleto_files_forget_creator"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW."created_by_name" := CASE WHEN NEW."created_by_name" IS NULL THEN NULL ELSE 'Usuário excluído' END;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."boleto_files_forget_creator"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "boleto_files_forget_creator" ON "boleto_files";
--> statement-breakpoint
CREATE TRIGGER "boleto_files_forget_creator" BEFORE UPDATE OF "created_by" ON "boleto_files" FOR EACH ROW
  WHEN (OLD."created_by" IS NOT NULL AND NEW."created_by" IS NULL)
  EXECUTE FUNCTION "public"."boleto_files_forget_creator"();
