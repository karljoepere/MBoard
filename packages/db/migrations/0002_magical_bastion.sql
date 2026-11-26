ALTER TABLE "users" ADD COLUMN "application_access_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Preserve access for accounts accepted before the explicit admission boundary existed.
-- Every account created after this migration starts denied until invitation consumption or
-- first-administrator promotion enables it transactionally.
UPDATE "users" SET "application_access_enabled" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "odometer_manual_submission_unique" ON "odometer_readings" USING btree ("owner_id","vehicle_id","provenance","measured_at","km");--> statement-breakpoint
DO $$
DECLARE
  runtime_role text;
BEGIN
  FOREACH runtime_role IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', runtime_role);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, accounts, verifications, user_profiles, invitations TO %I', runtime_role);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON vehicles TO %I', runtime_role);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON selected_vehicle_preferences TO %I', runtime_role);
      EXECUTE format('GRANT SELECT, INSERT ON odometer_readings TO %I', runtime_role);
      EXECUTE format('GRANT INSERT ON audit_records TO %I', runtime_role);
      EXECUTE format('GRANT SELECT, INSERT ON development_emails TO %I', runtime_role);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON endpoint_rate_limits TO %I', runtime_role);
    END IF;
  END LOOP;
END $$;
