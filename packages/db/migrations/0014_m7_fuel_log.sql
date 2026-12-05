CREATE TYPE "public"."fuel_chain" AS ENUM('circle_k', 'neste', 'olerex', 'alexela', 'terminal', 'other');--> statement-breakpoint
CREATE TYPE "public"."fuel_grade" AS ENUM('98', '95', 'diesel');--> statement-breakpoint
CREATE TABLE "fuel_stations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"chain" "fuel_chain" NOT NULL,
	"location" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fuel_stations_owner_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "fuel_stations_location_valid" CHECK (length("fuel_stations"."location") between 1 and 60 and "fuel_stations"."location" = regexp_replace(btrim("fuel_stations"."location"), '[[:space:]]+', ' ', 'g') and "fuel_stations"."location" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
CREATE TABLE "refuels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"refuelled_at" timestamp with time zone NOT NULL,
	"grade" "fuel_grade" NOT NULL,
	"litres" numeric(5, 2) NOT NULL,
	"total_cents" integer NOT NULL,
	"expense_id" uuid NOT NULL,
	"expense_category" "expense_category" DEFAULT 'fuel' NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refuels_expense_unique" UNIQUE("expense_id"),
	CONSTRAINT "refuels_owner_idempotency_unique" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "refuels_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "refuels_expense_category_fuel" CHECK ("refuels"."expense_category" = 'fuel'),
	CONSTRAINT "refuels_litres_valid" CHECK ("refuels"."litres" > 0 and "refuels"."litres" <= 200),
	CONSTRAINT "refuels_total_valid" CHECK ("refuels"."total_cents" between 1 and 100000),
	CONSTRAINT "refuels_time_plausible" CHECK ("refuels"."refuelled_at" >= timestamptz '1900-01-01 00:00:00+00')
);
--> statement-breakpoint
ALTER TABLE "fuel_stations" ADD CONSTRAINT "fuel_stations_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refuels" ADD CONSTRAINT "refuels_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refuels" ADD CONSTRAINT "refuels_owner_station_fk" FOREIGN KEY ("owner_id","station_id") REFERENCES "public"."fuel_stations"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_owner_vehicle_id_category_unique" UNIQUE("owner_id","vehicle_id","id","category");--> statement-breakpoint
ALTER TABLE "refuels" ADD CONSTRAINT "refuels_owner_expense_fk" FOREIGN KEY ("owner_id","vehicle_id","expense_id","expense_category") REFERENCES "public"."expenses"("owner_id","vehicle_id","id","category") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fuel_stations_owner_chain_location_unique" ON "fuel_stations" USING btree ("owner_id","chain",lower("location"));--> statement-breakpoint
CREATE INDEX "refuels_owner_vehicle_time_idx" ON "refuels" USING btree ("owner_id","vehicle_id","refuelled_at");--> statement-breakpoint
CREATE INDEX "refuels_owner_station_idx" ON "refuels" USING btree ("owner_id","station_id");--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY['fuel_stations', 'refuels']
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
			EXECUTE format('GRANT USAGE ON TYPE fuel_chain, fuel_grade TO %I', role_name);
			-- Stations are created and renamed, never deleted in M7.
			EXECUTE format('GRANT SELECT, INSERT, UPDATE ON fuel_stations TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON refuels TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no fuel responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON fuel_stations, refuels FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
