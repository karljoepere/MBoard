CREATE TABLE "operations_status" (
	"component" text PRIMARY KEY NOT NULL,
	"last_seen_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"failure_code" text,
	"backup_bytes" bigint,
	"version" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operations_status_component_valid" CHECK ("operations_status"."component" in ('worker', 'backup')),
	CONSTRAINT "operations_status_failure_code_valid" CHECK ("operations_status"."failure_code" is null or "operations_status"."failure_code" ~ '^[a-z][a-z0-9_]{0,47}$'),
	CONSTRAINT "operations_status_backup_bytes_valid" CHECK ("operations_status"."backup_bytes" is null or ("operations_status"."component" = 'backup' and "operations_status"."backup_bytes" >= 0)),
	CONSTRAINT "operations_status_version_valid" CHECK ("operations_status"."version" is null or ("operations_status"."component" = 'worker' and "operations_status"."version" ~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$'))
);
--> statement-breakpoint
-- Milestone 12a (ADR-026): operations status for Administration → Health. The table holds no
-- owner data (no owner column), so it has no RLS; access is by grants only. Both rows exist from
-- the start, so every writer only updates.
INSERT INTO public.operations_status (component) VALUES ('worker'), ('backup');--> statement-breakpoint
-- The worker's only write: its own row's heartbeat. SECURITY DEFINER with the 0019 hardening
-- (owned by the migration owner, fixed search_path, qualified names, PUBLIC revoked), so the
-- worker role needs no table privilege and can never touch the backup row.
CREATE FUNCTION public.record_worker_heartbeat(p_version text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	UPDATE public.operations_status AS s
	SET last_seen_at = pg_catalog.now(), version = p_version, updated_at = pg_catalog.now()
	WHERE s.component = 'worker';
END;
$$;--> statement-breakpoint
REVOKE ALL ON public.operations_status FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_worker_heartbeat(text) FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
BEGIN
	-- The web reads the status for administrators; it never writes it.
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('GRANT SELECT ON public.operations_status TO %I', role_name);
			EXECUTE format('REVOKE ALL ON FUNCTION public.record_worker_heartbeat(text) FROM %I', role_name);
		END IF;
	END LOOP;
	-- The worker writes its heartbeat through the function only.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON public.operations_status FROM %I', role_name);
			EXECUTE format('GRANT EXECUTE ON FUNCTION public.record_worker_heartbeat(text) TO %I', role_name);
		END IF;
	END LOOP;
END $$;
