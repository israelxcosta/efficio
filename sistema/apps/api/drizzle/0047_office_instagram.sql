-- 0047 (owner, 15/12/2026): the office's Instagram, printed on the boleto PDF footer. Kept without "@".
-- Public business contact (not personal data): plain text like phone/email/website. Re-runnable.
ALTER TABLE "offices" ADD COLUMN IF NOT EXISTS "instagram" text;--> statement-breakpoint
ALTER TABLE "offices" DROP CONSTRAINT IF EXISTS "offices_instagram_chk";--> statement-breakpoint
ALTER TABLE "offices" ADD CONSTRAINT "offices_instagram_chk" CHECK ("offices"."instagram" ~ '^[A-Za-z0-9._]{1,30}$');
