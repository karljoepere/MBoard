CREATE TYPE "public"."factory_attachment_role" AS ENUM('vehicle_image', 'document');--> statement-breakpoint
CREATE TYPE "public"."factory_fact_key" AS ENUM('brand', 'model', 'series', 'type_code', 'body', 'doors', 'steering', 'head_unit', 'navigation', 'sunroof', 'engine', 'power_kw', 'transmission', 'drive', 'fuel', 'powertrain', 'paint', 'upholstery', 'production_date', 'plant', 'first_delivery_date', 'first_delivery_to', 'warranty_start', 'market_version', 'engine_number', 'transmission_number', 'custom');--> statement-breakpoint
CREATE TYPE "public"."factory_source" AS ENUM('cardata_archive', 'air_report', 'owner');--> statement-breakpoint
CREATE TABLE "factory_attachments" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"role" "factory_attachment_role" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_attachments_pk" PRIMARY KEY("attachment_id","vehicle_id")
);
--> statement-breakpoint
CREATE TABLE "factory_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"key" "factory_fact_key" NOT NULL,
	"label" text,
	"value" text NOT NULL,
	"code" text,
	"raw_value" text,
	"source" "factory_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_facts_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "factory_facts_label_valid" CHECK (("factory_facts"."key" = 'custom') = ("factory_facts"."label" is not null) and ("factory_facts"."label" is null or (length("factory_facts"."label") between 1 and 40 and "factory_facts"."label" = btrim("factory_facts"."label") and "factory_facts"."label" !~ '[[:cntrl:]]'))),
	CONSTRAINT "factory_facts_value_valid" CHECK (length("factory_facts"."value") between 1 and 120 and "factory_facts"."value" = btrim("factory_facts"."value") and "factory_facts"."value" !~ '[[:cntrl:]]'),
	CONSTRAINT "factory_facts_code_valid" CHECK ("factory_facts"."code" is null or (length("factory_facts"."code") between 1 and 10 and "factory_facts"."code" = btrim("factory_facts"."code") and "factory_facts"."code" !~ '[[:cntrl:]]')),
	CONSTRAINT "factory_facts_raw_value_valid" CHECK ("factory_facts"."raw_value" is null or (length("factory_facts"."raw_value") between 1 and 200 and "factory_facts"."raw_value" !~ '[[:cntrl:]]')),
	CONSTRAINT "factory_facts_raw_value_import_only" CHECK ("factory_facts"."raw_value" is null or "factory_facts"."source" = 'cardata_archive')
);
--> statement-breakpoint
CREATE TABLE "factory_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name_override" text,
	"source" "factory_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_options_owner_vehicle_code_unique" UNIQUE("owner_id","vehicle_id","code"),
	CONSTRAINT "factory_options_code_valid" CHECK ("factory_options"."code" ~ '^[0-9A-Z]{4}$'),
	CONSTRAINT "factory_options_name_override_valid" CHECK ("factory_options"."name_override" is null or (length("factory_options"."name_override") between 1 and 120 and "factory_options"."name_override" = btrim("factory_options"."name_override") and "factory_options"."name_override" !~ '[[:cntrl:]]'))
);
--> statement-breakpoint
ALTER TABLE "factory_attachments" ADD CONSTRAINT "factory_attachments_attachment_fk" FOREIGN KEY ("owner_id","vehicle_id","attachment_id") REFERENCES "public"."attachments"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_attachments" ADD CONSTRAINT "factory_attachments_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_facts" ADD CONSTRAINT "factory_facts_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory_options" ADD CONSTRAINT "factory_options_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "factory_attachments_one_vehicle_image" ON "factory_attachments" USING btree ("owner_id","vehicle_id") WHERE "factory_attachments"."role" = 'vehicle_image';--> statement-breakpoint
CREATE INDEX "factory_attachments_target_idx" ON "factory_attachments" USING btree ("owner_id","vehicle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "factory_facts_standard_key_unique" ON "factory_facts" USING btree ("owner_id","vehicle_id","key") WHERE "factory_facts"."key" <> 'custom';--> statement-breakpoint
CREATE UNIQUE INDEX "factory_facts_custom_label_unique" ON "factory_facts" USING btree ("owner_id","vehicle_id",lower("label")) WHERE "factory_facts"."key" = 'custom';--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY['factory_facts', 'factory_options', 'factory_attachments']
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
			EXECUTE format('GRANT USAGE ON TYPE factory_source, factory_fact_key, factory_attachment_role TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON factory_facts, factory_options TO %I', role_name);
			-- Attachment links are inserted and deleted only, as in M5b.
			EXECUTE format('GRANT SELECT, INSERT, DELETE ON factory_attachments TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no factory specification responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON factory_facts, factory_options, factory_attachments FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
