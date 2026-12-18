-- 0048 (security audit 15/12/2026, M1/DADOS15-2): agency, account, their DVs and the company code (convênio) of
-- billing_settings are stored as FieldCipher ciphertext (AES-GCM with the workspace key; a value written straight
-- in the database no longer decrypts). The format CHECKs move to the API (Zod). NOT VALID: a row saved before
-- this migration keeps its clear values (the API reads them) until its next write, which seals them — no key is
-- needed here. Re-runnable; PGlite too.
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_agency_chk";--> statement-breakpoint
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_agency_dv_chk";--> statement-breakpoint
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_account_chk";--> statement-breakpoint
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_account_dv_chk";--> statement-breakpoint
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_company_code_chk";--> statement-breakpoint
ALTER TABLE "billing_settings" DROP CONSTRAINT IF EXISTS "billing_settings_bank_fields_chk";--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_bank_fields_chk" CHECK ("billing_settings"."agency" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and ("billing_settings"."agency_dv" is null or "billing_settings"."agency_dv" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and "billing_settings"."account" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and "billing_settings"."account_dv" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and "billing_settings"."company_code" ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') NOT VALID;
