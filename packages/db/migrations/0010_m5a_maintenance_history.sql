CREATE TYPE "public"."action_item_kind" AS ENUM('issue', 'task');--> statement-breakpoint
CREATE TYPE "public"."action_item_priority" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."action_item_status" AS ENUM('open', 'in_progress', 'completed');--> statement-breakpoint
CREATE TYPE "public"."expense_category" AS ENUM('fuel', 'maintenance', 'repairs', 'wheels_tires', 'modifications', 'insurance', 'taxes_fees', 'detailing', 'track_days', 'other');--> statement-breakpoint
CREATE TABLE "action_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"kind" "action_item_kind" NOT NULL,
	"title" text NOT NULL,
	"status" "action_item_status" DEFAULT 'open' NOT NULL,
	"priority" "action_item_priority" DEFAULT 'medium' NOT NULL,
	"deadline_on" date,
	"estimated_cost_cents" integer,
	"notes" text,
	"resolved_by_event_id" uuid,
	"idempotency_key" uuid NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "action_items_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "action_items_title_valid" CHECK (length(btrim("action_items"."title")) between 1 and 160),
	CONSTRAINT "action_items_notes_bounded" CHECK ("action_items"."notes" is null or length("action_items"."notes") between 1 and 2000),
	CONSTRAINT "action_items_estimate_valid" CHECK ("action_items"."estimated_cost_cents" is null or "action_items"."estimated_cost_cents" between 0 and 1000000000),
	CONSTRAINT "action_items_completion_consistent" CHECK (("action_items"."status" = 'completed') = ("action_items"."completed_at" is not null)),
	CONSTRAINT "action_items_resolution_requires_completion" CHECK ("action_items"."resolved_by_event_id" is null or "action_items"."status" = 'completed')
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"occurred_on" date NOT NULL,
	"category" "expense_category" NOT NULL,
	"amount_cents" integer,
	"description" text,
	"event_id" uuid,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "expenses_amount_valid" CHECK ("expenses"."amount_cents" is null or "expenses"."amount_cents" between 0 and 1000000000),
	CONSTRAINT "expenses_description_bounded" CHECK ("expenses"."description" is null or length(btrim("expenses"."description")) between 1 and 200),
	CONSTRAINT "expenses_date_plausible" CHECK ("expenses"."occurred_on" >= date '1900-01-01')
);
--> statement-breakpoint
CREATE TABLE "maintenance_custom_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maintenance_custom_types_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "maintenance_custom_types_name_valid" CHECK (length(btrim("maintenance_custom_types"."name")) between 1 and 80 and "maintenance_custom_types"."name" = btrim("maintenance_custom_types"."name"))
);
--> statement-breakpoint
CREATE TABLE "maintenance_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"catalogue_key" text,
	"custom_type_id" uuid,
	"interval_km" integer,
	"interval_months" integer,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"baseline_on" date,
	"baseline_km" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maintenance_schedules_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "maintenance_schedules_one_type" CHECK (("maintenance_schedules"."catalogue_key" is null) <> ("maintenance_schedules"."custom_type_id" is null)),
	CONSTRAINT "maintenance_schedules_catalogue_key_valid" CHECK ("maintenance_schedules"."catalogue_key" is null or "maintenance_schedules"."catalogue_key" in ('engine_oil_filter', 'spark_plugs', 'brake_fluid', 'transmission_fluid', 'differential_oil', 'air_filter', 'cabin_filter', 'engine_coolant', 'auxiliary_coolant', 'belts_tensioners', 'brake_pads', 'brake_discs', 'other')),
	CONSTRAINT "maintenance_schedules_interval_required" CHECK ("maintenance_schedules"."interval_km" is not null or "maintenance_schedules"."interval_months" is not null),
	CONSTRAINT "maintenance_schedules_interval_km_valid" CHECK ("maintenance_schedules"."interval_km" is null or "maintenance_schedules"."interval_km" between 1 and 1000000),
	CONSTRAINT "maintenance_schedules_interval_months_valid" CHECK ("maintenance_schedules"."interval_months" is null or "maintenance_schedules"."interval_months" between 1 and 600),
	CONSTRAINT "maintenance_schedules_baseline_km_valid" CHECK ("maintenance_schedules"."baseline_km" is null or "maintenance_schedules"."baseline_km" between 0 and 9999999),
	CONSTRAINT "maintenance_schedules_notes_bounded" CHECK ("maintenance_schedules"."notes" is null or length("maintenance_schedules"."notes") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "service_event_work_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"description" text NOT NULL,
	"schedule_id" uuid,
	"performed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_event_work_items_event_position_unique" UNIQUE("owner_id","event_id","position"),
	CONSTRAINT "service_event_work_items_description_valid" CHECK (length(btrim("service_event_work_items"."description")) between 1 and 300),
	CONSTRAINT "service_event_work_items_position_valid" CHECK ("service_event_work_items"."position" between 0 and 49)
);
--> statement-breakpoint
CREATE TABLE "service_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"occurred_on" date NOT NULL,
	"odometer_km" integer,
	"performer" text,
	"notes" text,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_events_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "service_events_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "service_events_odometer_valid" CHECK ("service_events"."odometer_km" is null or "service_events"."odometer_km" between 0 and 9999999),
	CONSTRAINT "service_events_performer_bounded" CHECK ("service_events"."performer" is null or length(btrim("service_events"."performer")) between 1 and 120),
	CONSTRAINT "service_events_notes_bounded" CHECK ("service_events"."notes" is null or length("service_events"."notes") between 1 and 2000),
	CONSTRAINT "service_events_date_plausible" CHECK ("service_events"."occurred_on" >= date '1900-01-01')
);
--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_owner_resolving_event_fk" FOREIGN KEY ("owner_id","vehicle_id","resolved_by_event_id") REFERENCES "public"."service_events"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_owner_event_fk" FOREIGN KEY ("owner_id","vehicle_id","event_id") REFERENCES "public"."service_events"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_custom_types" ADD CONSTRAINT "maintenance_custom_types_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_owner_custom_type_fk" FOREIGN KEY ("owner_id","custom_type_id") REFERENCES "public"."maintenance_custom_types"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_event_work_items" ADD CONSTRAINT "service_event_work_items_owner_event_fk" FOREIGN KEY ("owner_id","vehicle_id","event_id") REFERENCES "public"."service_events"("owner_id","vehicle_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_event_work_items" ADD CONSTRAINT "service_event_work_items_owner_schedule_fk" FOREIGN KEY ("owner_id","vehicle_id","schedule_id") REFERENCES "public"."maintenance_schedules"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_items_owner_vehicle_status_idx" ON "action_items" USING btree ("owner_id","vehicle_id","status");--> statement-breakpoint
CREATE INDEX "expenses_owner_vehicle_date_idx" ON "expenses" USING btree ("owner_id","vehicle_id","occurred_on");--> statement-breakpoint
CREATE INDEX "expenses_owner_event_idx" ON "expenses" USING btree ("owner_id","vehicle_id","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "maintenance_custom_types_owner_name_unique" ON "maintenance_custom_types" USING btree ("owner_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "maintenance_schedules_active_catalogue_unique" ON "maintenance_schedules" USING btree ("owner_id","vehicle_id","catalogue_key") WHERE "maintenance_schedules"."active" and "maintenance_schedules"."catalogue_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "maintenance_schedules_active_custom_unique" ON "maintenance_schedules" USING btree ("owner_id","vehicle_id","custom_type_id") WHERE "maintenance_schedules"."active" and "maintenance_schedules"."custom_type_id" is not null;--> statement-breakpoint
CREATE INDEX "service_event_work_items_schedule_idx" ON "service_event_work_items" USING btree ("owner_id","vehicle_id","schedule_id");--> statement-breakpoint
CREATE INDEX "service_events_owner_vehicle_date_idx" ON "service_events" USING btree ("owner_id","vehicle_id","occurred_on");--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY[
		'maintenance_custom_types',
		'maintenance_schedules',
		'service_events',
		'service_event_work_items',
		'expenses',
		'action_items'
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
			EXECUTE format('GRANT USAGE ON TYPE expense_category, action_item_kind, action_item_status, action_item_priority TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT ON maintenance_custom_types TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE ON maintenance_schedules TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON service_events, expenses, action_items TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, DELETE ON service_event_work_items TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no maintenance or history responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON maintenance_custom_types, maintenance_schedules, service_events, service_event_work_items, expenses, action_items FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
