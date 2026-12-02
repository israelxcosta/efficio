ALTER TABLE "client_fees" DROP CONSTRAINT "client_fees_amount_chk";--> statement-breakpoint
ALTER TABLE "client_fees" ADD COLUMN "fee_exempt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "client_fees" ADD COLUMN "employee_fee_exempt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "client_fees" ADD CONSTRAINT "client_fees_employee_fee_chk" CHECK ("client_fees"."employee_fee" >= 0 and (not "client_fees"."employee_fee_exempt" or "client_fees"."employee_fee" = 0));--> statement-breakpoint
ALTER TABLE "client_fees" ADD CONSTRAINT "client_fees_amount_chk" CHECK (("client_fees"."fee_exempt" and "client_fees"."amount" = 0) or (not "client_fees"."fee_exempt" and "client_fees"."amount" > 0));