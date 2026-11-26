import { createDatabase } from "../client";
import { readDatabaseEnvironment } from "../config";

const environment = readDatabaseEnvironment();
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl) throw new Error("DATABASE_MIGRATION_URL is required for migration preflight.");
const database = createDatabase(migrationUrl);

try {
  const result = await database.pool.query<{ count: string }>(
    "select count(*)::text as count from vehicles where model is null or length(btrim(model)) = 0"
  );
  const count = Number(result.rows[0]?.count ?? "0");
  if (count > 0) {
    process.stderr.write(
      `Vehicle model preflight failed: ${count} record(s) require owner correction. No private record contents were read or printed.\n`
    );
    process.exitCode = 1;
  } else {
    process.stdout.write("Vehicle model preflight passed: no records require correction.\n");
  }
} finally {
  await database.pool.end();
}
