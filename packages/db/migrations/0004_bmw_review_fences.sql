ALTER TYPE "bmw_authorization_status" ADD VALUE IF NOT EXISTS 'linking';--> statement-breakpoint
ALTER TYPE "bmw_authorization_status" ADD VALUE IF NOT EXISTS 'linked';--> statement-breakpoint

ALTER TABLE "bmw_connections" ADD COLUMN "state_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD COLUMN "personal_owner_hash" text;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD CONSTRAINT "bmw_connections_state_version_nonnegative" CHECK ("state_version" >= 0);--> statement-breakpoint

ALTER TABLE "bmw_authorization_attempts" ALTER COLUMN "encrypted_device_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ALTER COLUMN "encrypted_code_verifier" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ALTER COLUMN "encrypted_user_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD COLUMN "next_poll_at" timestamp with time zone;--> statement-breakpoint
UPDATE "bmw_authorization_attempts" SET "next_poll_at" = COALESCE("last_polled_at", "created_at");--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ALTER COLUMN "next_poll_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD COLUMN "poll_claim_token" uuid;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD COLUMN "poll_claim_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD COLUMN "link_claim_token" uuid;--> statement-breakpoint

ALTER TABLE "bmw_vehicle_links" ADD COLUMN "provider_mode" "bmw_provider_mode";--> statement-breakpoint
UPDATE "bmw_vehicle_links" l SET "provider_mode" = c."provider_mode" FROM "bmw_connections" c WHERE c."owner_id" = l."owner_id" AND c."id" = l."connection_id";--> statement-breakpoint
ALTER TABLE "bmw_vehicle_links" ALTER COLUMN "provider_mode" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "telemetry_raw" ADD COLUMN "provider_mode" "bmw_provider_mode";--> statement-breakpoint
UPDATE "telemetry_raw" SET "provider_mode" = CASE WHEN "source" = 'mock' THEN 'mock'::bmw_provider_mode ELSE 'personal'::bmw_provider_mode END;--> statement-breakpoint
ALTER TABLE "telemetry_raw" ALTER COLUMN "provider_mode" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "telemetry_samples" ADD COLUMN "provider_mode" "bmw_provider_mode";--> statement-breakpoint
UPDATE "telemetry_samples" SET "provider_mode" = CASE WHEN "source" = 'mock' THEN 'mock'::bmw_provider_mode ELSE 'personal'::bmw_provider_mode END;--> statement-breakpoint
ALTER TABLE "telemetry_samples" ALTER COLUMN "provider_mode" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_samples" DROP CONSTRAINT "telemetry_samples_owner_dedup_unique";--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_owner_dedup_unique" UNIQUE("owner_id","vehicle_id","provider_mode","dedup_key");--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_identity_unique" UNIQUE("owner_id","vehicle_id","provider_mode","descriptor","id");--> statement-breakpoint

ALTER TABLE "telemetry_latest" ADD COLUMN "provider_mode" "bmw_provider_mode";--> statement-breakpoint
UPDATE "telemetry_latest" l SET "provider_mode" = s."provider_mode" FROM "telemetry_samples" s WHERE s."id" = l."sample_id";--> statement-breakpoint
ALTER TABLE "telemetry_latest" ALTER COLUMN "provider_mode" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_latest" DROP CONSTRAINT "telemetry_latest_owner_id_vehicle_id_descriptor_pk";--> statement-breakpoint
ALTER TABLE "telemetry_latest" ADD CONSTRAINT "telemetry_latest_owner_vehicle_mode_descriptor_pk" PRIMARY KEY("owner_id","vehicle_id","provider_mode","descriptor");--> statement-breakpoint
ALTER TABLE "telemetry_latest" DROP CONSTRAINT "telemetry_latest_sample_id_telemetry_samples_id_fk";--> statement-breakpoint
ALTER TABLE "telemetry_latest" ADD CONSTRAINT "telemetry_latest_sample_identity_fk" FOREIGN KEY("owner_id","vehicle_id","provider_mode","descriptor","sample_id") REFERENCES "telemetry_samples"("owner_id","vehicle_id","provider_mode","descriptor","id") ON DELETE restrict;--> statement-breakpoint

ALTER TABLE "telemetry_availability" ADD COLUMN "provider_mode" "bmw_provider_mode";--> statement-breakpoint
UPDATE "telemetry_availability" a SET "provider_mode" = COALESCE((SELECT l."provider_mode" FROM "telemetry_latest" l WHERE l."owner_id" = a."owner_id" AND l."vehicle_id" = a."vehicle_id" AND l."descriptor" = a."descriptor" ORDER BY l."updated_at" DESC LIMIT 1), (SELECT s."provider_mode" FROM "telemetry_samples" s WHERE s."owner_id" = a."owner_id" AND s."vehicle_id" = a."vehicle_id" AND s."descriptor" = a."descriptor" ORDER BY s."received_at" DESC LIMIT 1), 'personal'::bmw_provider_mode);--> statement-breakpoint
ALTER TABLE "telemetry_availability" ALTER COLUMN "provider_mode" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_availability" DROP CONSTRAINT "telemetry_availability_owner_id_vehicle_id_descriptor_pk";--> statement-breakpoint
ALTER TABLE "telemetry_availability" ADD CONSTRAINT "telemetry_availability_owner_vehicle_mode_descriptor_pk" PRIMARY KEY("owner_id","vehicle_id","provider_mode","descriptor");--> statement-breakpoint

ALTER TABLE "sync_runs" ADD COLUMN "claim_owner" text;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD COLUMN "claim_token" uuid;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD COLUMN "claim_expires_at" timestamp with time zone;--> statement-breakpoint

CREATE TABLE "bmw_rest_budgets" (
  "owner_id" uuid NOT NULL,
  "connection_id" uuid NOT NULL,
  "window_started_at" timestamp with time zone NOT NULL,
  "used" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bmw_rest_budgets_pkey" PRIMARY KEY("owner_id","connection_id","window_started_at"),
  CONSTRAINT "bmw_rest_budgets_owner_connection_fk" FOREIGN KEY("owner_id","connection_id") REFERENCES "bmw_connections"("owner_id","id") ON DELETE cascade,
  CONSTRAINT "bmw_rest_budgets_used_valid" CHECK ("used" between 0 and 50)
);--> statement-breakpoint
ALTER TABLE "bmw_rest_budgets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bmw_rest_budgets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "bmw_rest_budgets_owner_policy" ON "bmw_rest_budgets" USING (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid) WITH CHECK (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid);--> statement-breakpoint

DROP POLICY "sync_runs_worker_claim_update_policy" ON "sync_runs";--> statement-breakpoint
CREATE POLICY "sync_runs_worker_claim_update_policy" ON "sync_runs" FOR UPDATE USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND status IN ('requested','running')) WITH CHECK (current_user IN ('mboard_worker', 'mboard_test_worker') AND status = 'running');--> statement-breakpoint

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['mboard_worker','mboard_test_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON bmw_rest_budgets TO %I', role_name);
    END IF;
  END LOOP;
  FOREACH role_name IN ARRAY ARRAY['mboard_app','mboard_test_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON bmw_rest_budgets TO %I', role_name);
    END IF;
  END LOOP;
END $$;
