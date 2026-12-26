import { createDatabase } from "../packages/db/src/client";
import { startWorker } from "../apps/worker/src/index";

if (
  process.env.APP_ENV !== "development" ||
  process.env.BMW_PROVIDER !== "mock" ||
  process.env.BMW_PERSONAL_ENABLED !== "false" ||
  !process.env.DATABASE_MIGRATION_URL
)
  throw new Error("Local worker smoke test requires development mock mode with personal disabled.");

const administrative = createDatabase(process.env.DATABASE_MIGRATION_URL);
try {
  const snapshot = async () => {
    const result = await administrative.pool.query<{
      connections: number;
      links: number;
      samples: number;
      odometer: number;
      pending_syncs: number;
    }>(`
      select
        (select count(1)::int from bmw_connections) as connections,
        (select count(1)::int from bmw_vehicle_links) as links,
        (select count(1)::int from telemetry_samples) as samples,
        (select count(1)::int from odometer_readings) as odometer,
        (select count(1)::int from sync_runs where status in ('requested', 'running')) as pending_syncs
    `);
    return result.rows[0]!;
  };
  const before = await snapshot();
  if (before.pending_syncs !== 0)
    throw new Error("Development worker smoke test refused because sync work is pending.");
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 250);
  try {
    // Reminders would claim today's email and capture it, which is a persistent change.
    await startWorker(
      { ...process.env, MBOARD_REMINDERS: "off" },
      { signal: abort.signal, idlePollMs: 25 }
    );
  } finally {
    clearTimeout(timeout);
  }
  const after = await snapshot();
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error("Development worker startup changed persistent application data.");
  process.stdout.write(
    "Development worker started and stopped in mock mode without creating connections or changing persistent records.\n"
  );
} finally {
  await administrative.pool.end();
}
