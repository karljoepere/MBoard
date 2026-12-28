-- Milestone 12g (ADR-031): two functions. The worker's daily clean-up of expired rate-limit rows,
-- and guest links that stop answering when their owner's access is withdrawn. Additive: no table,
-- row, policy or existing grant changes.
CREATE FUNCTION public.delete_expired_rate_limits(p_limit integer)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_deleted integer;
BEGIN
	-- One bounded batch; the caller repeats while a batch is full. A row that a request is just
	-- counting on is left for the next day.
	WITH expired AS (
		SELECT r.ctid AS row_id
		FROM public.endpoint_rate_limits AS r
		WHERE r.expires_at < pg_catalog.now()
		ORDER BY r.expires_at
		LIMIT least(greatest(coalesce(p_limit, 0), 0), 5000)
		FOR UPDATE SKIP LOCKED
	)
	DELETE FROM public.endpoint_rate_limits AS t USING expired WHERE t.ctid = expired.row_id;
	GET DIAGNOSTICS v_deleted = ROW_COUNT;
	RETURN v_deleted;
END;
$$;--> statement-breakpoint
-- The whole function from 0020; the only change is the condition on the owner. Its grants and
-- hardening stay as they are.
CREATE OR REPLACE FUNCTION public.resolve_guest_link(p_token_hash text)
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
	-- Only an admitted owner with a verified address shares anything (M12g).
	FOR v_owner IN
		SELECT u.id FROM public.users AS u
		WHERE u.application_access_enabled AND u.email_verified
		ORDER BY u.id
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
REVOKE ALL ON FUNCTION public.delete_expired_rate_limits(integer) FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON FUNCTION public.delete_expired_rate_limits(integer) FROM %I', role_name);
		END IF;
	END LOOP;
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT EXECUTE ON FUNCTION public.delete_expired_rate_limits(integer) TO %I', role_name);
		END IF;
	END LOOP;
END $$;
