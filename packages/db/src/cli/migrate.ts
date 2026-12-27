import { resolve } from "node:path";

import { migrate } from "drizzle-orm/node-postgres/migrator";

import { createOperationsDatabase } from "../client";
import { readDatabaseEnvironment } from "../config";
import { waitForDatabase } from "./wait";

const environment = readDatabaseEnvironment();
const connectionString = environment.DATABASE_MIGRATION_URL;
if (!connectionString) throw new Error("DATABASE_MIGRATION_URL is required for migrations.");
await waitForDatabase(connectionString);
process.stdout.write("PostgreSQL is ready.\n");

const { db, pool } = createOperationsDatabase(connectionString);
try {
  await migrate(db, { migrationsFolder: resolve(import.meta.dirname, "../../migrations") });
  process.stdout.write(
    `Applied committed migrations to ${new URL(connectionString).pathname.slice(1)}.\n`
  );
} finally {
  await pool.end();
}
