CREATE TYPE "public"."modification_category" AS ENUM('exhaust', 'suspension', 'brakes', 'intake_engine', 'wheels_hubs', 'exterior', 'interior', 'electronics_coding', 'other');--> statement-breakpoint
CREATE TYPE "public"."modification_status" AS ENUM('installed', 'removed');--> statement-breakpoint
CREATE TABLE "modification_attachments" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"modification_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modification_attachments_pk" PRIMARY KEY("attachment_id","modification_id")
);
--> statement-breakpoint
CREATE TABLE "modifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" "modification_category" NOT NULL,
	"brand" text,
	"part_number" text,
	"url" text,
	"notes" text,
	"status" "modification_status" DEFAULT 'installed' NOT NULL,
	"fitted_before_ownership" boolean DEFAULT false NOT NULL,
	"installed_on" date,
	"installed_on_precision" "tire_date_precision",
	"installed_km" integer,
	"installed_km_precision" "record_precision",
	"removed_on" date,
	"removed_on_precision" "tire_date_precision",
	"removed_km" integer,
	"removed_km_precision" "record_precision",
	"original_part_kept" boolean,
	"custom_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modifications_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "modifications_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "modifications_name_valid" CHECK (length("modifications"."name") between 1 and 120 and "modifications"."name" = btrim("modifications"."name") and "modifications"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "modifications_brand_valid" CHECK ("modifications"."brand" is null or (length("modifications"."brand") between 1 and 80 and "modifications"."brand" = btrim("modifications"."brand") and "modifications"."brand" !~ '[[:cntrl:]]')),
	CONSTRAINT "modifications_part_number_valid" CHECK ("modifications"."part_number" is null or (length("modifications"."part_number") between 1 and 80 and "modifications"."part_number" = btrim("modifications"."part_number") and "modifications"."part_number" !~ '[[:cntrl:]]')),
	CONSTRAINT "modifications_url_valid" CHECK ("modifications"."url" is null or (length("modifications"."url") between 1 and 500 and "modifications"."url" ~* '^https?://[^[:space:]]+$')),
	CONSTRAINT "modifications_notes_bounded" CHECK ("modifications"."notes" is null or length("modifications"."notes") between 1 and 2000),
	CONSTRAINT "modifications_installed_date_valid" CHECK (("modifications"."installed_on" is null) = ("modifications"."installed_on_precision" is null) and ("modifications"."installed_on" is null or ("modifications"."installed_on" >= date '1900-01-01' and ("modifications"."installed_on_precision" = 'exact' or extract(day from "modifications"."installed_on") = 1)))),
	CONSTRAINT "modifications_installed_km_valid" CHECK (("modifications"."installed_km" is null) = ("modifications"."installed_km_precision" is null) and ("modifications"."installed_km" is null or "modifications"."installed_km" between 0 and 9999999)),
	CONSTRAINT "modifications_removed_date_valid" CHECK (("modifications"."removed_on" is null) = ("modifications"."removed_on_precision" is null) and ("modifications"."removed_on" is null or ("modifications"."removed_on" >= date '1900-01-01' and ("modifications"."removed_on_precision" = 'exact' or extract(day from "modifications"."removed_on") = 1)))),
	CONSTRAINT "modifications_removed_km_valid" CHECK (("modifications"."removed_km" is null) = ("modifications"."removed_km_precision" is null) and ("modifications"."removed_km" is null or "modifications"."removed_km" between 0 and 9999999)),
	CONSTRAINT "modifications_removed_fields_only_when_removed" CHECK ("modifications"."status" = 'removed' or ("modifications"."removed_on" is null and "modifications"."removed_on_precision" is null and "modifications"."removed_km" is null and "modifications"."removed_km_precision" is null)),
	CONSTRAINT "modifications_date_order" CHECK ("modifications"."installed_on" is null or "modifications"."removed_on" is null or (case when "modifications"."removed_on_precision" = 'month' then ("modifications"."removed_on" + interval '1 month' - interval '1 day')::date else "modifications"."removed_on" end) >= "modifications"."installed_on"),
	CONSTRAINT "modifications_km_order" CHECK ("modifications"."installed_km" is null or "modifications"."removed_km" is null or "modifications"."removed_km" >= "modifications"."installed_km"),
	CONSTRAINT "modifications_custom_fields_valid" CHECK (jsonb_typeof("modifications"."custom_fields") = 'array' and jsonb_array_length("modifications"."custom_fields") <= 10)
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "modification_id" uuid;--> statement-breakpoint
ALTER TABLE "modification_attachments" ADD CONSTRAINT "modification_attachments_attachment_fk" FOREIGN KEY ("owner_id","vehicle_id","attachment_id") REFERENCES "public"."attachments"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "modification_attachments" ADD CONSTRAINT "modification_attachments_modification_fk" FOREIGN KEY ("owner_id","vehicle_id","modification_id") REFERENCES "public"."modifications"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "modifications" ADD CONSTRAINT "modifications_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "modification_attachments_target_idx" ON "modification_attachments" USING btree ("owner_id","vehicle_id","modification_id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_owner_modification_fk" FOREIGN KEY ("owner_id","vehicle_id","modification_id") REFERENCES "public"."modifications"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expenses_owner_modification_idx" ON "expenses" USING btree ("owner_id","vehicle_id","modification_id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_single_link" CHECK ("expenses"."tire_set_id" is null or "expenses"."modification_id" is null);--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_modification_not_fuel" CHECK ("expenses"."modification_id" is null or "expenses"."category" <> 'fuel');--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY['modifications', 'modification_attachments']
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
			EXECUTE format('GRANT USAGE ON TYPE modification_category, modification_status TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON modifications TO %I', role_name);
			-- Attachment links are inserted and deleted only, as in M5b.
			EXECUTE format('GRANT SELECT, INSERT, DELETE ON modification_attachments TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no modification responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON modifications, modification_attachments FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
