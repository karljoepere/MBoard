DO $$
DECLARE
	missing_model_count integer;
BEGIN
	SELECT count(*) INTO missing_model_count
	FROM vehicles
	WHERE model IS NULL OR length(btrim(model)) = 0;
	IF missing_model_count > 0 THEN
		RAISE EXCEPTION USING
			MESSAGE = format('Vehicle model preflight failed: %s record(s) require owner correction before Milestone 3 migration.', missing_model_count),
			HINT = 'Update only the affected vehicle models through the reviewed application workflow, then retry this forward migration.';
	END IF;
END $$;--> statement-breakpoint
CREATE TYPE "public"."bmw_authorization_status" AS ENUM('pending', 'authorized', 'denied', 'expired', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "public"."bmw_connection_status" AS ENUM('disabled', 'authorization_pending', 'mapping_required', 'ready', 'reauthorization_required', 'disconnected', 'error');--> statement-breakpoint
CREATE TYPE "public"."bmw_provider_mode" AS ENUM('mock', 'personal');--> statement-breakpoint
CREATE TYPE "public"."bmw_stream_status" AS ENUM('stopped', 'connecting', 'connected', 'subscribed', 'backoff', 'authorization_failed', 'error');--> statement-breakpoint
CREATE TYPE "public"."sync_run_kind" AS ENUM('initial_snapshot', 'manual_snapshot', 'reconcile', 'retention');--> statement-breakpoint
CREATE TYPE "public"."sync_run_status" AS ENUM('requested', 'running', 'succeeded', 'failed', 'coalesced', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."telemetry_availability_state" AS ENUM('available', 'unavailable', 'quarantined', 'conflict');--> statement-breakpoint
CREATE TYPE "public"."telemetry_source" AS ENUM('mock', 'bmw_rest', 'bmw_mqtt');--> statement-breakpoint
CREATE TABLE "bmw_authorization_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"intended_vehicle_id" uuid NOT NULL,
	"status" "bmw_authorization_status" DEFAULT 'pending' NOT NULL,
	"encrypted_device_code" text NOT NULL,
	"encrypted_code_verifier" text NOT NULL,
	"encrypted_user_code" text NOT NULL,
	"verification_uri" text NOT NULL,
	"poll_interval_seconds" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_polled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bmw_authorization_poll_interval_positive" CHECK ("bmw_authorization_attempts"."poll_interval_seconds" > 0)
);
--> statement-breakpoint
CREATE TABLE "bmw_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"provider_mode" "bmw_provider_mode" NOT NULL,
	"status" "bmw_connection_status" DEFAULT 'disabled' NOT NULL,
	"live_enabled" boolean DEFAULT false NOT NULL,
	"encrypted_client_id" text,
	"encrypted_streaming_username" text,
	"external_account_hash" text,
	"encrypted_access_token" text,
	"encrypted_id_token" text,
	"encrypted_refresh_token" text,
	"access_token_expires_at" timestamp with time zone,
	"id_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"token_version" integer DEFAULT 0 NOT NULL,
	"stream_status" "bmw_stream_status" DEFAULT 'stopped' NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"lease_generation" integer DEFAULT 0 NOT NULL,
	"last_successful_sync_at" timestamp with time zone,
	"last_measurement_at" timestamp with time zone,
	"last_error_code" text,
	"consented_at" timestamp with time zone,
	"disconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bmw_connections_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "bmw_connections_owner_mode_unique" UNIQUE("owner_id","provider_mode"),
	CONSTRAINT "bmw_connections_token_version_nonnegative" CHECK ("bmw_connections"."token_version" >= 0),
	CONSTRAINT "bmw_connections_lease_generation_nonnegative" CHECK ("bmw_connections"."lease_generation" >= 0),
	CONSTRAINT "bmw_connections_lease_pair" CHECK (("bmw_connections"."lease_owner" is null) = ("bmw_connections"."lease_expires_at" is null)),
	CONSTRAINT "bmw_connections_live_personal_only" CHECK (not "bmw_connections"."live_enabled" or "bmw_connections"."provider_mode" = 'personal')
);
--> statement-breakpoint
CREATE TABLE "bmw_vehicle_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_vin" text NOT NULL,
	"container_id" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bmw_vehicle_links_owner_vehicle_unique" UNIQUE("owner_id","vehicle_id"),
	CONSTRAINT "bmw_vehicle_links_connection_vin_unique" UNIQUE("connection_id","external_vin"),
	CONSTRAINT "bmw_vehicle_links_vin_valid" CHECK ("bmw_vehicle_links"."external_vin" ~ '^[A-HJ-NPR-Z0-9]{17}$')
);
--> statement-breakpoint
CREATE TABLE "sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"vehicle_id" uuid,
	"kind" "sync_run_kind" NOT NULL,
	"status" "sync_run_status" DEFAULT 'requested' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"lease_generation" integer,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_runs_attempt_nonnegative" CHECK ("sync_runs"."attempt_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "telemetry_availability" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"descriptor" text NOT NULL,
	"state" "telemetry_availability_state" NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"last_valid_at" timestamp with time zone,
	"reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_availability_owner_id_vehicle_id_descriptor_pk" PRIMARY KEY("owner_id","vehicle_id","descriptor")
);
--> statement-breakpoint
CREATE TABLE "telemetry_latest" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"descriptor" text NOT NULL,
	"sample_id" uuid NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_latest_owner_id_vehicle_id_descriptor_pk" PRIMARY KEY("owner_id","vehicle_id","descriptor")
);
--> statement-breakpoint
CREATE TABLE "telemetry_raw" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"source" "telemetry_source" NOT NULL,
	"sanitized_payload" jsonb NOT NULL,
	"byte_count" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"provider_envelope_at" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_raw_owner_fingerprint_unique" UNIQUE("owner_id","vehicle_id","source","fingerprint"),
	CONSTRAINT "telemetry_raw_size_bounded" CHECK ("telemetry_raw"."byte_count" between 2 and 262144)
);
--> statement-breakpoint
CREATE TABLE "telemetry_samples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"connection_id" uuid,
	"descriptor" text NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"provider_envelope_at" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL,
	"normalized_value" numeric(20, 6),
	"canonical_unit" text,
	"original_value" text,
	"original_unit" text,
	"source" "telemetry_source" NOT NULL,
	"availability" "telemetry_availability_state" NOT NULL,
	"dedup_key" text NOT NULL,
	"review_reason" text,
	"lease_generation" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_samples_owner_dedup_unique" UNIQUE("owner_id","vehicle_id","dedup_key"),
	CONSTRAINT "telemetry_samples_descriptor_not_blank" CHECK (length(btrim("telemetry_samples"."descriptor")) > 0),
	CONSTRAINT "telemetry_samples_value_state" CHECK (("telemetry_samples"."availability" = 'available' and "telemetry_samples"."normalized_value" is not null) or ("telemetry_samples"."availability" <> 'available'))
);
--> statement-breakpoint
ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_nickname_not_blank";--> statement-breakpoint
ALTER TABLE "vehicles" ALTER COLUMN "model" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD CONSTRAINT "bmw_authorization_owner_connection_fk" FOREIGN KEY ("owner_id","connection_id") REFERENCES "public"."bmw_connections"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD CONSTRAINT "bmw_authorization_owner_vehicle_fk" FOREIGN KEY ("owner_id","intended_vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD CONSTRAINT "bmw_connections_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bmw_vehicle_links" ADD CONSTRAINT "bmw_vehicle_links_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bmw_vehicle_links" ADD CONSTRAINT "bmw_vehicle_links_owner_connection_fk" FOREIGN KEY ("owner_id","connection_id") REFERENCES "public"."bmw_connections"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_owner_connection_fk" FOREIGN KEY ("owner_id","connection_id") REFERENCES "public"."bmw_connections"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_availability" ADD CONSTRAINT "telemetry_availability_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_latest" ADD CONSTRAINT "telemetry_latest_sample_id_telemetry_samples_id_fk" FOREIGN KEY ("sample_id") REFERENCES "public"."telemetry_samples"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_latest" ADD CONSTRAINT "telemetry_latest_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_raw" ADD CONSTRAINT "telemetry_raw_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_owner_connection_fk" FOREIGN KEY ("owner_id","connection_id") REFERENCES "public"."bmw_connections"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bmw_authorization_owner_status_idx" ON "bmw_authorization_attempts" USING btree ("owner_id","status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bmw_connections_external_account_unique" ON "bmw_connections" USING btree ("external_account_hash") WHERE "bmw_connections"."external_account_hash" is not null;--> statement-breakpoint
CREATE INDEX "bmw_connections_lease_idx" ON "bmw_connections" USING btree ("status","lease_expires_at");--> statement-breakpoint
CREATE INDEX "bmw_vehicle_links_owner_connection_idx" ON "bmw_vehicle_links" USING btree ("owner_id","connection_id");--> statement-breakpoint
CREATE INDEX "sync_runs_claim_idx" ON "sync_runs" USING btree ("status","next_attempt_at","requested_at");--> statement-breakpoint
CREATE INDEX "sync_runs_retention_idx" ON "sync_runs" USING btree ("completed_at");--> statement-breakpoint
CREATE INDEX "telemetry_raw_expiry_idx" ON "telemetry_raw" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "telemetry_samples_vehicle_descriptor_time_idx" ON "telemetry_samples" USING btree ("owner_id","vehicle_id","descriptor","measured_at");--> statement-breakpoint
ALTER TABLE "vehicles" DROP COLUMN "nickname";--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_model_not_blank" CHECK (length(btrim("vehicles"."model")) between 1 and 120);--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY[
		'bmw_connections',
		'bmw_authorization_attempts',
		'bmw_vehicle_links',
		'telemetry_raw',
		'telemetry_samples',
		'telemetry_latest',
		'telemetry_availability',
		'sync_runs'
	]
	LOOP
		EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
		EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
		EXECUTE format(
			'CREATE POLICY %I ON %I USING (owner_id = nullif(current_setting(''mboard.owner_id'', true), '''')::uuid) WITH CHECK (owner_id = nullif(current_setting(''mboard.owner_id'', true), '''')::uuid)',
			table_name || '_owner_policy',
			table_name
		);
	END LOOP;
END $$;--> statement-breakpoint
CREATE POLICY "sync_runs_worker_claim_select_policy" ON "sync_runs"
	FOR SELECT
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND status IN ('requested', 'running'));--> statement-breakpoint
CREATE POLICY "sync_runs_worker_claim_update_policy" ON "sync_runs"
	FOR UPDATE
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND status = 'requested')
	WITH CHECK (current_user IN ('mboard_worker', 'mboard_test_worker') AND status = 'running');--> statement-breakpoint
CREATE POLICY "telemetry_raw_worker_retention_policy" ON "telemetry_raw"
	FOR DELETE
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND expires_at <= now());--> statement-breakpoint
CREATE POLICY "telemetry_raw_worker_retention_select_policy" ON "telemetry_raw"
	FOR SELECT
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND expires_at <= now());--> statement-breakpoint
CREATE POLICY "sync_runs_worker_retention_policy" ON "sync_runs"
	FOR DELETE
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND completed_at IS NOT NULL);--> statement-breakpoint
CREATE POLICY "sync_runs_worker_retention_select_policy" ON "sync_runs"
	FOR SELECT
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND completed_at IS NOT NULL);--> statement-breakpoint
CREATE POLICY "bmw_connections_worker_ready_select_policy" ON "bmw_connections"
	FOR SELECT
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND provider_mode = 'personal' AND live_enabled AND status = 'ready');--> statement-breakpoint
CREATE POLICY "bmw_vehicle_links_worker_enabled_select_policy" ON "bmw_vehicle_links"
	FOR SELECT
	USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND enabled);--> statement-breakpoint
DO $$
DECLARE
	worker_role text;
	web_role text;
BEGIN
	FOREACH worker_role IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
			EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', worker_role);
		END IF;
		EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), worker_role);
		EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', worker_role);
		EXECUTE format('GRANT USAGE ON TYPE bmw_connection_status, bmw_stream_status, sync_run_kind, sync_run_status, telemetry_source, telemetry_availability_state, odometer_provenance, odometer_review_status TO %I', worker_role);
		EXECUTE format('GRANT SELECT ON vehicles, bmw_connections, bmw_vehicle_links, telemetry_samples, telemetry_latest, telemetry_availability, sync_runs, odometer_readings TO %I', worker_role);
		EXECUTE format('GRANT UPDATE ON bmw_connections, bmw_vehicle_links TO %I', worker_role);
		EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sync_runs, telemetry_raw, telemetry_availability, telemetry_latest TO %I', worker_role);
		EXECUTE format('GRANT SELECT, INSERT ON telemetry_samples, odometer_readings TO %I', worker_role);
	END LOOP;

	FOREACH web_role IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = web_role) THEN
			EXECUTE format('GRANT USAGE ON TYPE bmw_provider_mode, bmw_connection_status, bmw_authorization_status, bmw_stream_status, sync_run_kind, sync_run_status, telemetry_source, telemetry_availability_state TO %I', web_role);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE ON bmw_connections, bmw_authorization_attempts, bmw_vehicle_links TO %I', web_role);
			EXECUTE format('GRANT SELECT, INSERT ON sync_runs TO %I', web_role);
			EXECUTE format('GRANT SELECT ON telemetry_samples, telemetry_latest, telemetry_availability TO %I', web_role);
		END IF;
	END LOOP;
END $$;
