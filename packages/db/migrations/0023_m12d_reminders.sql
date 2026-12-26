-- Milestone 12d (ADR-028): email reminders. Three owner-scoped tables with forced RLS, a `reminders`
-- row in operations_status, a nullable column for captured development emails, five functions and
-- delete_archived_vehicle extended by the sent-reminder records. Additive: no existing row, policy
-- or grant changes.
CREATE TABLE "reminder_digests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"digest_on" date NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"claim_token" uuid NOT NULL,
	"claim_expires_at" timestamp with time zone NOT NULL,
	"delivery_key" uuid NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_digests_owner_day_unique" UNIQUE("owner_id","digest_on"),
	CONSTRAINT "reminder_digests_owner_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "reminder_digests_status_valid" CHECK ("reminder_digests"."status" in ('claimed', 'sent', 'failed', 'uncertain', 'nothing')),
	CONSTRAINT "reminder_digests_attempts_valid" CHECK ("reminder_digests"."attempts" between 1 and 6),
	CONSTRAINT "reminder_digests_failure_code_valid" CHECK ("reminder_digests"."failure_code" is null or "reminder_digests"."failure_code" ~ '^[a-z][a-z0-9_]{0,47}$')
);
--> statement-breakpoint
CREATE TABLE "reminder_preferences" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"maintenance" boolean DEFAULT true NOT NULL,
	"maintenance_changed_at" timestamp with time zone,
	"deadlines" boolean DEFAULT true NOT NULL,
	"deadlines_changed_at" timestamp with time zone,
	"bmw" boolean DEFAULT true NOT NULL,
	"bmw_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reminder_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"cycle_key" text NOT NULL,
	"recorded_on" date NOT NULL,
	"digest_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_records_once_unique" UNIQUE("owner_id","kind","subject_id","cycle_key"),
	CONSTRAINT "reminder_records_kind_valid" CHECK ("reminder_records"."kind" in ('maintenance_approaching', 'maintenance_due', 'deadline_approaching', 'deadline_due', 'bmw_reauthorization', 'bmw_reauthorization_followup')),
	CONSTRAINT "reminder_records_cycle_key_valid" CHECK ("reminder_records"."cycle_key" ~ '^[a-z0-9:|-]{1,80}$')
);
--> statement-breakpoint
ALTER TABLE "operations_status" DROP CONSTRAINT "operations_status_component_valid";--> statement-breakpoint
ALTER TABLE "development_emails" ADD COLUMN "body_text" text;--> statement-breakpoint
ALTER TABLE "operations_status" ADD COLUMN "emails_sent" integer;--> statement-breakpoint
ALTER TABLE "reminder_digests" ADD CONSTRAINT "reminder_digests_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_preferences" ADD CONSTRAINT "reminder_preferences_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_records" ADD CONSTRAINT "reminder_records_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_records" ADD CONSTRAINT "reminder_records_owner_digest_fk" FOREIGN KEY ("owner_id","digest_id") REFERENCES "public"."reminder_digests"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reminder_records_owner_vehicle_idx" ON "reminder_records" USING btree ("owner_id","vehicle_id");--> statement-breakpoint
CREATE INDEX "reminder_records_owner_digest_idx" ON "reminder_records" USING btree ("owner_id","digest_id");--> statement-breakpoint
ALTER TABLE "operations_status" ADD CONSTRAINT "operations_status_emails_sent_valid" CHECK ("operations_status"."emails_sent" is null or ("operations_status"."component" = 'reminders' and "operations_status"."emails_sent" >= 0));--> statement-breakpoint
ALTER TABLE "operations_status" ADD CONSTRAINT "operations_status_component_valid" CHECK ("operations_status"."component" in ('worker', 'backup', 'reminders'));--> statement-breakpoint
INSERT INTO public.operations_status (component) VALUES ('reminders');--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY['reminder_preferences', 'reminder_digests', 'reminder_records']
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
-- Everything the reminder rules need about the current owner (mboard.owner_id), and nothing else:
-- no VIN, registration number, note, amount, token or file. It runs with the caller's own rights
-- and RLS: the web calls it for the preview and the switches, claim_reminder_digest for the worker.
CREATE FUNCTION public.reminder_facts()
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
		-- A connection that needs a new sign-in, shown under its first linked active vehicle.
		SELECT DISTINCT ON (c.id) c.id, c.state_version, c.token_version, c.updated_at, a.id AS vehicle_id
		FROM public.bmw_connections AS c
		JOIN public.bmw_vehicle_links AS l ON l.owner_id = c.owner_id AND l.connection_id = c.id AND l.enabled
		JOIN active AS a ON a.owner_id = l.owner_id AND a.id = l.vehicle_id
		WHERE c.status = 'reauthorization_required'
		ORDER BY c.id, a.created_at, a.id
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
						'id', b.id, 'stateVersion', b.state_version, 'tokenVersion', b.token_version, 'since', b.updated_at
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
-- The worker's daily run, one user at a time. Claims the next user whose email for this day is
-- still open and returns the claim, the recipient and that user's facts, or null when nobody is
-- left. SECURITY DEFINER with the 0019 hardening: the worker role gets no privilege on users,
-- schedules, events, action items or the reminder tables. Like resolve_guest_link it works inside
-- each owner's own RLS context and restores the caller's. The caller commits the claim together
-- with the records (record_reminder_digest) before it sends anything.
CREATE FUNCTION public.claim_reminder_digest(p_day date, p_now timestamptz, p_skip uuid[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_previous text := coalesce(pg_catalog.current_setting('mboard.owner_id', true), '');
	v_user record;
	v_digest public.reminder_digests%ROWTYPE;
	v_repeat boolean;
	v_result jsonb;
BEGIN
	FOR v_user IN
		SELECT u.id, u.email FROM public.users AS u
		WHERE u.application_access_enabled AND u.email_verified
			AND NOT (u.id = ANY (coalesce(p_skip, ARRAY[]::uuid[])))
		ORDER BY u.id
	LOOP
		PERFORM pg_catalog.set_config('mboard.owner_id', v_user.id::text, true);
		-- Another worker is on this user, or a switch is being changed: the next run looks again.
		CONTINUE WHEN NOT pg_catalog.pg_try_advisory_xact_lock(
			pg_catalog.hashtextextended('mboard-reminders:' || v_user.id::text, 0)
		);
		SELECT d.* INTO v_digest FROM public.reminder_digests AS d
		WHERE d.owner_id = v_user.id AND d.digest_on = p_day
		FOR UPDATE;
		IF NOT FOUND THEN
			v_repeat := false;
			INSERT INTO public.reminder_digests AS d
				(owner_id, digest_on, status, claim_token, claim_expires_at, delivery_key)
			VALUES (v_user.id, p_day, 'claimed', pg_catalog.gen_random_uuid(),
				p_now + interval '5 minutes', pg_catalog.gen_random_uuid())
			RETURNING d.* INTO v_digest;
		ELSE
			CONTINUE WHEN v_digest.attempts >= 6 OR v_digest.status IN ('sent', 'nothing');
			CONTINUE WHEN v_digest.status = 'claimed' AND v_digest.claim_expires_at > p_now;
			CONTINUE WHEN v_digest.status IN ('failed', 'uncertain')
				AND (v_digest.next_attempt_at IS NULL OR v_digest.next_attempt_at > p_now);
			-- A refused email starts afresh with a new key. One that may have been delivered (or
			-- whose worker stopped after the claim) is repeated with the same key.
			v_repeat := v_digest.status <> 'failed';
			UPDATE public.reminder_digests AS d
			SET status = 'claimed',
				attempts = d.attempts + 1,
				claim_token = pg_catalog.gen_random_uuid(),
				claim_expires_at = p_now + interval '5 minutes',
				delivery_key = CASE WHEN v_repeat THEN d.delivery_key ELSE pg_catalog.gen_random_uuid() END,
				next_attempt_at = NULL,
				failure_code = NULL,
				updated_at = pg_catalog.now()
			WHERE d.owner_id = v_user.id AND d.id = v_digest.id
			RETURNING d.* INTO v_digest;
		END IF;
		v_result := pg_catalog.jsonb_build_object(
			'ownerId', v_user.id,
			'recipient', v_user.email,
			'digestId', v_digest.id,
			'claimToken', v_digest.claim_token,
			'deliveryKey', v_digest.delivery_key,
			'repeat', v_repeat,
			'facts', public.reminder_facts()
		);
		EXIT;
	END LOOP;
	PERFORM pg_catalog.set_config('mboard.owner_id', v_previous, true);
	RETURN v_result;
END;
$$;--> statement-breakpoint
-- Records what goes into the claimed email, in the claim's own transaction. No records: nothing
-- to say today, so the day is done.
CREATE FUNCTION public.record_reminder_digest(p_owner uuid, p_digest uuid, p_claim uuid, p_records jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_previous text := coalesce(pg_catalog.current_setting('mboard.owner_id', true), '');
	v_day date;
	v_count bigint;
BEGIN
	PERFORM pg_catalog.set_config('mboard.owner_id', p_owner::text, true);
	SELECT d.digest_on INTO v_day FROM public.reminder_digests AS d
	WHERE d.owner_id = p_owner AND d.id = p_digest AND d.claim_token = p_claim AND d.status = 'claimed'
	FOR UPDATE;
	IF v_day IS NULL THEN
		RAISE EXCEPTION 'The reminder claim is not held.' USING ERRCODE = 'MB409';
	END IF;
	IF pg_catalog.jsonb_array_length(p_records) = 0 THEN
		UPDATE public.reminder_digests AS d SET status = 'nothing', updated_at = pg_catalog.now()
		WHERE d.owner_id = p_owner AND d.id = p_digest;
	ELSE
		INSERT INTO public.reminder_records
			(owner_id, vehicle_id, kind, subject_id, cycle_key, recorded_on, digest_id)
		SELECT p_owner, r."vehicleId", r.kind, r."subjectId", r."cycleKey", v_day, p_digest
		FROM pg_catalog.jsonb_to_recordset(p_records)
			AS r("vehicleId" uuid, kind text, "subjectId" uuid, "cycleKey" text);
		GET DIAGNOSTICS v_count = ROW_COUNT;
		IF v_count <> pg_catalog.jsonb_array_length(p_records) THEN
			RAISE EXCEPTION 'Not every reminder was recorded.' USING ERRCODE = 'MB500';
		END IF;
	END IF;
	PERFORM pg_catalog.set_config('mboard.owner_id', v_previous, true);
END;
$$;--> statement-breakpoint
-- Ends an attempt. A refused email (`failed`) takes its records back, so the retry (15 minutes
-- later, then doubling, six attempts a day) or the next day sends them; an `uncertain` one keeps
-- them. False when the claim is no longer held.
CREATE FUNCTION public.finish_reminder_digest(
	p_owner uuid, p_digest uuid, p_claim uuid, p_outcome text, p_failure_code text, p_now timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_previous text := coalesce(pg_catalog.current_setting('mboard.owner_id', true), '');
	v_finished boolean;
BEGIN
	IF p_outcome NOT IN ('sent', 'failed', 'uncertain') THEN
		RAISE EXCEPTION 'Unknown reminder outcome.' USING ERRCODE = 'MB400';
	END IF;
	PERFORM pg_catalog.set_config('mboard.owner_id', p_owner::text, true);
	UPDATE public.reminder_digests AS d
	SET status = p_outcome,
		failure_code = CASE WHEN p_outcome = 'sent' THEN NULL ELSE p_failure_code END,
		next_attempt_at = CASE
			WHEN p_outcome = 'sent' OR d.attempts >= 6 THEN NULL
			ELSE p_now + interval '15 minutes' * pg_catalog.power(2, d.attempts - 1)
		END,
		updated_at = pg_catalog.now()
	WHERE d.owner_id = p_owner AND d.id = p_digest AND d.claim_token = p_claim AND d.status = 'claimed';
	v_finished := FOUND;
	IF v_finished AND p_outcome = 'failed' THEN
		DELETE FROM public.reminder_records AS r WHERE r.owner_id = p_owner AND r.digest_id = p_digest;
	END IF;
	PERFORM pg_catalog.set_config('mboard.owner_id', v_previous, true);
	RETURN v_finished;
END;
$$;--> statement-breakpoint
-- Administration → Health: the `reminders` row. Several passes on one day (a retry, a user who got
-- access later) count together, and a pass that sent nothing keeps the time of the day's email.
CREATE FUNCTION public.record_reminder_run(p_day date, p_now timestamptz, p_sent integer, p_failure_code text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	UPDATE public.operations_status AS s
	SET emails_sent = p_sent + CASE
			WHEN (s.last_seen_at AT TIME ZONE 'Europe/Tallinn')::date = p_day THEN coalesce(s.emails_sent, 0)
			ELSE 0
		END,
		last_success_at = CASE
			WHEN p_failure_code IS NOT NULL THEN s.last_success_at
			WHEN p_sent = 0 AND s.last_success_at > coalesce(s.last_failure_at, '-infinity')
				AND (s.last_success_at AT TIME ZONE 'Europe/Tallinn')::date = p_day THEN s.last_success_at
			ELSE p_now
		END,
		last_failure_at = CASE WHEN p_failure_code IS NULL THEN s.last_failure_at ELSE p_now END,
		failure_code = p_failure_code,
		last_seen_at = p_now,
		updated_at = pg_catalog.now()
	WHERE s.component = 'reminders';
END;
$$;--> statement-breakpoint
-- The whole function from 0020; the only change is the reminder records section.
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

	-- Sent and silenced reminders (M12d).
	DELETE FROM public.reminder_records AS t WHERE t.owner_id = v_owner AND t.vehicle_id = p_vehicle_id;
	GET DIAGNOSTICS v_count = ROW_COUNT;
	v_deleted := v_deleted || pg_catalog.jsonb_build_object('reminderRecords', v_count);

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
REVOKE ALL ON public.reminder_preferences, public.reminder_digests, public.reminder_records FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION
	public.reminder_facts(),
	public.claim_reminder_digest(date, timestamptz, uuid[]),
	public.record_reminder_digest(uuid, uuid, uuid, jsonb),
	public.finish_reminder_digest(uuid, uuid, uuid, text, text, timestamptz),
	public.record_reminder_run(date, timestamptz, integer, text),
	public.delete_archived_vehicle(uuid)
FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
	worker_functions constant text := 'public.claim_reminder_digest(date, timestamptz, uuid[]), public.record_reminder_digest(uuid, uuid, uuid, jsonb), public.finish_reminder_digest(uuid, uuid, uuid, text, text, timestamptz), public.record_reminder_run(date, timestamptz, integer, text)';
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			-- Settings: the switches. Records are read for the preview and inserted only as silenced
			-- ones (no digest_id); the web never touches a day's claim.
			EXECUTE format('REVOKE ALL ON reminder_preferences, reminder_digests, reminder_records FROM %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, UPDATE ON reminder_preferences TO %I', role_name);
			EXECUTE format('GRANT SELECT ON reminder_records TO %I', role_name);
			EXECUTE format('GRANT INSERT (owner_id, vehicle_id, kind, subject_id, cycle_key, recorded_on) ON reminder_records TO %I', role_name);
			EXECUTE format('GRANT EXECUTE ON FUNCTION public.reminder_facts(), public.delete_archived_vehicle(uuid) TO %I', role_name);
			EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', worker_functions, role_name);
		END IF;
	END LOOP;
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			-- The daily run works through its functions only. Capture mode (development, tests) also
			-- adds the message to development_emails; the worker can't read that table.
			EXECUTE format('REVOKE ALL ON reminder_preferences, reminder_digests, reminder_records FROM %I', role_name);
			EXECUTE format('REVOKE ALL ON FUNCTION public.reminder_facts(), public.delete_archived_vehicle(uuid) FROM %I', role_name);
			EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', worker_functions, role_name);
			EXECUTE format('GRANT INSERT ON development_emails TO %I', role_name);
		END IF;
	END LOOP;
END $$;
