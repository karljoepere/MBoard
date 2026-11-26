import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import { createDatabase } from "../client";
import { readDatabaseEnvironment } from "../config";
import { waitForDatabase } from "./wait";

const environment = readDatabaseEnvironment();
const connectionString = environment.DATABASE_MIGRATION_URL;
if (
  environment.APP_ENV !== "test" ||
  !connectionString ||
  new URL(connectionString).pathname !== "/mboard_test"
) {
  throw new Error("Upgrade migration test is restricted to the exact mboard_test database.");
}

await waitForDatabase(connectionString);
const administrativePool = new Pool({ connectionString, max: 1 });
const migrations = resolve(import.meta.dirname, "../../migrations");
const baseline = await mkdtemp(join(tmpdir(), "mboard-baseline-migrations-"));
try {
  const identity = await administrativePool.query<{ current_database: string }>(
    "select current_database()"
  );
  if (identity.rows[0]?.current_database !== "mboard_test")
    throw new Error("Upgrade migration test database identity mismatch.");
  await administrativePool.query(
    "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
  );
  await mkdir(join(baseline, "meta"));
  for (const filename of [
    "0000_thin_ricochet.sql",
    "0001_complete_bucky.sql",
    "0002_magical_bastion.sql"
  ]) {
    await copyFile(join(migrations, filename), join(baseline, filename));
  }
  const journal = JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
    entries: Array<{ idx: number }>;
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 2);
  await writeFile(join(baseline, "meta", "_journal.json"), JSON.stringify(journal));

  const baselineDatabase = createDatabase(connectionString);
  try {
    await migrate(baselineDatabase.db, { migrationsFolder: baseline });
  } finally {
    await baselineDatabase.pool.end();
  }

  const ownerId = randomUUID();
  const vehicleId = randomUUID();
  const readingId = randomUUID();
  await administrativePool.query(
    "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic Upgrade Owner', 'upgrade-owner@example.invalid', true, true)",
    [ownerId]
  );
  await administrativePool.query(
    "insert into vehicles (id, owner_id, nickname, model) values ($1, $2, 'Legacy nickname', null)",
    [vehicleId, ownerId]
  );
  await administrativePool.query(
    "insert into odometer_readings (id, owner_id, vehicle_id, km, measured_at, provenance, created_by_user_id) values ($1, $2, $3, 12345, '2026-01-01T10:00:00Z', 'manual', $2)",
    [readingId, ownerId, vehicleId]
  );

  const currentDatabase = createDatabase(connectionString);
  try {
    await migrate(currentDatabase.db, { migrationsFolder: migrations })
      .then(() => {
        throw new Error("Migration unexpectedly accepted a missing vehicle model.");
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error) || !error.message.includes("Vehicle model preflight failed"))
          throw error;
      });
  } finally {
    await currentDatabase.pool.end();
  }

  await administrativePool.query("update vehicles set model = 'Synthetic Model' where id = $1", [
    vehicleId
  ]);
  const retryDatabase = createDatabase(connectionString);
  try {
    await migrate(retryDatabase.db, { migrationsFolder: migrations });
  } finally {
    await retryDatabase.pool.end();
  }
  const preserved = await administrativePool.query<{
    id: string;
    owner_id: string;
    model: string;
    odometer_id: string;
  }>(
    "select v.id, v.owner_id, v.model, o.id as odometer_id from vehicles v join odometer_readings o on o.owner_id = v.owner_id and o.vehicle_id = v.id where v.id = $1",
    [vehicleId]
  );
  if (
    preserved.rows[0]?.id !== vehicleId ||
    preserved.rows[0]?.owner_id !== ownerId ||
    preserved.rows[0]?.model !== "Synthetic Model" ||
    preserved.rows[0]?.odometer_id !== readingId
  ) {
    throw new Error("Vehicle identity migration did not preserve synthetic relationships.");
  }
  const nicknameColumn = await administrativePool.query(
    "select 1 from information_schema.columns where table_schema = 'public' and table_name = 'vehicles' and column_name = 'nickname'"
  );
  if (nicknameColumn.rowCount !== 0) throw new Error("Vehicle nickname column still exists.");
  process.stdout.write(
    "Verified guarded upgrade migration preflight, nickname removal, and relationship preservation.\n"
  );
} finally {
  await administrativePool.end();
  await rm(baseline, { recursive: true, force: true });
}
