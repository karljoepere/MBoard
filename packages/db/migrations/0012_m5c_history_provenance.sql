CREATE TYPE "public"."record_precision" AS ENUM('exact', 'approximate');--> statement-breakpoint
CREATE TYPE "public"."record_source" AS ENUM('app', 'invoice', 'bmw_service_report', 'bank_record', 'owner_record');--> statement-breakpoint
CREATE TYPE "public"."service_event_coverage" AS ENUM('none', 'warranty', 'insurance');--> statement-breakpoint
CREATE TYPE "public"."service_event_ownership_scope" AS ENUM('owner', 'previous_owner');--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "occurred_on_latest" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "amount_precision" "record_precision" DEFAULT 'exact' NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "source" "record_source" DEFAULT 'app' NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "source_reference" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "event_ownership_scope" "service_event_ownership_scope" DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "service_events" ADD COLUMN "ownership_scope" "service_event_ownership_scope" DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "service_events" ADD COLUMN "occurred_on_latest" date;--> statement-breakpoint
ALTER TABLE "service_events" ADD COLUMN "odometer_precision" "record_precision";--> statement-breakpoint
ALTER TABLE "service_events" ADD COLUMN "coverage" "service_event_coverage" DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "service_events" ADD COLUMN "source" "record_source" DEFAULT 'app' NOT NULL;--> statement-breakpoint
ALTER TABLE "service_events" ADD COLUMN "source_reference" text;--> statement-breakpoint
-- Existing events recorded an odometer value as entered: their precision is exact. Hand-written
-- backfill before the consistency CHECK below; events without a value keep a null precision.
UPDATE "service_events" SET "odometer_precision" = 'exact' WHERE "odometer_km" IS NOT NULL;--> statement-breakpoint
-- The composite unique key must exist before the expenses scope FK that references it.
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_owner_vehicle_id_scope_unique" UNIQUE("owner_id","vehicle_id","id","ownership_scope");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_owner_event_scope_fk" FOREIGN KEY ("owner_id","vehicle_id","event_id","event_ownership_scope") REFERENCES "public"."service_events"("owner_id","vehicle_id","id","ownership_scope") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_event_scope_owner" CHECK ("expenses"."event_ownership_scope" = 'owner');--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_date_range_valid" CHECK ("expenses"."occurred_on_latest" is null or "expenses"."occurred_on_latest" >= "expenses"."occurred_on");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_approximate_amount_known" CHECK ("expenses"."amount_precision" = 'exact' or "expenses"."amount_cents" is not null);--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_source_reference_valid" CHECK ("expenses"."source_reference" is null or (length("expenses"."source_reference") between 1 and 120 and "expenses"."source_reference" = btrim("expenses"."source_reference") and "expenses"."source_reference" !~ '[[:cntrl:]]'));--> statement-breakpoint
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_date_range_valid" CHECK ("service_events"."occurred_on_latest" is null or "service_events"."occurred_on_latest" >= "service_events"."occurred_on");--> statement-breakpoint
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_odometer_precision_consistent" CHECK (("service_events"."odometer_km" is null) = ("service_events"."odometer_precision" is null));--> statement-breakpoint
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_source_reference_valid" CHECK ("service_events"."source_reference" is null or (length("service_events"."source_reference") between 1 and 120 and "service_events"."source_reference" = btrim("service_events"."source_reference") and "service_events"."source_reference" !~ '[[:cntrl:]]'));--> statement-breakpoint
DO $$
DECLARE
	role_name text;
BEGIN
	-- The tables keep their M5a grants and forced RLS policies; only the new enum types need USAGE.
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT USAGE ON TYPE record_precision, record_source, service_event_coverage, service_event_ownership_scope TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker still has no maintenance or history responsibility and receives nothing.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON service_events, expenses FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
