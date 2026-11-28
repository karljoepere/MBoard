import { GarageRepository, OdometerRepository } from "@mboard/db";

import { auth } from "../lib/auth";
import { database } from "../lib/server/database";
import { getServerEnvironment } from "../lib/server/env";

const environment = getServerEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("E2E fixture seeding is allowed only with APP_ENV=test.");

const password = "E2E-synthetic-password-123";
const accounts = [
  { email: "e2e-shell-desktop@example.invalid", vehicle: true },
  { email: "e2e-shell-mobile@example.invalid", vehicle: true },
  { email: "e2e-workflow-desktop@example.invalid", vehicle: false },
  { email: "e2e-workflow-mobile@example.invalid", vehicle: false },
  { email: "e2e-isolation-owner-desktop@example.invalid", vehicle: true },
  { email: "e2e-isolation-owner-mobile@example.invalid", vehicle: true },
  { email: "e2e-isolation-attacker-desktop@example.invalid", vehicle: false },
  { email: "e2e-isolation-attacker-mobile@example.invalid", vehicle: false },
  { email: "e2e-security-desktop@example.invalid", vehicle: false },
  { email: "e2e-security-mobile@example.invalid", vehicle: false },
  { email: "e2e-sessions-desktop@example.invalid", vehicle: false },
  { email: "e2e-sessions-mobile@example.invalid", vehicle: false },
  { email: "e2e-odometer-desktop@example.invalid", vehicle: true, bmwReading: true },
  { email: "e2e-odometer-mobile@example.invalid", vehicle: true, bmwReading: true }
] as const;

async function main() {
  try {
    for (const account of accounts) {
      const result = await auth.api.signUpEmail({
        body: { email: account.email, name: "Synthetic E2E User", password },
        headers: new Headers({
          "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET,
          "x-real-ip": "192.0.2.20"
        })
      });
      await database.pool.query(
        "update users set application_access_enabled = true where id = $1",
        [result.user.id]
      );
      const verificationRows = await database.pool.query<{ action_url: string }>(
        "select action_url from development_emails where recipient = $1 and purpose = 'email-verification' order by created_at desc limit 1",
        [account.email]
      );
      const actionUrl = verificationRows.rows[0]?.action_url;
      if (!actionUrl) throw new Error(`Verification capture missing for ${account.email}.`);
      const verification = await auth.handler(
        new Request(actionUrl, {
          headers: { "x-real-ip": "192.0.2.20" },
          redirect: "manual"
        })
      );
      if (![302, 303, 307].includes(verification.status))
        throw new Error(`Verification failed for ${account.email}.`);
      if (account.vehicle) {
        const garage = new GarageRepository(database.db);
        const vehicle = await garage.create(result.user.id, {
          registrationNumber: null,
          vin: null,
          model: "Demo BMW M2",
          chassis: "F87",
          modelYear: 2020,
          engine: null,
          fuelType: null,
          preferredFuelGrade: null,
          fuelTankLiters: null,
          acquiredOn: null,
          acquisitionKm: null,
          acquisitionPriceEurCents: null
        });
        await new OdometerRepository(database.db).addManual({
          ownerId: result.user.id,
          vehicleId: vehicle.id,
          km: 64_000,
          measuredAt: new Date("2026-01-10T10:00:00Z")
        });
        if ("bmwReading" in account && account.bmwReading) {
          const client = await database.pool.connect();
          try {
            await client.query("begin");
            await client.query("select set_config('mboard.owner_id', $1, true)", [result.user.id]);
            await client.query(
              `insert into odometer_readings
                (owner_id, vehicle_id, km, measured_at, provenance, review_status, created_by_user_id)
               values ($1, $2, $3, $4, 'bmw', 'needs_review', $1)`,
              [result.user.id, vehicle.id, 64_010, new Date("2026-01-10T11:00:00Z")]
            );
            await client.query("commit");
          } catch (error) {
            await client.query("rollback");
            throw error;
          } finally {
            client.release();
          }
        }
      }
    }
    process.stdout.write("Seeded isolated synthetic E2E accounts.\n");
  } finally {
    await database.pool.end();
  }
}

void main();
