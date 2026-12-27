-- Milestone 12f (ADR-030): BMW reliability and alarms. Three nullable times on bmw_connections, two
-- reminder kinds with a new version of reminder_facts, and the data alarm: one operations_status row
-- and two functions for the worker. Additive: no existing row, policy or grant changes.
ALTER TABLE "operations_status" DROP CONSTRAINT "operations_status_component_valid";--> statement-breakpoint
ALTER TABLE "operations_status" DROP CONSTRAINT "operations_status_failure_code_valid";--> statement-breakpoint
ALTER TABLE "reminder_records" DROP CONSTRAINT "reminder_records_kind_valid";--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD COLUMN "last_stream_disconnected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD COLUMN "status_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD COLUMN "token_refresh_failing_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operations_status" ADD CONSTRAINT "operations_status_component_valid" CHECK ("operations_status"."component" in ('worker', 'backup', 'reminders', 'data_alarm'));--> statement-breakpoint
ALTER TABLE "operations_status" ADD CONSTRAINT "operations_status_failure_code_valid" CHECK ("operations_status"."failure_code" is null or "operations_status"."failure_code" ~ '^[a-z][a-z0-9_]{0,47}$' or ("operations_status"."component" = 'data_alarm' and "operations_status"."failure_code" ~ '^[a-z][a-z0-9_]{0,47}(,[a-z][a-z0-9_]{0,47}){1,5}$'));--> statement-breakpoint
ALTER TABLE "reminder_records" ADD CONSTRAINT "reminder_records_kind_valid" CHECK ("reminder_records"."kind" in ('maintenance_approaching', 'maintenance_due', 'deadline_approaching', 'deadline_due', 'bmw_reauthorization', 'bmw_reauthorization_followup', 'bmw_sign_in_unfinished', 'bmw_sign_in_unfinished_followup'));--> statement-breakpoint
INSERT INTO public.operations_status (component) VALUES ('data_alarm');--> statement-breakpoint
-- The whole function from 0023; the only change is the BMW part. It still runs with the caller's
-- own rights and RLS, and its grants stay as they are.
CREATE OR REPLACE FUNCTION public.reminder_facts()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
	WITH me AS (
		SELECT nullif(pg_catalog.current_setting('mboard.owner_id', true), '')::uuid AS id
	), active AS (
		SELECT v.id, v.owner_id, v.model, v.created_at
		FROM public.vehicles AS v JOIN me ON v.owner_id = me.id
		WHERE v.archived_at IS NULL
	), broken AS (
		-- A connection that needs the owner: a new sign-in, or (M12f) one that was started and not
		-- finished for an hour. Shown under its first linked active vehicle; an unfinished sign-in
		-- may have no link yet, so then under the vehicle it was started for.
		SELECT c.id, c.status, c.state_version, c.token_version,
			coalesce(c.status_changed_at, c.updated_at) AS since,
			coalesce(
				(
					SELECT a.id FROM public.bmw_vehicle_links AS l
					JOIN active AS a ON a.owner_id = l.owner_id AND a.id = l.vehicle_id
					WHERE l.owner_id = c.owner_id AND l.connection_id = c.id AND l.enabled
					ORDER BY a.created_at, a.id
					LIMIT 1
				),
				CASE WHEN c.status <> 'reauthorization_required' THEN (
					SELECT a.id FROM public.bmw_authorization_attempts AS t
					JOIN active AS a ON a.owner_id = t.owner_id AND a.id = t.intended_vehicle_id
					WHERE t.owner_id = c.owner_id AND t.connection_id = c.id
					ORDER BY t.created_at DESC, t.id
					LIMIT 1
				) END
			) AS vehicle_id
		FROM public.bmw_connections AS c JOIN me ON c.owner_id = me.id
		WHERE c.status = 'reauthorization_required'
			OR (
				c.status IN ('authorization_pending', 'mapping_required')
				AND coalesce(c.status_changed_at, c.updated_at) <= pg_catalog.now() - interval '1 hour'
			)
	)
	SELECT pg_catalog.jsonb_build_object(
		'preferences', pg_catalog.jsonb_build_object(
			'maintenance', coalesce((SELECT p.maintenance FROM public.reminder_preferences AS p JOIN me ON p.owner_id = me.id), true),
			'deadlines', coalesce((SELECT p.deadlines FROM public.reminder_preferences AS p JOIN me ON p.owner_id = me.id), true),
			'bmw', coalesce((SELECT p.bmw FROM public.reminder_preferences AS p JOIN me ON p.owner_id = me.id), true)
		),
		'vehicles', coalesce((
			SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
				'id', a.id,
				'model', a.model,
				'currentKm', (
					-- The app's current odometer: the newest accepted reading.
					SELECT o.km FROM public.odometer_readings AS o
					WHERE o.owner_id = a.owner_id AND o.vehicle_id = a.id AND o.review_status = 'accepted'
					ORDER BY o.measured_at DESC, o.created_at DESC
					LIMIT 1
				),
				'schedules', coalesce((
					SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
						'id', s.id,
						'catalogueKey', s.catalogue_key,
						'customName', t.name,
						'intervalKm', s.interval_km,
						'intervalMonths', s.interval_months,
						'baselineOn', s.baseline_on,
						'baselineKm', s.baseline_km,
						'performed', coalesce((
							SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
								'eventId', e.id,
								'occurredOn', e.occurred_on,
								'occurredOnLatest', e.occurred_on_latest,
								'odometerKm', e.odometer_km,
								'odometerPrecision', e.odometer_precision
							))
							FROM public.service_event_work_items AS w
							JOIN public.service_events AS e ON e.owner_id = w.owner_id AND e.vehicle_id = w.vehicle_id AND e.id = w.event_id
							WHERE w.owner_id = s.owner_id AND w.vehicle_id = s.vehicle_id AND w.schedule_id = s.id AND w.performed
						), '[]'::jsonb)
					) ORDER BY s.created_at, s.id)
					FROM public.maintenance_schedules AS s
					LEFT JOIN public.maintenance_custom_types AS t ON t.owner_id = s.owner_id AND t.id = s.custom_type_id
					WHERE s.owner_id = a.owner_id AND s.vehicle_id = a.id AND s.active
				), '[]'::jsonb),
				'actionItems', coalesce((
					SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
						'id', i.id, 'title', i.title, 'deadlineOn', i.deadline_on
					) ORDER BY i.deadline_on, i.created_at, i.id)
					FROM public.action_items AS i
					WHERE i.owner_id = a.owner_id AND i.vehicle_id = a.id
						AND i.status <> 'completed' AND i.deadline_on IS NOT NULL
				), '[]'::jsonb),
				'bmw', (
					SELECT pg_catalog.jsonb_build_object(
						'id', b.id, 'status', b.status, 'stateVersion', b.state_version,
						'tokenVersion', b.token_version, 'since', b.since
					)
					FROM broken AS b WHERE b.vehicle_id = a.id
					ORDER BY b.id
					LIMIT 1
				)
			) ORDER BY a.created_at, a.id)
			FROM active AS a
		), '[]'::jsonb),
		'records', coalesce((
			SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
				'kind', r.kind,
				'subjectId', r.subject_id,
				'cycleKey', r.cycle_key,
				'recordedOn', r.recorded_on,
				'digestId', r.digest_id
			))
			FROM public.reminder_records AS r
			JOIN active AS a ON a.owner_id = r.owner_id AND a.id = r.vehicle_id
		), '[]'::jsonb)
	);
$$;--> statement-breakpoint
-- What the worker's hourly data alarm looks at: states and times only, without an ID, an owner, a
-- VIN or a token. The worker role can read ready connections, but neither the other states nor the
-- reminder tables, so this is SECURITY DEFINER with the 0019 hardening. Like claim_reminder_digest
-- it works inside each owner's own RLS context and restores the caller's.
CREATE FUNCTION public.data_alarm_facts(p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_previous text := coalesce(pg_catalog.current_setting('mboard.owner_id', true), '');
	v_today date := (p_now AT TIME ZONE 'Europe/Tallinn')::date;
	v_user record;
	v_connections jsonb := '[]'::jsonb;
	v_reminders_failed boolean;
	v_failed boolean;
BEGIN
	-- MBoard's own errors stop a whole pass, so they are on the run's row and not on a user's day.
	-- They are final once the day has passed, and stay so until a run works again.
	SELECT s.failure_code IN ('evaluation_failed', 'claim_failed', 'finish_failed') AND (
			(s.last_seen_at AT TIME ZONE 'Europe/Tallinn')::date < v_today
			OR s.last_success_at < p_now - interval '40 hours'
		)
	INTO v_reminders_failed
	FROM public.operations_status AS s WHERE s.component = 'reminders';
	v_reminders_failed := coalesce(v_reminders_failed, false);

	FOR v_user IN
		SELECT u.id, u.application_access_enabled AND u.email_verified AS admitted
		FROM public.users AS u ORDER BY u.id
	LOOP
		PERFORM pg_catalog.set_config('mboard.owner_id', v_user.id::text, true);
		v_connections := v_connections || coalesce((
			SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
				'status', c.status,
				-- updated_at moves with every lease renewal of a ready connection.
				'since', coalesce(c.status_changed_at, CASE WHEN c.status = 'ready' THEN c.created_at ELSE c.updated_at END),
				'lastDataAt', greatest(c.last_successful_sync_at, (
					SELECT pg_catalog.max(t.updated_at)
					FROM public.telemetry_availability AS t
					JOIN public.bmw_vehicle_links AS l ON l.owner_id = t.owner_id AND l.vehicle_id = t.vehicle_id
					WHERE t.owner_id = c.owner_id AND t.provider_mode = 'personal'
						AND l.connection_id = c.id AND l.enabled
				)),
				'refreshFailingSince', c.token_refresh_failing_since
			) ORDER BY c.id)
			FROM public.bmw_connections AS c
			WHERE c.owner_id = v_user.id AND c.provider_mode = 'personal' AND (
				c.status IN ('reauthorization_required', 'authorization_pending', 'mapping_required')
				-- Data is expected only for a linked vehicle that isn't archived.
				OR (c.status = 'ready' AND EXISTS (
					SELECT 1 FROM public.bmw_vehicle_links AS l
					JOIN public.vehicles AS v ON v.owner_id = l.owner_id AND v.id = l.vehicle_id
					WHERE l.owner_id = c.owner_id AND l.connection_id = c.id AND l.enabled AND v.archived_at IS NULL
				))
			)
		), '[]'::jsonb);

		CONTINUE WHEN v_reminders_failed OR NOT v_user.admitted;
		-- The newest day that is settled: a day whose email will still be tried again doesn't count.
		SELECT CASE d.status
				WHEN 'failed' THEN true
				WHEN 'uncertain' THEN d.failure_code IS DISTINCT FROM 'no_longer_due'
				WHEN 'claimed' THEN d.claim_expires_at <= p_now
				ELSE false
			END
		INTO v_failed
		FROM public.reminder_digests AS d
		WHERE d.owner_id = v_user.id
			AND (d.digest_on < v_today OR d.attempts >= 6 OR d.status IN ('sent', 'nothing'))
		ORDER BY d.digest_on DESC
		LIMIT 1;
		v_reminders_failed := coalesce(v_failed, false);
	END LOOP;
	PERFORM pg_catalog.set_config('mboard.owner_id', v_previous, true);
	RETURN pg_catalog.jsonb_build_object('connections', v_connections, 'remindersFailed', v_reminders_failed);
END;
$$;--> statement-breakpoint
-- Administration → Health: the result of the last check. No code: everything was fine.
CREATE FUNCTION public.record_data_alarm(p_now timestamptz, p_failure_code text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	UPDATE public.operations_status AS s
	SET last_seen_at = p_now,
		last_success_at = CASE WHEN p_failure_code IS NULL THEN p_now ELSE s.last_success_at END,
		last_failure_at = CASE WHEN p_failure_code IS NULL THEN s.last_failure_at ELSE p_now END,
		failure_code = p_failure_code,
		updated_at = pg_catalog.now()
	WHERE s.component = 'data_alarm';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION
	public.data_alarm_facts(timestamptz),
	public.record_data_alarm(timestamptz, text)
FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
	worker_functions constant text := 'public.data_alarm_facts(timestamptz), public.record_data_alarm(timestamptz, text)';
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', worker_functions, role_name);
		END IF;
	END LOOP;
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', worker_functions, role_name);
		END IF;
	END LOOP;
END $$;
