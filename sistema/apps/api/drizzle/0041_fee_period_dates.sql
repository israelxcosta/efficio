-- 0041 (owner, 08/12/2026): each fee period (vigência) keeps its own dates and due day.
-- - start_date / end_date: filled with what the period was until now (12 months from the contract start,
--   one year after the other: start + index years … next start − 1 day; 29/02 falls on 28/02 in other
--   years, as `feePeriod` does); from now on editable (a period ended early, a new one mid-year).
-- - due_day: the day the fee falls due moves from the client (contacts.fee_due_day) to the period.
-- One workspace at a time (FORCE RLS applies to the table owner too). Re-runnable; also on PGlite.
ALTER TABLE "client_fees" ADD COLUMN IF NOT EXISTS "start_date" date;--> statement-breakpoint
ALTER TABLE "client_fees" ADD COLUMN IF NOT EXISTS "end_date" date;--> statement-breakpoint
ALTER TABLE "client_fees" ADD COLUMN IF NOT EXISTS "due_day" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
DO $$
DECLARE
  ws uuid;
BEGIN
  FOR ws IN SELECT "id" FROM "public"."workspaces" LOOP
    PERFORM set_config('app.workspace_id', ws::text, true);
    UPDATE "public"."client_fees" f
       SET "start_date" = (coalesce(c."contract_start_date", f."created_at"::date) + make_interval(years => f."period_index"))::date,
           "end_date" = (coalesce(c."contract_start_date", f."created_at"::date) + make_interval(years => f."period_index" + 1))::date - 1,
           "due_day" = coalesce(c."fee_due_day", 10)
      FROM "public"."contacts" c
     WHERE f."workspace_id" = ws
       AND c."workspace_id" = f."workspace_id"
       AND c."id" = f."client_id"
       AND f."start_date" IS NULL;
  END LOOP;
  PERFORM set_config('app.workspace_id', '', true);
END
$$;
--> statement-breakpoint
ALTER TABLE "client_fees" ALTER COLUMN "start_date" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "client_fees" ALTER COLUMN "end_date" SET NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_fees_dates_idx" ON "client_fees" USING btree ("workspace_id","client_id","start_date");--> statement-breakpoint
ALTER TABLE "client_fees" DROP CONSTRAINT IF EXISTS "client_fees_dates_chk";--> statement-breakpoint
ALTER TABLE "client_fees" ADD CONSTRAINT "client_fees_dates_chk" CHECK ("client_fees"."end_date" >= "client_fees"."start_date");--> statement-breakpoint
ALTER TABLE "client_fees" DROP CONSTRAINT IF EXISTS "client_fees_due_day_chk";--> statement-breakpoint
ALTER TABLE "client_fees" ADD CONSTRAINT "client_fees_due_day_chk" CHECK ("client_fees"."due_day" between 1 and 31);
