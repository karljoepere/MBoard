import { resolve } from "node:path";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import { createDatabase } from "../client";
import { readDatabaseEnvironment } from "../config";
import { waitForDatabase } from "./wait";

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("Refusing to reset a database unless APP_ENV=test.");
const connectionString = environment.DATABASE_MIGRATION_URL;
if (!connectionString || new URL(connectionString).pathname !== "/mboard_test") {
  throw new Error("Refusing to reset anything except the exact mboard_test database.");
}

await waitForDatabase(connectionString);
const administrativePool = new Pool({ connectionString, max: 1 });
try {
  const identity = await administrativePool.query<{
    current_database: string;
    current_user: string;
  }>("select current_database(), current_user");
  if (
    identity.rows[0]?.current_database !== "mboard_test" ||
    identity.rows[0]?.current_user !== decodeURIComponent(new URL(connectionString).username)
  ) {
    throw new Error("Connected database identity did not match the guarded test configuration.");
  }
  await administrativePool.query(
    "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
  );
} finally {
  await administrativePool.end();
}

const { db, pool } = createDatabase(connectionString);
try {
  await migrate(db, { migrationsFolder: resolve(import.meta.dirname, "../../migrations") });
  process.stdout.write(
    "Reset the isolated integration-test database and applied fresh migrations.\n"
  );
} finally {
  await pool.end();
}
