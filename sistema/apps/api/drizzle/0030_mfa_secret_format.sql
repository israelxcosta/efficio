-- Audit 30/11/2026 (D5): the TOTP seed is always sealed by the key provider (local `iv.ct` or
-- `kms.<blob>`). NOT VALID: `db:migrate` validates the old rows (DEFERRED_CHECKS in src/db/migrate.ts).
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_mfa_secret_enc_chk";
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_mfa_secret_enc_chk" CHECK ("users"."mfa_secret_enc" ~ '^([A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22,}|kms[.][A-Za-z0-9_-]{40,})$' and length("users"."mfa_secret_enc") <= 4000) NOT VALID;
