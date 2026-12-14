-- 0044 (owner, 14/12/2026): "Conta padrão". One account per office can be the default; the generated fees
-- and the service charges land on it (they were created without an account). Re-runnable; also on PGlite.
ALTER TABLE "accounts" ADD COLUMN IF NOT EXISTS "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "accounts_default_uq" ON "accounts" USING btree ("workspace_id") WHERE "accounts"."is_default";
