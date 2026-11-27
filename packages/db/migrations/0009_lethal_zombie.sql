ALTER TABLE "bmw_connections" ADD COLUMN "refresh_claim_token" uuid;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD COLUMN "refresh_claim_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD COLUMN "container_claim_token" uuid;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD COLUMN "container_claim_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD CONSTRAINT "bmw_connections_refresh_claim_pair" CHECK (("bmw_connections"."refresh_claim_token" is null) = ("bmw_connections"."refresh_claim_expires_at" is null));--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD CONSTRAINT "bmw_connections_container_claim_pair" CHECK (("bmw_connections"."container_claim_token" is null) = ("bmw_connections"."container_claim_expires_at" is null));