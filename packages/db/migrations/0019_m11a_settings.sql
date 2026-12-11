-- Milestone 11a (ADR-024): three SECURITY DEFINER functions, no table, column or grant change on
-- any table. Each is owned by the migration owner, fixes its search_path, fully qualifies every
-- name, is revoked from PUBLIC and the worker, and is executable by the web runtime roles only.

-- Permanently deletes ONE archived vehicle of the owner in mboard.owner_id. The web role has no
-- DELETE on vehicles or odometer_readings by design, so this function is the only way. The owner
-- comes only from the transaction-local RLS setting, never from a parameter. Children are deleted
-- explicitly in dependency order; a table that references vehicles and is not covered here makes
-- its RESTRICT key fail the whole call. audit_records has no foreign key and is kept.
CREATE FUNCTION public.delete_archived_vehicle(p_vehicle_id uuid)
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
-- Stored bytes per owner for the Administration page: sums only, never a row, name or key. The
-- web service calls it only after verifying an administrator. RLS is forced on both tables for
-- their owner too, so each owner's sum is read inside that owner's own context; the
-- caller's mboard.owner_id is restored before returning (an error rolls it back).
CREATE FUNCTION public.storage_usage_by_owner()
RETURNS TABLE (owner_id uuid, document_bytes bigint, gallery_bytes bigint)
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
		owner_id := v_owner;
		SELECT coalesce(pg_catalog.sum(a.byte_size), 0)::bigint INTO document_bytes
		FROM public.attachments AS a WHERE a.owner_id = v_owner;
		SELECT coalesce(pg_catalog.sum(g.byte_size::bigint + g.thumbnail_byte_size::bigint), 0)::bigint INTO gallery_bytes
		FROM public.gallery_photos AS g WHERE g.owner_id = v_owner;
		RETURN NEXT;
	END LOOP;
	PERFORM pg_catalog.set_config('mboard.owner_id', v_previous, true);
END;
$$;--> statement-breakpoint
-- The journal timestamp of the newest applied migration (one number), for the Health card and the
-- export manifest. The web role has no access to the migrator's drizzle schema and gets none.
CREATE FUNCTION public.latest_applied_migration()
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	RETURN (SELECT pg_catalog.max(m.created_at) FROM drizzle.__drizzle_migrations AS m);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.delete_archived_vehicle(uuid), public.storage_usage_by_owner(), public.latest_applied_migration() FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT EXECUTE ON FUNCTION public.delete_archived_vehicle(uuid), public.storage_usage_by_owner(), public.latest_applied_migration() TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no settings responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON FUNCTION public.delete_archived_vehicle(uuid), public.storage_usage_by_owner(), public.latest_applied_migration() FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
