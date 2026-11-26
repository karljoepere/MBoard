import { resolve } from "node:path";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import { createDatabase } from "../client";
import { readDatabaseEnvironment } from "../config";

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("Refusing to reset a database unless APP_ENV=test.");
const connectionString = environment.DATABASE_MIGRATION_URL;
if (!connectionString || !new URL(connectionString).pathname.endsWith("_test")) {
  throw new Error("Refusing to reset a database whose migration URL does not end in _test.");
}

const administrativePool = new Pool({ connectionString, max: 1 });
try {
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
