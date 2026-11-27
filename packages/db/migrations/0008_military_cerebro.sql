ALTER TABLE "telemetry_samples" DROP CONSTRAINT "telemetry_samples_value_state";--> statement-breakpoint
ALTER TABLE "telemetry_samples" ALTER COLUMN "measured_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD COLUMN "link_claim_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD COLUMN "link_claim_vin" text;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD COLUMN "expected_connection_state_version" integer;--> statement-breakpoint
ALTER TABLE "telemetry_availability" ADD COLUMN "source_measured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD COLUMN "normalized_status_code" text;--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD COLUMN "structured_value" jsonb;--> statement-breakpoint
UPDATE "bmw_authorization_attempts" AS "attempt"
SET "expected_connection_state_version" = COALESCE("connection"."state_version", 0),
    "status" = CASE WHEN "attempt"."status" = 'linking' THEN 'authorized' ELSE "attempt"."status" END,
    "link_claim_token" = NULL
FROM "bmw_connections" AS "connection"
WHERE "connection"."id" = "attempt"."connection_id"
  AND "connection"."owner_id" = "attempt"."owner_id";--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ALTER COLUMN "expected_connection_state_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD CONSTRAINT "bmw_authorization_link_claim_complete" CHECK (("bmw_authorization_attempts"."link_claim_token" is null and "bmw_authorization_attempts"."link_claim_expires_at" is null and "bmw_authorization_attempts"."link_claim_vin" is null) or ("bmw_authorization_attempts"."link_claim_token" is not null and "bmw_authorization_attempts"."link_claim_expires_at" is not null and "bmw_authorization_attempts"."link_claim_vin" is not null));--> statement-breakpoint
ALTER TABLE "bmw_authorization_attempts" ADD CONSTRAINT "bmw_authorization_expected_state_nonnegative" CHECK ("bmw_authorization_attempts"."expected_connection_state_version" >= 0);--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_status_bounded" CHECK ("telemetry_samples"."normalized_status_code" is null or length("telemetry_samples"."normalized_status_code") between 1 and 64);--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_structured_descriptor" CHECK ("telemetry_samples"."structured_value" is null or "telemetry_samples"."descriptor" = 'vehicle.status.conditionBasedServices');--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_value_state" CHECK (("telemetry_samples"."availability" in ('available', 'conflict') and "telemetry_samples"."measured_at" is not null and (("telemetry_samples"."normalized_value" is not null)::int + ("telemetry_samples"."normalized_status_code" is not null)::int + ("telemetry_samples"."structured_value" is not null)::int) = 1) or ("telemetry_samples"."availability" in ('unavailable', 'quarantined') and "telemetry_samples"."normalized_value" is null and "telemetry_samples"."normalized_status_code" is null and "telemetry_samples"."structured_value" is null));
