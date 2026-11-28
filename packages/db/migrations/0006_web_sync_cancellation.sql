DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['mboard_app','mboard_test_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT UPDATE ON sync_runs TO %I', role_name);
    END IF;
  END LOOP;
END $$;
