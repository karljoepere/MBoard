CREATE TYPE "public"."tire_date_precision" AS ENUM('exact', 'month');--> statement-breakpoint
CREATE TYPE "public"."tire_distance_kind" AS ENUM('new', 'exact', 'approximate', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."tire_type" AS ENUM('summer', 'winter_friction', 'winter_studded', 'all_season', 'track', 'other');--> statement-breakpoint
CREATE TABLE "tire_set_attachments" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"tire_set_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tire_set_attachments_pk" PRIMARY KEY("attachment_id","tire_set_id")
);
--> statement-breakpoint
CREATE TABLE "tire_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"brand" text NOT NULL,
	"model" text NOT NULL,
	"type" "tire_type" NOT NULL,
	"front_width_mm" integer NOT NULL,
	"front_aspect_ratio" integer NOT NULL,
	"front_rim_in" numeric(3, 1) NOT NULL,
	"front_marking" text,
	"rear_width_mm" integer NOT NULL,
	"rear_aspect_ratio" integer NOT NULL,
	"rear_rim_in" numeric(3, 1) NOT NULL,
	"rear_marking" text,
	"wheel_set_id" uuid,
	"distance_before_kind" "tire_distance_kind" NOT NULL,
	"distance_before_km" integer,
	"notes" text,
	"idempotency_key" uuid NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tire_sets_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "tire_sets_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "tire_sets_brand_valid" CHECK (length("tire_sets"."brand") between 1 and 60 and "tire_sets"."brand" = btrim("tire_sets"."brand") and "tire_sets"."brand" !~ '[[:cntrl:]]'),
	CONSTRAINT "tire_sets_model_valid" CHECK (length("tire_sets"."model") between 1 and 60 and "tire_sets"."model" = btrim("tire_sets"."model") and "tire_sets"."model" !~ '[[:cntrl:]]'),
	CONSTRAINT "tire_sets_front_width_valid" CHECK ("tire_sets"."front_width_mm" between 125 and 405 and "tire_sets"."front_width_mm" % 5 = 0),
	CONSTRAINT "tire_sets_front_aspect_valid" CHECK ("tire_sets"."front_aspect_ratio" between 20 and 95),
	CONSTRAINT "tire_sets_front_rim_valid" CHECK ("tire_sets"."front_rim_in" between 10 and 30 and "tire_sets"."front_rim_in" * 2 = floor("tire_sets"."front_rim_in" * 2)),
	CONSTRAINT "tire_sets_front_marking_valid" CHECK ("tire_sets"."front_marking" is null or ("tire_sets"."front_marking" = btrim("tire_sets"."front_marking") and "tire_sets"."front_marking" ~ '^[0-9A-Za-z/() ]{1,16}$')),
	CONSTRAINT "tire_sets_rear_width_valid" CHECK ("tire_sets"."rear_width_mm" between 125 and 405 and "tire_sets"."rear_width_mm" % 5 = 0),
	CONSTRAINT "tire_sets_rear_aspect_valid" CHECK ("tire_sets"."rear_aspect_ratio" between 20 and 95),
	CONSTRAINT "tire_sets_rear_rim_valid" CHECK ("tire_sets"."rear_rim_in" between 10 and 30 and "tire_sets"."rear_rim_in" * 2 = floor("tire_sets"."rear_rim_in" * 2)),
	CONSTRAINT "tire_sets_rear_marking_valid" CHECK ("tire_sets"."rear_marking" is null or ("tire_sets"."rear_marking" = btrim("tire_sets"."rear_marking") and "tire_sets"."rear_marking" ~ '^[0-9A-Za-z/() ]{1,16}$')),
	CONSTRAINT "tire_sets_distance_before_consistent" CHECK (("tire_sets"."distance_before_kind" = 'new' and "tire_sets"."distance_before_km" = 0) or ("tire_sets"."distance_before_kind" in ('exact', 'approximate') and "tire_sets"."distance_before_km" between 0 and 9999999) or ("tire_sets"."distance_before_kind" = 'unknown' and "tire_sets"."distance_before_km" is null)),
	CONSTRAINT "tire_sets_notes_bounded" CHECK ("tire_sets"."notes" is null or length("tire_sets"."notes") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "tire_usage_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"tire_set_id" uuid NOT NULL,
	"wheel_set_id" uuid NOT NULL,
	"start_on" date NOT NULL,
	"start_precision" "tire_date_precision" NOT NULL,
	"start_km" integer,
	"start_km_precision" "record_precision",
	"end_on" date,
	"end_precision" "tire_date_precision",
	"end_km" integer,
	"end_km_precision" "record_precision",
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tire_usage_periods_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "tire_usage_periods_start_date_valid" CHECK ("tire_usage_periods"."start_on" >= date '1900-01-01' and ("tire_usage_periods"."start_precision" = 'exact' or extract(day from "tire_usage_periods"."start_on") = 1)),
	CONSTRAINT "tire_usage_periods_end_date_valid" CHECK ("tire_usage_periods"."end_on" is null or ("tire_usage_periods"."end_precision" = 'exact' or extract(day from "tire_usage_periods"."end_on") = 1)),
	CONSTRAINT "tire_usage_periods_end_consistent" CHECK (("tire_usage_periods"."end_on" is null) = ("tire_usage_periods"."end_precision" is null) and ("tire_usage_periods"."end_on" is not null or ("tire_usage_periods"."end_km" is null and "tire_usage_periods"."end_km_precision" is null))),
	CONSTRAINT "tire_usage_periods_start_km_precision_consistent" CHECK (("tire_usage_periods"."start_km" is null) = ("tire_usage_periods"."start_km_precision" is null)),
	CONSTRAINT "tire_usage_periods_end_km_precision_consistent" CHECK (("tire_usage_periods"."end_km" is null) = ("tire_usage_periods"."end_km_precision" is null)),
	CONSTRAINT "tire_usage_periods_km_valid" CHECK (("tire_usage_periods"."start_km" is null or "tire_usage_periods"."start_km" between 0 and 9999999) and ("tire_usage_periods"."end_km" is null or "tire_usage_periods"."end_km" between 0 and 9999999)),
	CONSTRAINT "tire_usage_periods_date_order" CHECK ("tire_usage_periods"."end_on" is null or (case when "tire_usage_periods"."end_precision" = 'month' then ("tire_usage_periods"."end_on" + interval '1 month' - interval '1 day')::date else "tire_usage_periods"."end_on" end) >= "tire_usage_periods"."start_on"),
	CONSTRAINT "tire_usage_periods_km_order" CHECK ("tire_usage_periods"."start_km" is null or "tire_usage_periods"."end_km" is null or "tire_usage_periods"."end_km" >= "tire_usage_periods"."start_km")
);
--> statement-breakpoint
CREATE TABLE "wheel_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"brand" text,
	"model" text,
	"front_diameter_in" numeric(3, 1),
	"front_width_in" numeric(3, 1),
	"front_offset_mm" integer,
	"rear_diameter_in" numeric(3, 1),
	"rear_width_in" numeric(3, 1),
	"rear_offset_mm" integer,
	"front_spacer_mm" integer DEFAULT 0 NOT NULL,
	"rear_spacer_mm" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"idempotency_key" uuid NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wheel_sets_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "wheel_sets_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "wheel_sets_name_required" CHECK ("wheel_sets"."brand" is not null or "wheel_sets"."model" is not null),
	CONSTRAINT "wheel_sets_brand_valid" CHECK ("wheel_sets"."brand" is null or (length("wheel_sets"."brand") between 1 and 60 and "wheel_sets"."brand" = btrim("wheel_sets"."brand") and "wheel_sets"."brand" !~ '[[:cntrl:]]')),
	CONSTRAINT "wheel_sets_model_valid" CHECK ("wheel_sets"."model" is null or (length("wheel_sets"."model") between 1 and 60 and "wheel_sets"."model" = btrim("wheel_sets"."model") and "wheel_sets"."model" !~ '[[:cntrl:]]')),
	CONSTRAINT "wheel_sets_front_diameter_valid" CHECK ("wheel_sets"."front_diameter_in" is null or ("wheel_sets"."front_diameter_in" between 10 and 30 and "wheel_sets"."front_diameter_in" * 2 = floor("wheel_sets"."front_diameter_in" * 2))),
	CONSTRAINT "wheel_sets_front_width_valid" CHECK ("wheel_sets"."front_width_in" is null or ("wheel_sets"."front_width_in" between 3 and 15 and "wheel_sets"."front_width_in" * 2 = floor("wheel_sets"."front_width_in" * 2))),
	CONSTRAINT "wheel_sets_front_offset_valid" CHECK ("wheel_sets"."front_offset_mm" is null or "wheel_sets"."front_offset_mm" between -100 and 150),
	CONSTRAINT "wheel_sets_rear_diameter_valid" CHECK ("wheel_sets"."rear_diameter_in" is null or ("wheel_sets"."rear_diameter_in" between 10 and 30 and "wheel_sets"."rear_diameter_in" * 2 = floor("wheel_sets"."rear_diameter_in" * 2))),
	CONSTRAINT "wheel_sets_rear_width_valid" CHECK ("wheel_sets"."rear_width_in" is null or ("wheel_sets"."rear_width_in" between 3 and 15 and "wheel_sets"."rear_width_in" * 2 = floor("wheel_sets"."rear_width_in" * 2))),
	CONSTRAINT "wheel_sets_rear_offset_valid" CHECK ("wheel_sets"."rear_offset_mm" is null or "wheel_sets"."rear_offset_mm" between -100 and 150),
	CONSTRAINT "wheel_sets_spacers_valid" CHECK ("wheel_sets"."front_spacer_mm" between 0 and 50 and "wheel_sets"."rear_spacer_mm" between 0 and 50),
	CONSTRAINT "wheel_sets_notes_bounded" CHECK ("wheel_sets"."notes" is null or length("wheel_sets"."notes") between 1 and 2000)
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "tire_set_id" uuid;--> statement-breakpoint
ALTER TABLE "tire_set_attachments" ADD CONSTRAINT "tire_set_attachments_attachment_fk" FOREIGN KEY ("owner_id","vehicle_id","attachment_id") REFERENCES "public"."attachments"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tire_set_attachments" ADD CONSTRAINT "tire_set_attachments_tire_set_fk" FOREIGN KEY ("owner_id","vehicle_id","tire_set_id") REFERENCES "public"."tire_sets"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tire_sets" ADD CONSTRAINT "tire_sets_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tire_sets" ADD CONSTRAINT "tire_sets_owner_wheel_set_fk" FOREIGN KEY ("owner_id","vehicle_id","wheel_set_id") REFERENCES "public"."wheel_sets"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tire_usage_periods" ADD CONSTRAINT "tire_usage_periods_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tire_usage_periods" ADD CONSTRAINT "tire_usage_periods_owner_tire_set_fk" FOREIGN KEY ("owner_id","vehicle_id","tire_set_id") REFERENCES "public"."tire_sets"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tire_usage_periods" ADD CONSTRAINT "tire_usage_periods_owner_wheel_set_fk" FOREIGN KEY ("owner_id","vehicle_id","wheel_set_id") REFERENCES "public"."wheel_sets"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wheel_sets" ADD CONSTRAINT "wheel_sets_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tire_set_attachments_target_idx" ON "tire_set_attachments" USING btree ("owner_id","vehicle_id","tire_set_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tire_sets_current_wheels_unique" ON "tire_sets" USING btree ("owner_id","vehicle_id","wheel_set_id") WHERE "tire_sets"."archived_at" is null and "tire_sets"."wheel_set_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tire_usage_periods_one_open_per_vehicle" ON "tire_usage_periods" USING btree ("owner_id","vehicle_id") WHERE "tire_usage_periods"."end_on" is null;--> statement-breakpoint
CREATE INDEX "tire_usage_periods_owner_tire_set_idx" ON "tire_usage_periods" USING btree ("owner_id","vehicle_id","tire_set_id");--> statement-breakpoint
CREATE INDEX "tire_usage_periods_owner_wheel_set_idx" ON "tire_usage_periods" USING btree ("owner_id","vehicle_id","wheel_set_id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_owner_tire_set_fk" FOREIGN KEY ("owner_id","vehicle_id","tire_set_id") REFERENCES "public"."tire_sets"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expenses_owner_tire_set_idx" ON "expenses" USING btree ("owner_id","vehicle_id","tire_set_id");--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY[
		'wheel_sets',
		'tire_sets',
		'tire_usage_periods',
		'tire_set_attachments'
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
DO $$
DECLARE
	role_name text;
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT USAGE ON TYPE tire_type, tire_distance_kind, tire_date_precision TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON wheel_sets, tire_sets, tire_usage_periods TO %I', role_name);
			-- Attachment links are inserted and deleted only, as in M5b.
			EXECUTE format('GRANT SELECT, INSERT, DELETE ON tire_set_attachments TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no wheels or tires responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON wheel_sets, tire_sets, tire_usage_periods, tire_set_attachments FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
