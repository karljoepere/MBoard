CREATE TABLE "two_factors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" uuid NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"failed_verification_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "two_factors_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "two_factors_failed_verification_count_nonnegative" CHECK ("two_factors"."failed_verification_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "two_factor_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "two_factors" ADD CONSTRAINT "two_factors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Milestone 12b (ADR-027): two-factor sign-in. `users.two_factor_enabled` starts false for every
-- existing account, so nobody's sign-in changes until they turn it on. `two_factors` is a Better
-- Auth table like `sessions` and `verifications`: no owner content and no RLS (Better Auth must
-- read it across users during a sign-in); access is by grants only. Its `secret` and
-- `backup_codes` are encrypted by Better Auth with BETTER_AUTH_SECRET.
REVOKE ALL ON public.two_factors FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
BEGIN
	-- The web runs Better Auth: the same privileges as on the other Better Auth tables.
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.two_factors TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker never needs a second factor.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON public.two_factors FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
