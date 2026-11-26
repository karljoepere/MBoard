import { createDatabase } from "../client";
import { readDatabaseEnvironment } from "../config";
import { selectedVehiclePreferences, users, vehicles } from "../schema";
import { sql } from "drizzle-orm";

const environment = readDatabaseEnvironment();
if (environment.APP_ENV === "production")
  throw new Error("The fictional demo seed is disabled in production.");

const demoUserId = "00000000-0000-4000-8000-000000000001";
const demoVehicleId = "00000000-0000-4000-8000-000000000002";
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl) throw new Error("DATABASE_MIGRATION_URL is required for the demo seed.");
const { db, pool } = createDatabase(migrationUrl);

try {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('mboard.owner_id', ${demoUserId}, true)`);
    await tx
      .insert(users)
      .values({
        id: demoUserId,
        name: "Fictional Demo Owner",
        email: "demo-owner@example.invalid",
        emailVerified: false
      })
      .onConflictDoNothing({ target: users.id });
    await tx
      .insert(vehicles)
      .values({
        id: demoVehicleId,
        ownerId: demoUserId,
        nickname: "Fictional demo car",
        model: "Demo BMW M2",
        chassis: "F87",
        modelYear: 2020
      })
      .onConflictDoNothing({ target: vehicles.id });
    await tx
      .insert(selectedVehiclePreferences)
      .values({ ownerId: demoUserId, vehicleId: demoVehicleId })
      .onConflictDoNothing({ target: selectedVehiclePreferences.ownerId });
  });
  process.stdout.write("Seeded the isolated fictional demo tenant (no login credentials).\n");
} finally {
  await pool.end();
}
