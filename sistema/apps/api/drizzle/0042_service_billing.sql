-- 0042 (owner, 08/12/2026): "Tabela de serviços" (a price per task category), the charge each concluded
-- task of a priced category generated (once per task) and the renewal task of each digital certificate
-- expiry (created 10 days before it expires). Tenant tables: RLS like every office table (0003).
CREATE TABLE "certificate_renewals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"expires_at" date NOT NULL,
	"task_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificate_renewals_workspace_id_id_uq" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "service_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_prices_workspace_id_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "service_prices_amount_chk" CHECK ("service_prices"."amount" > 0 and "service_prices"."amount" <= 100000000000)
);
--> statement-breakpoint
CREATE TABLE "task_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"transaction_id" uuid,
	"amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_charges_workspace_id_id_uq" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "certificate_renewals" ADD CONSTRAINT "certificate_renewals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificate_renewals" ADD CONSTRAINT "certificate_renewals_client_fk" FOREIGN KEY ("workspace_id","client_id") REFERENCES "public"."contacts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_prices" ADD CONSTRAINT "service_prices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_prices" ADD CONSTRAINT "service_prices_category_fk" FOREIGN KEY ("workspace_id","category_id") REFERENCES "public"."task_categories"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_charges" ADD CONSTRAINT "task_charges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_charges" ADD CONSTRAINT "task_charges_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "certificate_renewals_expiry_uq" ON "certificate_renewals" USING btree ("workspace_id","client_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "service_prices_category_uq" ON "service_prices" USING btree ("workspace_id","category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_charges_task_uq" ON "task_charges" USING btree ("workspace_id","task_id");--> statement-breakpoint
ALTER TABLE "service_prices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "service_prices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "service_prices_tenant_isolation" ON "service_prices";--> statement-breakpoint
CREATE POLICY "service_prices_tenant_isolation" ON "service_prices" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "service_prices" TO effinance_app;
--> statement-breakpoint
ALTER TABLE "task_charges" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "task_charges" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "task_charges_tenant_isolation" ON "task_charges";--> statement-breakpoint
CREATE POLICY "task_charges_tenant_isolation" ON "task_charges" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "task_charges" TO effinance_app;
--> statement-breakpoint
ALTER TABLE "certificate_renewals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "certificate_renewals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "certificate_renewals_tenant_isolation" ON "certificate_renewals";--> statement-breakpoint
CREATE POLICY "certificate_renewals_tenant_isolation" ON "certificate_renewals" USING ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "certificate_renewals" TO effinance_app;
