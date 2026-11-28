import {
  BmwConnectionRepository,
  GarageRepository,
  OdometerRepository,
  TelemetryRepository,
  createDatabase
} from "@mboard/db";

import { runWorkerOnce } from "../../worker/src/index";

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

type OverviewFixture = "empty" | "manual" | "mock" | "disconnected";
const overviewAccounts = (["desktop", "tablet", "mobile"] as const).flatMap((project) =>
  (["empty", "manual", "mock", "disconnected"] as const).map((fixture: OverviewFixture) => ({
    email: `e2e-overview-${fixture}-${project}@example.invalid`,
    fixture
  }))
);

const syntheticVehicle = {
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
} as const;

async function createVerifiedUser(email: string): Promise<string> {
  const result = await auth.api.signUpEmail({
    body: { email, name: "Synthetic E2E User", password },
    headers: new Headers({
      "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET,
      "x-real-ip": "192.0.2.20"
    })
  });
  await database.pool.query("update users set application_access_enabled = true where id = $1", [
    result.user.id
  ]);
  const verificationRows = await database.pool.query<{ action_url: string }>(
    "select action_url from development_emails where recipient = $1 and purpose = 'email-verification' order by created_at desc limit 1",
    [email]
  );
  const actionUrl = verificationRows.rows[0]?.action_url;
  if (!actionUrl) throw new Error(`Verification capture missing for ${email}.`);
  const verification = await auth.handler(
    new Request(actionUrl, {
      headers: { "x-real-ip": "192.0.2.20" },
      redirect: "manual"
    })
  );
  if (![302, 303, 307].includes(verification.status))
    throw new Error(`Verification failed for ${email}.`);
  return result.user.id;
}

/** The isolated test worker role; never the development database or the web runtime role. */
function testWorkerUrl(): string {
  const configured = process.env.DATABASE_WORKER_URL;
  if (!configured) throw new Error("E2E mock fixtures require DATABASE_WORKER_URL.");
  const url = new URL(configured);
  if (url.username !== "mboard_test_worker" || url.pathname !== "/mboard_test")
    throw new Error("E2E mock fixtures require the dedicated test worker role and database.");
  return url.toString();
}

async function seedOverviewFixtures() {
  const garage = new GarageRepository(database.db);
  const odometer = new OdometerRepository(database.db);
  const connections = new BmwConnectionRepository(database.db);
  const mockFixtures: Array<{
    ownerId: string;
    vehicleId: string;
    connectionId: string;
    disconnect: boolean;
  }> = [];
  for (const account of overviewAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    if (account.fixture === "empty") continue;
    const vehicle = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M2",
      engine: "S55",
      fuelTankLiters: account.fixture === "manual" ? null : "52.00"
    });
    await odometer.addManual({
      ownerId,
      vehicleId: vehicle.id,
      km: 64_000,
      measuredAt: new Date("2026-01-10T10:00:00Z")
    });
    if (account.fixture === "manual") continue;
    const connection = await connections.createMock(ownerId, vehicle.id);
    if (!connection) throw new Error("Synthetic mock connection could not be created.");
    await connections.requestSync(ownerId, connection.id, vehicle.id);
    mockFixtures.push({
      ownerId,
      vehicleId: vehicle.id,
      connectionId: connection.id,
      disconnect: account.fixture === "disconnected"
    });
  }

  // Process the queued deterministic mock snapshots through the real worker boundary.
  const workerUrl = testWorkerUrl();
  const worker = createDatabase(workerUrl);
  try {
    const dependencies = {
      connections: new BmwConnectionRepository(worker.db),
      telemetry: new TelemetryRepository(worker.db),
      environment: {
        APP_ENV: "test" as const,
        DATABASE_WORKER_URL: workerUrl,
        BMW_PROVIDER: "mock" as const,
        BMW_PERSONAL_ENABLED: false
      },
      keyring: null,
      processId: "e2e-seed-mock-worker",
      ownerGateHash: null
    };
    for (let processed = 0; processed < mockFixtures.length * 2; processed += 1)
      if (!(await runWorkerOnce(dependencies))) break;
  } finally {
    await worker.pool.end();
  }

  const telemetry = new TelemetryRepository(database.db);
  for (const fixture of mockFixtures) {
    const latest = await telemetry.latest(fixture.ownerId, fixture.vehicleId, "mock");
    if (latest.length === 0) throw new Error("Synthetic mock snapshot was not ingested.");
    if (
      fixture.disconnect &&
      !(await connections.disconnect(fixture.ownerId, fixture.connectionId))
    )
      throw new Error("Synthetic mock connection could not be disconnected.");
  }
}

async function main() {
  try {
    for (const account of accounts) {
      const userId = await createVerifiedUser(account.email);
      if (account.vehicle) {
        const garage = new GarageRepository(database.db);
        const vehicle = await garage.create(userId, syntheticVehicle);
        await new OdometerRepository(database.db).addManual({
          ownerId: userId,
          vehicleId: vehicle.id,
          km: 64_000,
          measuredAt: new Date("2026-01-10T10:00:00Z")
        });
        if ("bmwReading" in account && account.bmwReading) {
          const client = await database.pool.connect();
          try {
            await client.query("begin");
            await client.query("select set_config('mboard.owner_id', $1, true)", [userId]);
            await client.query(
              `insert into odometer_readings
                (owner_id, vehicle_id, km, measured_at, provenance, review_status, created_by_user_id)
               values ($1, $2, $3, $4, 'bmw', 'needs_review', $1)`,
              [userId, vehicle.id, 64_010, new Date("2026-01-10T11:00:00Z")]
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
    await seedOverviewFixtures();
    process.stdout.write("Seeded isolated synthetic E2E accounts.\n");
  } finally {
    await database.pool.end();
  }
}

void main();
