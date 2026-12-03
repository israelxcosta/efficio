-- Outgoing e-mail log (owner, 03/12/2026): one row per e-mail, outside RLS (the API login reads and writes it;
-- deploy/sql/grants-api.sql). Recipient and subject encrypted with the office key; payload only while a retry needs it.
CREATE TABLE "email_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid,
	"kind" text NOT NULL,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"payload" text,
	"ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_log_kind_chk" CHECK ("email_log"."kind" in ('digest', 'delivery', 'invite', 'audit_retention', 'review', 'alert', 'security', 'other')),
	CONSTRAINT "email_log_status_chk" CHECK ("email_log"."status" in ('sending', 'sent', 'retrying', 'failed')),
	CONSTRAINT "email_log_attempts_chk" CHECK ("email_log"."attempts" between 0 and 10),
	CONSTRAINT "email_log_retry_chk" CHECK ("email_log"."status" <> 'retrying' or ("email_log"."next_attempt_at" is not null and "email_log"."payload" is not null))
);
--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_log_created_idx" ON "email_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "email_log_workspace_idx" ON "email_log" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "email_log_retry_idx" ON "email_log" USING btree ("status","next_attempt_at");