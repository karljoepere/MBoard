DROP POLICY "sync_runs_worker_claim_update_policy" ON "sync_runs";--> statement-breakpoint
CREATE POLICY "sync_runs_worker_claim_update_policy" ON "sync_runs"
  FOR UPDATE
  USING (current_user IN ('mboard_worker', 'mboard_test_worker') AND status IN ('requested','running'))
  WITH CHECK (current_user IN ('mboard_worker', 'mboard_test_worker') AND status IN ('running','failed'));
