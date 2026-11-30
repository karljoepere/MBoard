import {
  BmwConnectionRepository,
  GarageRepository,
  MaintenanceRepository,
  OdometerRepository,
  TelemetryRepository,
  createDatabase
} from "@mboard/db";

import { randomUUID } from "node:crypto";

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

type MaintenanceFixture = "maintenance" | "history" | "actions" | "victim" | "attacker" | "vin";
const maintenanceAccounts = (["desktop", "tablet", "mobile"] as const).flatMap((project) =>
  (["maintenance", "history", "actions", "victim", "attacker", "vin"] as const).map(
    (fixture: MaintenanceFixture) => ({
      email: `e2e-m5-${fixture}-${project}@example.invalid`,
      fixture,
      project
    })
  )
);

/** Synthetic Milestone 5a fixtures; no real intervals, mileages or owner records. */
async function seedMaintenanceFixtures() {
  const garage = new GarageRepository(database.db);
  const odometer = new OdometerRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  for (const account of maintenanceAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    const vehicle = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M5 car",
      vin: account.fixture === "vin" ? "WBAE2EUNV00000001" : null
    });
    await odometer.addManual({
      ownerId,
      vehicleId: vehicle.id,
      km: 64_000,
      measuredAt: new Date("2026-01-10T10:00:00Z")
    });
    if (account.fixture === "vin") {
      // A second vehicle whose VIN was verified by a (now disabled) personal BMW link.
      const verifiedVin = "WBAE2EVRF00000001";
      const locked = await garage.create(ownerId, {
        ...syntheticVehicle,
        model: "Synthetic verified car",
        vin: verifiedVin
      });
      const client = await database.pool.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('mboard.owner_id', $1, true)", [ownerId]);
        const connection = await client.query<{ id: string }>(
          "insert into bmw_connections (owner_id, provider_mode, status, live_enabled) values ($1, 'personal', 'disconnected', false) returning id",
          [ownerId]
        );
        await client.query(
          "insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, enabled, verified_at) values ($1, $2, 'personal', $3, $4, false, '2026-11-27T00:00:00Z')",
          [ownerId, locked.id, connection.rows[0]?.id, verifiedVin]
        );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
      continue;
    }
    if (!["history", "actions", "victim"].includes(account.fixture)) continue;
    const schedule = await maintenance.createSchedule(ownerId, vehicle.id, {
      type: { kind: "catalogue", key: "brake_fluid" },
      intervalKm: null,
      intervalMonths: 24,
      notes: null,
      baselineOn: null,
      baselineKm: null
    });
    if (!schedule.ok) throw new Error("Synthetic schedule could not be created.");
    const event = await maintenance.createEvent(ownerId, vehicle.id, {
      ownershipScope: "owner",
      occurredOnLatest: null,
      odometerPrecision: "exact",
      coverage: "none",
      source: "app",
      sourceReference: null,
      occurredOn: "2026-02-14",
      odometerKm: 63_100,
      performer: "Synthetic Garage",
      notes: null,
      workItems: [
        {
          description: "Synthetic brake fluid flush",
          scheduleId: schedule.value.id,
          performed: true
        }
      ],
      idempotencyKey: randomUUID(),
      expense: {
        category: "maintenance",
        amountCents: 9_500,
        amountPrecision: "exact",
        description: "Synthetic invoice"
      }
    });
    if (!event.ok) throw new Error("Synthetic service event could not be created.");
    if (account.fixture === "victim") {
      const item = await maintenance.createActionItem(ownerId, vehicle.id, {
        kind: "issue",
        title: "Synthetic victim issue",
        status: "open",
        priority: "medium",
        deadlineOn: null,
        estimatedCostCents: null,
        notes: null,
        resolvedByEventId: null,
        idempotencyKey: randomUUID()
      });
      if (!item.ok) throw new Error("Synthetic action item could not be created.");
    }
  }
}

type AttachmentFixture = "attachments" | "messages" | "quota" | "victim" | "attacker";
const attachmentAccounts = (["desktop", "tablet", "mobile"] as const).flatMap((project) =>
  (["attachments", "messages", "quota", "victim", "attacker"] as const).map(
    (fixture: AttachmentFixture) => ({
      email: `e2e-m5b-${fixture}-${project}@example.invalid`,
      fixture
    })
  )
);

/**
 * Synthetic Milestone 5b fixtures: a vehicle with one service event and one action item each.
 * No files are seeded; tests upload synthetic files through the API and UI.
 */
async function seedAttachmentFixtures() {
  const garage = new GarageRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  for (const account of attachmentAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    const vehicle = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M5b car"
    });
    const event = await maintenance.createEvent(ownerId, vehicle.id, {
      ownershipScope: "owner",
      occurredOnLatest: null,
      odometerPrecision: "exact",
      coverage: "none",
      source: "app",
      sourceReference: null,
      occurredOn: "2026-03-14",
      odometerKm: 63_500,
      performer: "Synthetic Garage",
      notes: null,
      workItems: [{ description: "Synthetic oil service", scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: {
        category: "maintenance",
        amountCents: 12_000,
        amountPrecision: "exact",
        description: "Synthetic payment"
      }
    });
    if (!event.ok) throw new Error("Synthetic attachment event could not be created.");
    const item = await maintenance.createActionItem(ownerId, vehicle.id, {
      kind: "task",
      title: "Synthetic attachment task",
      status: "open",
      priority: "medium",
      deadlineOn: null,
      estimatedCostCents: null,
      notes: null,
      resolvedByEventId: null,
      idempotencyKey: randomUUID()
    });
    if (!item.ok) throw new Error("Synthetic attachment action item could not be created.");
  }
}

type ProvenanceFixture = "history" | "forms";
const provenanceAccounts = (["desktop", "tablet", "mobile"] as const).flatMap((project) =>
  (["history", "forms"] as const).map((fixture: ProvenanceFixture) => ({
    email: `e2e-m5c-${fixture}-${project}@example.invalid`,
    fixture
  }))
);

/**
 * Synthetic Milestone 5c fixtures: previous-owner jobs, date ranges, approximate odometers and
 * amounts, coverage and imported-style provenance ("history"), and an empty vehicle for the
 * new form fields ("forms"). All values are invented for the tests.
 */
async function seedProvenanceFixtures() {
  const garage = new GarageRepository(database.db);
  const odometer = new OdometerRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  const exactEvent = {
    ownershipScope: "owner",
    occurredOnLatest: null,
    odometerPrecision: "exact",
    coverage: "none",
    source: "app",
    sourceReference: null,
    notes: null,
    expense: null
  } as const;
  for (const account of provenanceAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    const vehicle = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M5c car"
    });
    await odometer.addManual({
      ownerId,
      vehicleId: vehicle.id,
      km: 64_000,
      measuredAt: new Date("2026-01-10T10:00:00Z")
    });
    if (account.fixture !== "history") continue;
    const schedule = await maintenance.createSchedule(ownerId, vehicle.id, {
      type: { kind: "catalogue", key: "engine_oil_filter" },
      intervalKm: 10_000,
      intervalMonths: 12,
      notes: null,
      baselineOn: null,
      baselineKm: null
    });
    if (!schedule.ok) throw new Error("Synthetic M5c schedule could not be created.");
    const events = [
      {
        ...exactEvent,
        ownershipScope: "previous_owner",
        occurredOn: "2019-05-14",
        odometerKm: 21_000,
        performer: "Synthetic Dealer",
        source: "bmw_service_report",
        workItems: [{ description: "Synthetic inspection", scheduleId: null, performed: true }]
      },
      {
        ...exactEvent,
        ownershipScope: "previous_owner",
        occurredOn: "2020-06-01",
        occurredOnLatest: "2020-06-30",
        odometerKm: 32_000,
        odometerPrecision: "approximate",
        performer: "Synthetic Dealer",
        coverage: "warranty",
        source: "bmw_service_report",
        workItems: [{ description: "Synthetic warranty repair", scheduleId: null, performed: true }]
      },
      {
        ...exactEvent,
        occurredOn: "2025-12-01",
        occurredOnLatest: "2025-12-31",
        odometerKm: 61_500,
        odometerPrecision: "approximate",
        performer: "Synthetic Workshop",
        source: "invoice",
        sourceReference: "Synthetic invoice 1001",
        workItems: [
          { description: "Synthetic oil service", scheduleId: schedule.value.id, performed: true }
        ],
        expense: {
          category: "maintenance",
          amountCents: 104_000,
          amountPrecision: "approximate",
          description: "Synthetic service payment"
        }
      },
      {
        ...exactEvent,
        occurredOn: "2026-02-10",
        odometerKm: 63_000,
        performer: "Synthetic Glass",
        coverage: "insurance",
        workItems: [{ description: "Synthetic windscreen", scheduleId: null, performed: true }]
      }
    ] as const;
    for (const event of events) {
      const created = await maintenance.createEvent(ownerId, vehicle.id, {
        ...event,
        workItems: [...event.workItems],
        idempotencyKey: randomUUID()
      });
      if (!created.ok) throw new Error("Synthetic M5c event could not be created.");
    }
    const expense = await maintenance.createExpense(ownerId, vehicle.id, {
      occurredOn: "2025-03-01",
      occurredOnLatest: "2025-05-31",
      category: "wheels_tires",
      amountCents: 80_000,
      amountPrecision: "exact",
      description: "Synthetic tyre set",
      eventId: null,
      source: "owner_record",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    if (!expense.ok) throw new Error("Synthetic M5c expense could not be created.");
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
    await seedMaintenanceFixtures();
    await seedAttachmentFixtures();
    await seedProvenanceFixtures();
    process.stdout.write("Seeded isolated synthetic E2E accounts.\n");
  } finally {
    await database.pool.end();
  }
}

void main();
