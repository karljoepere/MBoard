-- Milestone 12h (ADR-032): the owner can mark an odometer reading as wrong and restore it. Additive:
-- one review status, who and when. Existing readings keep their status; no row or policy changes.
ALTER TYPE "public"."odometer_review_status" ADD VALUE 'rejected';--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD COLUMN "rejected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD COLUMN "rejected_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_readings_rejected_by_user_id_users_id_fk" FOREIGN KEY ("rejected_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_rejected_consistent" CHECK (("odometer_readings"."review_status"::text = 'rejected') = ("odometer_readings"."rejected_at" is not null) and ("odometer_readings"."rejected_at" is null) = ("odometer_readings"."rejected_by_user_id" is null));--> statement-breakpoint
-- The web role may change the review of a reading and nothing else: km, time, source and owner stay
-- as they were recorded. The table's owner policy (0000) applies to these updates too. The worker
-- gets no UPDATE.
DO $$
DECLARE
	role_name text;
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT UPDATE (review_status, rejected_at, rejected_by_user_id) ON odometer_readings TO %I', role_name);
		END IF;
	END LOOP;
END $$;
