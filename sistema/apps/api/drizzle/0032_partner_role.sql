ALTER TABLE "workspace_invites" DROP CONSTRAINT "workspace_invites_role_chk";--> statement-breakpoint
ALTER TABLE "workspace_members" DROP CONSTRAINT "workspace_members_role_chk";--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD COLUMN "permission_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_role_chk" CHECK ("workspace_invites"."role" in ('partner', 'editor', 'viewer'));--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_role_chk" CHECK ("workspace_members"."role" in ('owner', 'partner', 'editor', 'viewer'));