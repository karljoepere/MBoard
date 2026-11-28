import { z } from "zod";

import { createDatabase } from "../client";

const input = z
  .object({
    DATABASE_MIGRATION_URL: z.string().url(),
    MBOARD_DB_WORKER_USER: z.enum(["mboard_worker", "mboard_test_worker"]),
    MBOARD_DB_WORKER_PASSWORD: z.string().min(24)
  })
  .parse(process.env);

const databaseName = new URL(input.DATABASE_MIGRATION_URL).pathname.replace(/^\//, "");
const expectedRole = databaseName === "mboard_test" ? "mboard_test_worker" : "mboard_worker";
if (input.MBOARD_DB_WORKER_USER !== expectedRole) {
  throw new Error(`Worker role must be ${expectedRole} for database ${databaseName}.`);
}

const { pool } = createDatabase(input.DATABASE_MIGRATION_URL);
try {
  const role = await pool.query<{ exists: boolean }>(
    "select exists(select 1 from pg_roles where rolname = $1) as exists",
    [input.MBOARD_DB_WORKER_USER]
  );
  if (!role.rows[0]?.exists) {
    throw new Error("Worker role does not exist. Apply the current migrations first.");
  }

  const generated = await pool.query<{ statement: string }>(
    "select format('alter role %I login password %L', $1::text, $2::text) as statement",
    [input.MBOARD_DB_WORKER_USER, input.MBOARD_DB_WORKER_PASSWORD]
  );
  const statement = generated.rows[0]?.statement;
  if (!statement) throw new Error("Could not prepare worker role provisioning.");
  await pool.query(statement);
  process.stdout.write(`Provisioned login for ${input.MBOARD_DB_WORKER_USER}.\n`);
} finally {
  await pool.end();
}
