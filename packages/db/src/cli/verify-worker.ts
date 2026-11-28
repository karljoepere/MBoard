import { z } from "zod";

import { createDatabase } from "../client";

const input = z
  .object({
    APP_ENV: z.enum(["development", "test"]),
    DATABASE_MIGRATION_URL: z.string().url(),
    DATABASE_WORKER_URL: z.string().url()
  })
  .parse(process.env);

const expectedDatabase = input.APP_ENV === "test" ? "mboard_test" : "mboard_dev";
const expectedRole = input.APP_ENV === "test" ? "mboard_test_worker" : "mboard_worker";
const administrative = createDatabase(input.DATABASE_MIGRATION_URL);
const worker = createDatabase(input.DATABASE_WORKER_URL);
try {
  const aggregate = await administrative.pool.query<{
    users: number;
    vehicles: number;
    odometer: number;
    migration_id: number;
    migration_ids: number[];
  }>(`
    select
      (select count(1)::int from users) as users,
      (select count(1)::int from vehicles) as vehicles,
      (select count(1)::int from odometer_readings) as odometer,
      (select coalesce(max(id), 0)::int from drizzle.__drizzle_migrations) as migration_id,
      (select coalesce(array_agg(id order by id), '{}') from drizzle.__drizzle_migrations) as migration_ids
  `);
  const identity = await worker.pool.query<{
    current_user: string;
    current_database: string;
    can_update_vehicles: boolean;
  }>(`
    select current_user,
           current_database() as current_database,
           has_table_privilege(current_user, 'vehicles', 'update') as can_update_vehicles
  `);
  const workerState = identity.rows[0];
  if (
    workerState?.current_user !== expectedRole ||
    workerState.current_database !== expectedDatabase ||
    workerState.can_update_vehicles
  )
    throw new Error("Worker identity or least-privilege verification failed.");
  process.stdout.write(
    `${JSON.stringify({ ...aggregate.rows[0], worker: expectedRole, database: expectedDatabase, canUpdateVehicles: false })}\n`
  );
} finally {
  await Promise.all([administrative.pool.end(), worker.pool.end()]);
}
