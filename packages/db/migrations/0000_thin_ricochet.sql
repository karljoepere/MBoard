CREATE TYPE "public"."app_role" AS ENUM('member', 'administrator');--> statement-breakpoint
CREATE TYPE "public"."fuel_type" AS ENUM('gasoline', 'diesel', 'electric', 'hybrid', 'other');--> statement-breakpoint
CREATE TYPE "public"."odometer_provenance" AS ENUM('manual', 'bmw');--> statement-breakpoint
CREATE TYPE "public"."odometer_review_status" AS ENUM('accepted', 'needs_review');--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_provider_account_unique" UNIQUE("provider_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "audit_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid,
	"actor_user_id" uuid,
	"vehicle_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"safe_summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_action_not_blank" CHECK (length(btrim("audit_records"."action")) > 0)
);
--> statement-breakpoint
CREATE TABLE "development_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipient" text NOT NULL,
	"purpose" text NOT NULL,
	"subject" text NOT NULL,
	"action_url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "endpoint_rate_limits" (
	"key_hash" text NOT NULL,
	"bucket" text NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "endpoint_rate_limits_key_hash_bucket_window_started_at_pk" PRIMARY KEY("key_hash","bucket","window_started_at"),
	CONSTRAINT "endpoint_rate_limits_attempts_positive" CHECK ("endpoint_rate_limits"."attempts" > 0)
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by_user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"consumed_by_user_id" uuid,
	"redemption_id" uuid,
	"redemption_reserved_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "invitations_email_normalized" CHECK ("invitations"."email" = lower(btrim("invitations"."email"))),
	CONSTRAINT "invitations_consumption_pair" CHECK (("invitations"."consumed_at" is null) = ("invitations"."consumed_by_user_id" is null)),
	CONSTRAINT "invitations_reservation_pair" CHECK (("invitations"."redemption_id" is null) = ("invitations"."redemption_reserved_until" is null))
);
--> statement-breakpoint
CREATE TABLE "odometer_readings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"km" integer NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"provenance" "odometer_provenance" NOT NULL,
	"precision" text DEFAULT 'exact' NOT NULL,
	"review_status" "odometer_review_status" DEFAULT 'accepted' NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "odometer_km_nonnegative" CHECK ("odometer_readings"."km" >= 0)
);
--> statement-breakpoint
CREATE TABLE "selected_vehicle_preferences" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"locale" text DEFAULT 'en-GB' NOT NULL,
	"timezone" text DEFAULT 'Europe/Tallinn' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"role" "app_role" DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_normalized" CHECK ("users"."email" = lower(btrim("users"."email")))
);
--> statement-breakpoint
CREATE TABLE "vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"nickname" text NOT NULL,
	"registration_number" text,
	"vin" text,
	"model" text,
	"chassis" text,
	"model_year" integer,
	"engine" text,
	"fuel_type" "fuel_type",
	"preferred_fuel_grade" text,
	"fuel_tank_liters" numeric(6, 2),
	"acquired_on" date,
	"acquisition_km" integer,
	"acquisition_price_eur_cents" integer,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicles_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "vehicles_nickname_not_blank" CHECK (length(btrim("vehicles"."nickname")) between 1 and 80),
	CONSTRAINT "vehicles_model_year_valid" CHECK ("vehicles"."model_year" is null or "vehicles"."model_year" between 1886 and 2200),
	CONSTRAINT "vehicles_tank_positive" CHECK ("vehicles"."fuel_tank_liters" is null or "vehicles"."fuel_tank_liters" > 0),
	CONSTRAINT "vehicles_acquisition_km_nonnegative" CHECK ("vehicles"."acquisition_km" is null or "vehicles"."acquisition_km" >= 0),
	CONSTRAINT "vehicles_acquisition_price_nonnegative" CHECK ("vehicles"."acquisition_price_eur_cents" is null or "vehicles"."acquisition_price_eur_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_records" ADD CONSTRAINT "audit_records_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_records" ADD CONSTRAINT "audit_records_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_consumed_by_user_id_users_id_fk" FOREIGN KEY ("consumed_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_readings_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "selected_vehicle_preferences" ADD CONSTRAINT "selected_vehicle_preferences_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "selected_vehicle_preferences" ADD CONSTRAINT "selected_vehicle_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_user_id_idx" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "audit_owner_created_idx" ON "audit_records" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "development_emails_recipient_created_idx" ON "development_emails" USING btree ("recipient","created_at");--> statement-breakpoint
CREATE INDEX "endpoint_rate_limits_expiry_idx" ON "endpoint_rate_limits" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "invitations_email_idx" ON "invitations" USING btree ("email");--> statement-breakpoint
CREATE INDEX "odometer_owner_vehicle_measured_idx" ON "odometer_readings" USING btree ("owner_id","vehicle_id","measured_at");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_unique" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "vehicles_owner_vin_unique" ON "vehicles" USING btree ("owner_id","vin") WHERE "vehicles"."vin" is not null;--> statement-breakpoint
CREATE INDEX "vehicles_owner_archived_idx" ON "vehicles" USING btree ("owner_id","archived_at");--> statement-breakpoint
CREATE INDEX "verifications_identifier_idx" ON "verifications" USING btree ("identifier");
--> statement-breakpoint
CREATE FUNCTION create_default_user_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO user_profiles (user_id) VALUES (NEW.id);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER users_create_default_profile
AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION create_default_user_profile();
--> statement-breakpoint
ALTER TABLE vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicles FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicles_owner_isolation ON vehicles
  USING (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE selected_vehicle_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE selected_vehicle_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY selected_vehicle_owner_isolation ON selected_vehicle_preferences
  USING (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE odometer_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE odometer_readings FORCE ROW LEVEL SECURITY;
CREATE POLICY odometer_owner_isolation ON odometer_readings
  USING (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('mboard.owner_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mboard_app') THEN
    GRANT USAGE ON SCHEMA public TO mboard_app;
    GRANT USAGE ON TYPE app_role, fuel_type, odometer_provenance, odometer_review_status TO mboard_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mboard_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mboard_test_app') THEN
    GRANT USAGE ON SCHEMA public TO mboard_test_app;
    GRANT USAGE ON TYPE app_role, fuel_type, odometer_provenance, odometer_review_status TO mboard_test_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mboard_test_app;
  END IF;
END;
$$;
