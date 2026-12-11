-- 0043 (owner, 11/12/2026): each price of the "Tabela de serviços" gets a validity, like the fees
-- ("os valores são reajustados anualmente"): 12 months by default, editable, one after the other.
-- Existing prices: 12 months from the day they were saved (São Paulo). One workspace at a time (FORCE RLS
-- applies to the table owner too). Re-runnable; also on PGlite.
DROP INDEX IF EXISTS "service_prices_category_uq";--> statement-breakpoint
ALTER TABLE "service_prices" ADD COLUMN IF NOT EXISTS "start_date" date;--> statement-breakpoint
ALTER TABLE "service_prices" ADD COLUMN IF NOT EXISTS "end_date" date;--> statement-breakpoint
DO $$
DECLARE
  ws uuid;
BEGIN
  FOR ws IN SELECT "id" FROM "public"."workspaces" LOOP
    PERFORM set_config('app.workspace_id', ws::text, true);
    UPDATE "public"."service_prices"
       SET "start_date" = ("created_at" AT TIME ZONE 'America/Sao_Paulo')::date,
           "end_date" = (("created_at" AT TIME ZONE 'America/Sao_Paulo')::date + interval '1 year')::date - 1
     WHERE "workspace_id" = ws
       AND "start_date" IS NULL;
  END LOOP;
  PERFORM set_config('app.workspace_id', '', true);
END
$$;
--> statement-breakpoint
ALTER TABLE "service_prices" ALTER COLUMN "start_date" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "service_prices" ALTER COLUMN "end_date" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "service_prices_category_start_uq" ON "service_prices" USING btree ("workspace_id","category_id","start_date");--> statement-breakpoint
ALTER TABLE "service_prices" DROP CONSTRAINT IF EXISTS "service_prices_dates_chk";--> statement-breakpoint
ALTER TABLE "service_prices" ADD CONSTRAINT "service_prices_dates_chk" CHECK ("service_prices"."end_date" >= "service_prices"."start_date");
