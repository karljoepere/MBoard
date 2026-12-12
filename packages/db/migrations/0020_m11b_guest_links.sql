-- Milestone 11b (ADR-025): guest links. Two new tables with forced RLS, the function that finds a
-- link by the hash of its secret, and delete_archived_vehicle extended by the two tables. Additive:
-- no existing row, column, policy or grant changes.
CREATE TABLE "guest_link_albums" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"guest_link_id" uuid NOT NULL,
	"album_id" uuid NOT NULL,
	CONSTRAINT "guest_link_albums_pk" PRIMARY KEY("guest_link_id","album_id")
);
--> statement-breakpoint
CREATE TABLE "guest_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"include_vin" boolean NOT NULL,
	"include_factory" boolean NOT NULL,
	"include_history" boolean NOT NULL,
	"include_maintenance" boolean NOT NULL,
	"include_modifications" boolean NOT NULL,
	"include_wheels_tires" boolean NOT NULL,
	"include_costs" boolean NOT NULL,
	"include_documents" boolean NOT NULL,
	"include_photo_places" boolean NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_links_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "guest_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "guest_links_name_valid" CHECK (length("guest_links"."name") between 1 and 60 and "guest_links"."name" = btrim("guest_links"."name") and "guest_links"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "guest_links_token_hash_valid" CHECK ("guest_links"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "guest_links_expiry_valid" CHECK ("guest_links"."expires_at" > "guest_links"."created_at" and "guest_links"."expires_at" <= "guest_links"."created_at" + interval '720 hours 5 minutes'),
	CONSTRAINT "guest_links_view_count_valid" CHECK ("guest_links"."view_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "guest_link_albums" ADD CONSTRAINT "guest_link_albums_link_fk" FOREIGN KEY ("owner_id","vehicle_id","guest_link_id") REFERENCES "public"."guest_links"("owner_id","vehicle_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_link_albums" ADD CONSTRAINT "guest_link_albums_album_fk" FOREIGN KEY ("owner_id","vehicle_id","album_id") REFERENCES "public"."gallery_albums"("owner_id","vehicle_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_links" ADD CONSTRAINT "guest_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_links" ADD CONSTRAINT "guest_links_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_link_albums_album_idx" ON "guest_link_albums" USING btree ("owner_id","vehicle_id","album_id");--> statement-breakpoint
CREATE INDEX "guest_links_owner_created_idx" ON "guest_links" USING btree ("owner_id","created_at");--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY['guest_links', 'guest_link_albums']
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
-- Finds the link with this secret hash for a guest who isn't signed in: the only read that isn't
-- in an owner's context. No row for an unknown, expired or revoked link or an archived vehicle, so
-- the caller can't tell them apart. Like storage_usage_by_owner it looks inside each owner's own
-- context, because RLS is forced for the tables' owner too; every owner is visited whether or not
-- the link was found, and the caller's mboard.owner_id is restored before returning (an error
-- rolls it back). It changes no row: views are counted separately, in the owner's context.
CREATE FUNCTION public.resolve_guest_link(p_token_hash text)
RETURNS TABLE (
	link_id uuid,
	owner_id uuid,
	vehicle_id uuid,
	expires_at timestamptz,
	include_vin boolean,
	include_factory boolean,
	include_history boolean,
	include_maintenance boolean,
	include_modifications boolean,
	include_wheels_tires boolean,
	include_costs boolean,
	include_documents boolean,
	include_photo_places boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_owner uuid;
	v_previous text := coalesce(pg_catalog.current_setting('mboard.owner_id', true), '');
BEGIN
	FOR v_owner IN SELECT u.id FROM public.users AS u ORDER BY u.id
	LOOP
		PERFORM pg_catalog.set_config('mboard.owner_id', v_owner::text, true);
		RETURN QUERY
		SELECT l.id, l.owner_id, l.vehicle_id, l.expires_at, l.include_vin, l.include_factory,
			l.include_history, l.include_maintenance, l.include_modifications,
			l.include_wheels_tires, l.include_costs, l.include_documents, l.include_photo_places
		FROM public.guest_links AS l
		JOIN public.vehicles AS v ON v.owner_id = l.owner_id AND v.id = l.vehicle_id
		WHERE l.owner_id = v_owner
			AND l.token_hash = p_token_hash
			AND l.revoked_at IS NULL
			AND l.expires_at > pg_catalog.now()
			AND v.archived_at IS NULL;
	END LOOP;
	PERFORM pg_catalog.set_config('mboard.owner_id', v_previous, true);
END;
$$;--> statement-breakpoint
-- The whole function from 0019; the only change is the guest link section.
CREATE OR REPLACE FUNCTION public.delete_archived_vehicle(p_vehicle_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_owner uuid := nullif(pg_catalog.current_setting('mboard.owner_id', true), '')::uuid;
	v_found boolean;
	v_archived_at timestamptz;
	v_storage_keys text[] := ARRAY[]::text[];
	v_keys text[];
	v_count bigint;
	v_deleted jsonb := '{}'::jsonb;
BEGIN
	IF v_owner IS NULL THEN
		RAISE EXCEPTION 'An owner context is required.' USING ERRCODE = 'MB401';
	END IF;

	SELECT true, v.archived_at INTO v_found, v_archived_at
	FROM public.vehicles AS v
	WHERE v.owner_id = v_owner AND v.id = p_vehicle_id
	FOR UPDATE;
	IF v_found IS NOT TRUE THEN
		RAISE EXCEPTION 'Vehicle not found.' USING ERRCODE = 'MB404';
	END IF;
	IF v_archived_at IS NULL THEN
		RAISE EXCEPTION 'The vehicle is not archived.' USING ERRCODE = 'MB409';
	END IF;

	-- Any BMW history refuses the deletion (deferred: worker-owned tables and the VIN lock).
	IF EXISTS (SELECT 1 FROM public.bmw_vehicle_links AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id)
		OR EXISTS (SELECT 1 FROM public.bmw_authorization_attempts AS t WHERE t.owner_id = v_owner AND t.intended_vehicle_id = p_vehicle_id)
		OR EXISTS (SELECT 1 FROM public.telemetry_latest AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id)
		OR EXISTS (SELECT 1 FROM public.telemetry_samples AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id)
		OR EXISTS (SELECT 1 FROM public.telemetry_raw AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id)
		OR EXISTS (SELECT 1 FROM public.telemetry_availability AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id)
		OR EXISTS (SELECT 1 FROM public.sync_runs AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id)
	THEN
		RAISE EXCEPTION 'The vehicle has BMW CarData history.' USING ERRCODE = 'MB423';
	END IF;

	-- File links, then the files' rows (their storage keys are returned to the caller).
	DELETE FROM public.service_event_attachments AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.expense_attachments AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.action_item_attachments AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.tire_set_attachments AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.modification_attachments AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.factory_attachments AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	WITH removed AS (
		DELETE FROM public.attachments AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id
		RETURNING t.storage_key
	)
	SELECT coalesce(pg_catalog.array_agg(removed.storage_key), ARRAY[]::text[]), pg_catalog.count(*)
	INTO v_keys, v_count FROM removed;
	v_storage_keys := v_storage_keys || v_keys;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('attachments', v_count);

	-- Guest links (M11b) and their album choices, before the albums and the vehicle.
	DELETE FROM public.guest_link_albums AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.guest_links AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('guestLinks', v_count);

	-- Gallery: the chosen cover references an album link, so it is cleared first.
	UPDATE public.gallery_albums AS t SET cover_photo_id = NULL
	WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id AND t.cover_photo_id IS NOT NULL;
	DELETE FROM public.gallery_album_photos AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.gallery_albums AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('galleryAlbums', v_count);
	WITH removed AS (
		DELETE FROM public.gallery_photos AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id
		RETURNING t.storage_key, t.thumbnail_storage_key
	)
	SELECT
		coalesce(pg_catalog.array_agg(removed.storage_key), ARRAY[]::text[])
			|| coalesce(pg_catalog.array_agg(removed.thumbnail_storage_key), ARRAY[]::text[]),
		pg_catalog.count(*)
	INTO v_keys, v_count FROM removed;
	v_storage_keys := v_storage_keys || v_keys;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('galleryPhotos', v_count);

	-- Money rows: a refuel references its expense; expenses reference events, tire sets and mods.
	DELETE FROM public.refuels AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('refuels', v_count);
	DELETE FROM public.expenses AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('expenses', v_count);

	DELETE FROM public.action_items AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('actionItems', v_count);
	DELETE FROM public.service_event_work_items AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.service_events AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('serviceEvents', v_count);
	DELETE FROM public.maintenance_schedules AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('maintenanceSchedules', v_count);

	DELETE FROM public.tire_usage_periods AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.tire_sets AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('tireSets', v_count);
	DELETE FROM public.wheel_sets AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('wheelSets', v_count);
	DELETE FROM public.modifications AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('modifications', v_count);

	DELETE FROM public.factory_facts AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.factory_options AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	DELETE FROM public.odometer_readings AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('odometerReadings', v_count);
	DELETE FROM public.selected_vehicle_preferences AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;

	DELETE FROM public.vehicles AS t WHERE t.owner_id = v_owner AND t.id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	IF v_count <> 1 THEN
		RAISE EXCEPTION 'The vehicle was not deleted.' USING ERRCODE = 'MB500';
	END IF;

	RETURN pg_catalog.jsonb_build_object('storageKeys', pg_catalog.to_jsonb(v_storage_keys), 'deleted', v_deleted);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.resolve_guest_link(text), public.delete_archived_vehicle(uuid) FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			-- A link's choices, name and expiry never change: only its revocation and views do.
			EXECUTE format('GRANT SELECT, INSERT, DELETE ON guest_links, guest_link_albums TO %I', role_name);
			EXECUTE format('GRANT UPDATE (revoked_at, view_count, last_viewed_at, updated_at) ON guest_links TO %I', role_name);
			EXECUTE format('GRANT EXECUTE ON FUNCTION public.resolve_guest_link(text), public.delete_archived_vehicle(uuid) TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no guest link responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON guest_links, guest_link_albums FROM %I', role_name);
			EXECUTE format('REVOKE ALL ON FUNCTION public.resolve_guest_link(text), public.delete_archived_vehicle(uuid) FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
