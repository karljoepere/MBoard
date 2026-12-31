import {
  BmwConnectionRepository,
  FuelRepository,
  GalleryRepository,
  GarageRepository,
  MaintenanceRepository,
  ModificationRepository,
  OdometerRepository,
  TelemetryRepository,
  TireRepository,
  createDatabase,
  hashGuestSecret
} from "@mboard/db";

import { localCalendarDate } from "@mboard/domain";
import { randomUUID } from "node:crypto";

import { RefreshPauses } from "../../worker/src/bmw-tokens";
import { systemClock } from "../../worker/src/clock";
import { runWorkerOnce } from "../../worker/src/index";

import { auth } from "../lib/auth";
import { database } from "../lib/server/database";
import { getServerEnvironment } from "../lib/server/env";
import { LONG_WORD } from "./long-word";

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

type OverviewFixture = "empty" | "manual" | "mock" | "disconnected" | "m5d" | "m6";
const overviewAccounts = (["desktop", "tablet", "mobile"] as const).flatMap((project) =>
  (["empty", "manual", "mock", "disconnected", "m5d", "m6"] as const).map(
    (fixture: OverviewFixture) => ({
      // The M5d account covers every M5d page with one sign-in per project (see seedM5dRecords);
      // the M6 account is a mock-connected car without tire records (wheels-tires.spec.ts).
      email:
        fixture === "m5d" || fixture === "m6"
          ? `e2e-${fixture}-${project}@example.invalid`
          : `e2e-overview-${fixture}-${project}@example.invalid`,
      fixture
    })
  )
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

/** An account that has registered and nothing more: it can't sign in. */
async function createUnverifiedUser(email: string): Promise<string> {
  const result = await auth.api.signUpEmail({
    body: { email, name: "Synthetic E2E User", password },
    headers: new Headers({
      "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET,
      "x-real-ip": "192.0.2.20"
    })
  });
  return result.user.id;
}

async function createVerifiedUser(email: string): Promise<string> {
  const userId = await createUnverifiedUser(email);
  await database.pool.query("update users set application_access_enabled = true where id = $1", [
    userId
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
  return userId;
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
    // M5d garage order: an earlier (first-selected) car, so the selected one must be moved up.
    if (account.fixture === "m5d")
      await garage.create(ownerId, { ...syntheticVehicle, model: "Synthetic other car" });
    const vehicle = await garage.create(ownerId, {
      ...syntheticVehicle,
      model:
        account.fixture === "m5d"
          ? "Synthetic M5d car"
          : account.fixture === "m6"
            ? "Synthetic M6 car"
            : "Synthetic M2",
      engine: "S55",
      fuelTankLiters: account.fixture === "manual" ? null : "52.00"
    });
    if (account.fixture === "m5d") await seedM5dRecords(ownerId, vehicle.id);
    if (account.fixture === "m6") await seedM6Records(ownerId, vehicle.id);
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
        BMW_PERSONAL_ENABLED: false,
        MBOARD_VERSION: "e2e",
        MBOARD_REMINDERS: "off" as const
      },
      keyring: null,
      processId: "e2e-seed-mock-worker",
      ownerGateHash: null,
      startedAt: new Date(),
      clock: systemClock,
      refreshPauses: new RefreshPauses()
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
      tireSetId: null,
      modificationId: null,
      source: "owner_record",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    if (!expense.ok) throw new Error("Synthetic M5c expense could not be created.");
  }
}

/** A long synthetic note so the History detail pane overflows and scrolls on its own. */
const LONG_NOTES = Array.from(
  { length: 30 },
  (_, line) => `Synthetic note line ${line + 1} for the scroll test.`
).join("\n");

/**
 * Synthetic Milestone 5d records on the mock-connected "Synthetic M5d car" (battery card), so one
 * account per project covers History, Maintenance, Overview and My Garage with a single sign-in
 * (Better Auth's shared sign-in limiter caps a whole E2E run at about 100 sign-ins). History: 27
 * owner entries over 2024–2026 (20 per page, "Show more" loads 7) with performers, a same-day tie
 * between an event and an expense, a very long title, a long note and two previous owners' jobs.
 * Action items of every priority, status and deadline kind; one schedule; and a garage with an
 * earlier "Synthetic other car" and an archived car. All values are invented for the tests.
 */
async function seedM5dRecords(ownerId: string, vehicleId: string) {
  const garage = new GarageRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  if (!(await garage.select(ownerId, vehicleId)))
    throw new Error("Synthetic M5d vehicle could not be selected.");
  const archived = await garage.create(ownerId, {
    ...syntheticVehicle,
    model: "Synthetic archived car"
  });
  if (!(await garage.archive(ownerId, archived.id)))
    throw new Error("Synthetic M5d archive failed.");
  const schedule = await maintenance.createSchedule(ownerId, vehicleId, {
    type: { kind: "catalogue", key: "brake_fluid" },
    intervalKm: null,
    intervalMonths: 24,
    notes: null,
    baselineOn: "2026-01-15",
    baselineKm: null
  });
  if (!schedule.ok) throw new Error("Synthetic M5d schedule could not be created.");

  const baseEvent = {
    ownershipScope: "owner",
    occurredOnLatest: null,
    odometerPrecision: "exact",
    coverage: "none",
    source: "app",
    sourceReference: null,
    notes: null,
    expense: null
  } as const;
  // History: 15 events and 12 standalone expenses (27 owner entries) over 2024–2026.
  const monthDay = (index: number) =>
    `${String((index % 11) + 1).padStart(2, "0")}-${String((index % 27) + 1).padStart(2, "0")}`;
  for (let index = 0; index < 15; index += 1) {
    const year = index < 6 ? 2026 : index < 11 ? 2025 : 2024;
    const created = await maintenance.createEvent(ownerId, vehicleId, {
      ...baseEvent,
      occurredOn: index === 0 ? "2026-10-20" : `${year}-${monthDay(index)}`,
      odometerKm: 68_500 - index * 1_000,
      performer: index % 5 === 4 ? null : "Synthetic Kungla",
      notes: index === 1 ? LONG_NOTES : null,
      workItems: [
        {
          description:
            index === 2
              ? "Synthetic very long work description that keeps going to show that a History row title is clamped to two lines while the full text stays in the detail view and the accessible name"
              : `Synthetic service ${index + 1}`,
          scheduleId: null,
          performed: true
        }
      ],
      idempotencyKey: randomUUID(),
      expense:
        index % 3 === 0
          ? {
              category: "maintenance",
              amountCents: 44_800,
              amountPrecision: "exact",
              description: null
            }
          : null
    });
    if (!created.ok) throw new Error("Synthetic M5d event could not be created.");
  }
  for (let index = 0; index < 12; index += 1) {
    const year = index < 4 ? 2026 : index < 9 ? 2025 : 2024;
    const created = await maintenance.createExpense(ownerId, vehicleId, {
      occurredOn: index === 0 ? "2026-10-20" : `${year}-${monthDay(index + 3)}`,
      occurredOnLatest: null,
      category: index % 2 === 0 ? "insurance" : "detailing",
      amountCents: index === 5 ? null : 2_000 + index * 100,
      amountPrecision: "exact",
      description: `Synthetic expense ${index + 1}`,
      eventId: null,
      tireSetId: null,
      modificationId: null,
      source: "app",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    if (!created.ok) throw new Error("Synthetic M5d expense could not be created.");
  }
  for (const occurredOn of ["2019-05-14", "2020-06-01"]) {
    const created = await maintenance.createEvent(ownerId, vehicleId, {
      ...baseEvent,
      ownershipScope: "previous_owner",
      occurredOn,
      odometerKm: 20_000,
      performer: "Synthetic Dealer",
      workItems: [
        { description: "Synthetic earlier inspection", scheduleId: null, performed: true }
      ],
      idempotencyKey: randomUUID()
    });
    if (!created.ok) throw new Error("Synthetic M5d previous-owner event could not be created.");
  }

  const items = [
    {
      kind: "issue",
      title: "Synthetic low scratch",
      priority: "low",
      status: "open",
      deadlineOn: null
    },
    {
      kind: "issue",
      title: "Synthetic medium rattle",
      priority: "medium",
      status: "in_progress",
      deadlineOn: null
    },
    {
      kind: "issue",
      title: "Synthetic high brake squeal",
      priority: "high",
      status: "open",
      deadlineOn: "2026-12-10"
    },
    {
      kind: "task",
      title: "Synthetic medium older wash",
      priority: "medium",
      status: "open",
      deadlineOn: null
    },
    {
      kind: "task",
      title: "Synthetic medium newer wax",
      priority: "medium",
      status: "open",
      deadlineOn: null
    },
    {
      kind: "task",
      title: "Synthetic medium tyre booking",
      priority: "medium",
      status: "open",
      deadlineOn: "2027-01-10"
    },
    {
      kind: "task",
      title: "Synthetic high inspection booking",
      priority: "high",
      status: "open",
      deadlineOn: "2026-12-05"
    },
    {
      kind: "task",
      title: "Synthetic completed polish",
      priority: "high",
      status: "completed",
      deadlineOn: null
    }
  ] as const;
  for (const item of items) {
    const created = await maintenance.createActionItem(ownerId, vehicleId, {
      ...item,
      estimatedCostCents: item.title.includes("brake") ? 12_000 : null,
      notes: item.title.includes("brake") ? "Synthetic note: squeal when cold." : null,
      resolvedByEventId: null,
      idempotencyKey: randomUUID()
    });
    if (!created.ok) throw new Error("Synthetic M5d action item could not be created.");
    // Distinct creation instants keep "newest first" deterministic.
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const m5dOtherAccounts = (["desktop", "tablet", "mobile"] as const).map((project) => ({
  email: `e2e-m5d-other-${project}@example.invalid`
}));

/** A second synthetic M5d owner with one empty vehicle, for the paginated API tenant check. */
async function seedUiPolishFixtures() {
  const garage = new GarageRepository(database.db);
  for (const account of m5dOtherAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    await garage.create(ownerId, { ...syntheticVehicle, model: "Synthetic other owner car" });
  }
}

/**
 * The M6 car's only record: the owner's own service event with an approximate odometer ten days
 * before the run date, so the switch dialog offers it as the nearest known reading.
 */
async function seedM6Records(ownerId: string, vehicleId: string) {
  const created = await new MaintenanceRepository(database.db).createEvent(ownerId, vehicleId, {
    ownershipScope: "owner",
    occurredOn: localCalendarDate(new Date(Date.now() - 10 * 24 * 60 * 60_000)),
    occurredOnLatest: null,
    odometerKm: 64_500,
    odometerPrecision: "approximate",
    coverage: "none",
    source: "app",
    sourceReference: null,
    performer: "Synthetic Kungla",
    notes: null,
    workItems: [{ description: "Synthetic alignment check", scheduleId: null, performed: true }],
    idempotencyKey: randomUUID(),
    expense: null
  });
  if (!created.ok) throw new Error("Synthetic M6 service event could not be created.");
}

const m6OtherAccounts = (["desktop", "tablet", "mobile"] as const).map((project) => ({
  email: `e2e-m6-other-${project}@example.invalid`
}));

/** A second synthetic M6 owner with wheels and a tire set, for forged-identifier checks. */
async function seedTireFixtures() {
  const garage = new GarageRepository(database.db);
  const tires = new TireRepository(database.db);
  for (const account of m6OtherAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    const vehicle = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M6 other car"
    });
    const wheels = await tires.createWheelSet(ownerId, vehicle.id, {
      brand: "Synthetic",
      model: "Other wheels",
      front: { diameterIn: 18, widthIn: 9, offsetMm: 30 },
      rear: { diameterIn: 18, widthIn: 9, offsetMm: 30 },
      frontSpacerMm: 0,
      rearSpacerMm: 0,
      notes: null,
      idempotencyKey: randomUUID()
    });
    if (!wheels.ok) throw new Error("Synthetic M6 wheels could not be created.");
    const set = await tires.createTireSet(ownerId, vehicle.id, {
      brand: "Synthetic",
      model: "Other tires",
      type: "summer",
      front: { widthMm: 245, aspectRatio: 40, rimDiameterIn: 18, marking: null },
      rear: { widthMm: 245, aspectRatio: 40, rimDiameterIn: 18, marking: null },
      wheelSetId: wheels.value.record.id,
      distanceBefore: { kind: "new", km: 0 },
      notes: null,
      idempotencyKey: randomUUID(),
      detachWheelsFromOtherSet: false,
      mount: null,
      today: "2026-01-01"
    });
    if (!set.ok) throw new Error("Synthetic M6 tire set could not be created.");
  }
}

/** M12h: the fuel, gallery and sign-in specs also run in WebKit, with their own accounts. */
const WEBKIT_PROJECTS = ["desktop-webkit", "mobile-webkit"] as const;

const m7Accounts = (["desktop", "mobile", ...WEBKIT_PROJECTS] as const).map((project) => ({
  email: `e2e-m7-${project}@example.invalid`
}));

/**
 * M7 (fuel.spec.ts): one owner per project with a petrol car (selected first, no refuels yet), a
 * diesel car and an electric car, plus one standalone fuel expense on the petrol car that History
 * must keep showing. The petrol car has a mock BMW connection, so its form has no odometer field
 * (M12i; manual-cars.spec.ts covers the form of a car without one). Every amount and name is
 * synthetic.
 */
async function seedFuelFixtures() {
  const garage = new GarageRepository(database.db);
  const connections = new BmwConnectionRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  for (const account of m7Accounts) {
    const ownerId = await createVerifiedUser(account.email);
    const petrol = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M7 petrol car",
      fuelType: "gasoline",
      preferredFuelGrade: "98"
    });
    await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M7 diesel car",
      fuelType: "diesel"
    });
    await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M7 electric car",
      fuelType: "electric"
    });
    const expense = await maintenance.createExpense(ownerId, petrol.id, {
      occurredOn: "2026-02-14",
      occurredOnLatest: null,
      category: "fuel",
      amountCents: 2_500,
      amountPrecision: "exact",
      description: "Synthetic canister fuel",
      eventId: null,
      tireSetId: null,
      modificationId: null,
      source: "owner_record",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    if (!expense.ok) throw new Error("Synthetic M7 fuel expense could not be created.");
    if (!(await connections.createMock(ownerId, petrol.id)))
      throw new Error("Synthetic M7 mock connection could not be created.");
  }
}

const m8Accounts = (["desktop", "mobile"] as const).map((project) => ({
  email: `e2e-m8-${project}@example.invalid`,
  emptyEmail: `e2e-m8-empty-${project}@example.invalid`
}));

/**
 * M8 (expenses.spec.ts): one owner per project with a car acquired on 1 Jan two years ago for
 * €20,000.00 and synthetic expenses in the current and the previous Europe/Tallinn year (dates are
 * relative to the seeding day, so the current-year chip always exists): a refuel (€80.00), an
 * approximate oil service (≈€250.00), a service event with a €120.00 inspection and €50.00
 * detailing this year; €400.00 insurance, €600.00 brake repair and an unknown parking fee last
 * year. A second owner's car has no expenses (empty state). Every amount and name is synthetic.
 */
async function seedExpenseFixtures() {
  const garage = new GarageRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  const fuel = new FuelRepository(database.db);
  const year = Number(localCalendarDate(new Date()).slice(0, 4));
  const thisYear = `${year}-01-01`;
  for (const account of m8Accounts) {
    const ownerId = await createVerifiedUser(account.email);
    const car = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M8 car",
      fuelType: "gasoline",
      preferredFuelGrade: "98",
      acquiredOn: `${year - 2}-01-01`,
      acquisitionPriceEurCents: 2_000_000
    });
    const refuel = await fuel.createRefuel(ownerId, car.id, {
      station: { kind: "new", chain: "neste", location: "Synthetic M8 Road" },
      // 00:30 on 1 January in Tallinn (UTC+2 in winter).
      refuelledAt: new Date(Date.UTC(year - 1, 11, 31, 22, 30)),
      grade: "98",
      litres: 40,
      totalCents: 8_000,
      idempotencyKey: randomUUID()
    });
    if (!refuel.ok) throw new Error("Synthetic M8 refuel could not be created.");
    const event = await maintenance.createEvent(ownerId, car.id, {
      ownershipScope: "owner",
      occurredOn: thisYear,
      occurredOnLatest: null,
      odometerKm: null,
      odometerPrecision: null,
      coverage: "none",
      source: "app",
      sourceReference: null,
      performer: "Synthetic M8 Garage",
      notes: null,
      workItems: [{ description: "Synthetic M8 inspection", scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: {
        category: "maintenance",
        amountCents: 12_000,
        amountPrecision: "exact",
        description: "Synthetic M8 inspection"
      }
    });
    if (!event.ok) throw new Error("Synthetic M8 service event could not be created.");
    const expenses = [
      {
        occurredOn: thisYear,
        category: "maintenance",
        amountCents: 25_000,
        approximate: true,
        description: "Synthetic M8 oil service"
      },
      {
        occurredOn: thisYear,
        category: "detailing",
        amountCents: 5_000,
        approximate: false,
        description: "Synthetic M8 wash"
      },
      {
        occurredOn: `${year - 1}-01-01`,
        category: "insurance",
        amountCents: 40_000,
        approximate: false,
        description: "Synthetic M8 insurance"
      },
      {
        occurredOn: `${year - 1}-12-31`,
        category: "repairs",
        amountCents: 60_000,
        approximate: false,
        description: "Synthetic M8 brake repair"
      },
      {
        occurredOn: `${year - 1}-06-15`,
        category: "taxes_fees",
        amountCents: null,
        approximate: false,
        description: "Synthetic M8 parking fee"
      }
    ] as const;
    for (const entry of expenses) {
      const created = await maintenance.createExpense(ownerId, car.id, {
        occurredOn: entry.occurredOn,
        occurredOnLatest: null,
        category: entry.category,
        amountCents: entry.amountCents,
        amountPrecision: entry.approximate ? "approximate" : "exact",
        description: entry.description,
        eventId: null,
        tireSetId: null,
        modificationId: null,
        source: "app",
        sourceReference: null,
        idempotencyKey: randomUUID()
      });
      if (!created.ok) throw new Error("Synthetic M8 expense could not be created.");
    }
    const emptyOwnerId = await createVerifiedUser(account.emptyEmail);
    await garage.create(emptyOwnerId, { ...syntheticVehicle, model: "Synthetic M8 empty car" });
  }
}

const m9Accounts = (["desktop", "mobile"] as const).map((project) => ({
  email: `e2e-m9-${project}@example.invalid`,
  otherEmail: `e2e-m9-other-${project}@example.invalid`
}));

/**
 * M9 (modifications.spec.ts): one owner per project with a car acquired on 8 Jul 2024 at 60,000 km
 * and no modifications yet (the spec adds them), and a second owner with one installed
 * modification for the cross-tenant checks. Every name and value is synthetic.
 */
async function seedModificationFixtures() {
  const garage = new GarageRepository(database.db);
  const modifications = new ModificationRepository(database.db);
  for (const account of m9Accounts) {
    const ownerId = await createVerifiedUser(account.email);
    const car = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M9 car",
      acquiredOn: "2024-07-08",
      acquisitionKm: 60_000
    });
    await new OdometerRepository(database.db).addManual({
      ownerId,
      vehicleId: car.id,
      km: 68_000,
      measuredAt: new Date("2025-06-20T10:00:00Z")
    });
    const otherOwnerId = await createVerifiedUser(account.otherEmail);
    const otherCar = await garage.create(otherOwnerId, {
      ...syntheticVehicle,
      model: "Synthetic M9 other car"
    });
    const created = await modifications.create(otherOwnerId, otherCar.id, {
      name: "Synthetic other intake",
      category: "intake_engine",
      brand: null,
      partNumber: null,
      url: null,
      notes: null,
      status: "installed",
      fittedBeforeOwnership: false,
      installed: { on: null, precision: null, km: null, kmPrecision: null },
      removed: { on: null, precision: null, km: null, kmPrecision: null },
      originalPartKept: null,
      customFields: [],
      idempotencyKey: randomUUID()
    });
    if (!created.ok) throw new Error("Synthetic M9 modification could not be created.");
  }
}

const m10aAccounts = (["desktop", "mobile"] as const).map((project) => ({
  email: `e2e-m10a-${project}@example.invalid`
}));

/**
 * M10a (factory-specification.spec.ts): one owner per project with an M2 Competition carrying the
 * synthetic archive VIN (`WBSYNTH0000000001`, the VIN of the generated test archive) and no
 * factory data yet; the spec imports the synthetic archive. The car had a BMW connection once, so
 * the import has its button (M12i). Every value is synthetic.
 */
async function seedFactoryFixtures() {
  const garage = new GarageRepository(database.db);
  const connections = new BmwConnectionRepository(database.db);
  for (const account of m10aAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    const car = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "M2 Competition",
      vin: "WBSYNTH0000000001",
      engine: "S55"
    });
    const connection = await connections.createMock(ownerId, car.id);
    if (!connection || !(await connections.disconnect(ownerId, connection.id)))
      throw new Error("Synthetic M10a connection could not be made and ended.");
  }
}

const m10bAccounts = (["desktop", "mobile", ...WEBKIT_PROJECTS] as const).map((project) => ({
  email: `e2e-m10b-${project}@example.invalid`,
  otherEmail: `e2e-m10b-other-${project}@example.invalid`
}));

/**
 * M10b (gallery.spec.ts): one owner per project with one vehicle and an empty gallery (the spec
 * uploads generated images), plus another owner per project for the cross-tenant checks. Every
 * value and image is synthetic.
 */
async function seedGalleryFixtures() {
  const garage = new GarageRepository(database.db);
  for (const account of m10bAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    await garage.create(ownerId, { ...syntheticVehicle, model: "M2 Competition" });
    const otherId = await createVerifiedUser(account.otherEmail);
    await garage.create(otherId, { ...syntheticVehicle, model: "Synthetic other car" });
  }
}

const m11aAccounts = (["desktop", "mobile"] as const).map((project) => ({
  email: `e2e-m11a-${project}@example.invalid`,
  adminEmail: `e2e-m11a-admin-${project}@example.invalid`,
  passwordEmail: `e2e-m11a-password-${project}@example.invalid`,
  idleEmail: `e2e-m11a-idle-${project}@example.invalid`
}));

/**
 * M11a (settings.spec.ts): per project a member with two vehicles (the spec imports a synthetic
 * factory image for the first, then archives and deletes the second, which has a service event
 * with an expense), an administrator, a member whose password the spec changes and an account
 * that has never signed in. Synthetic.
 */
async function seedSettingsFixtures() {
  const garage = new GarageRepository(database.db);
  for (const account of m11aAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    const kept = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "M2 Competition",
      vin: "WBSYNTH0000000001"
    });
    if (!(await garage.select(ownerId, kept.id)))
      throw new Error("Synthetic M11a vehicle could not be selected.");
    const sold = await garage.create(ownerId, { ...syntheticVehicle, model: "Synthetic sold car" });
    await new OdometerRepository(database.db).addManual({
      ownerId,
      vehicleId: sold.id,
      km: 64_000,
      measuredAt: new Date("2026-01-10T10:00:00Z")
    });
    const event = await new MaintenanceRepository(database.db).createEvent(ownerId, sold.id, {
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
      workItems: [{ description: "Synthetic sold service", scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: {
        category: "maintenance",
        amountCents: 12_050,
        amountPrecision: "exact",
        description: "Synthetic sold invoice"
      }
    });
    if (!event.ok) throw new Error("Synthetic M11a service event could not be created.");
    const administratorId = await createVerifiedUser(account.adminEmail);
    await database.pool.query("update users set role = 'administrator' where id = $1", [
      administratorId
    ]);
    await createVerifiedUser(account.passwordEmail);
    await createUnverifiedUser(account.idleEmail);
  }
}

const m11bAccounts = (["desktop", "mobile"] as const).map((project) => ({
  email: `e2e-m11b-${project}@example.invalid`,
  project
}));

/**
 * M11b (guest-links.spec.ts): one owner per project with a car that has something in every
 * section of the guest page (24 own service events and a previous owner's, so that "Show all" is
 * needed; two schedules, four open issues and tasks and three installed modifications, so that
 * the card grids have two columns), amounts that a guest must never see, a second car, and a link that expired a day ago
 * whose secret the spec knows. Synthetic.
 */
async function seedGuestFixtures() {
  const garage = new GarageRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  const tires = new TireRepository(database.db);
  for (const account of m11bAccounts) {
    const ownerId = await createVerifiedUser(account.email);
    const car = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "M2 Competition",
      vin: "WBSYNTH0000000001",
      engine: "S55",
      acquiredOn: "2024-07-08",
      acquisitionKm: 60_000,
      acquisitionPriceEurCents: 3_141_500
    });
    await garage.create(ownerId, { ...syntheticVehicle, model: "Synthetic second car" });
    const scope = [ownerId, car.id] as const;
    await new OdometerRepository(database.db).addManual({
      ownerId,
      vehicleId: car.id,
      km: 84_225,
      measuredAt: new Date("2026-12-05T10:00:00Z")
    });
    const schedule = await maintenance.createSchedule(...scope, {
      type: { kind: "catalogue", key: "engine_oil_filter" },
      intervalKm: 10_000,
      intervalMonths: null,
      notes: null,
      baselineOn: null,
      baselineKm: 80_000
    });
    if (!schedule.ok) throw new Error("Synthetic M11b schedule could not be created.");
    // M11b follow-up: a dual interval whose time dimension is overdue decides the card's line.
    const dual = await maintenance.createSchedule(...scope, {
      type: { kind: "catalogue", key: "brake_fluid" },
      intervalKm: 20_000,
      intervalMonths: 12,
      notes: null,
      baselineOn: "2025-09-23",
      baselineKm: 68_500
    });
    if (!dual.ok) throw new Error("Synthetic M11b schedule could not be created.");
    const base = {
      ownershipScope: "owner",
      occurredOnLatest: null,
      odometerKm: null,
      odometerPrecision: null,
      coverage: "none",
      source: "app",
      sourceReference: null,
      performer: "Synthetic Garage",
      notes: null,
      expense: null
    } as const;
    const events = [
      {
        ...base,
        occurredOn: "2026-11-01",
        odometerKm: 84_000,
        odometerPrecision: "approximate" as const,
        coverage: "warranty" as const,
        notes: "Synthetic note for the buyer",
        workItems: [{ description: "Synthetic oil service", scheduleId: null, performed: true }],
        expense: {
          category: "maintenance" as const,
          amountCents: 45_000,
          amountPrecision: "approximate" as const,
          description: null
        }
      },
      ...Array.from({ length: 23 }, (_, index) => ({
        ...base,
        occurredOn: `2025-01-${String(28 - index).padStart(2, "0")}`,
        workItems: [
          { description: `Synthetic service ${index + 1}`, scheduleId: null, performed: true }
        ]
      })),
      {
        ...base,
        ownershipScope: "previous_owner" as const,
        occurredOn: "2021-05-14",
        workItems: [
          { description: "Synthetic earlier inspection", scheduleId: null, performed: true }
        ]
      }
    ];
    for (const event of events) {
      const created = await maintenance.createEvent(...scope, {
        ...event,
        idempotencyKey: randomUUID()
      });
      if (!created.ok) throw new Error("Synthetic M11b event could not be created.");
    }
    for (const status of ["open", "completed"] as const) {
      const item = await maintenance.createActionItem(...scope, {
        kind: status === "open" ? "issue" : "task",
        title: status === "open" ? "Synthetic brake squeal" : "Synthetic completed task",
        status,
        priority: "high",
        deadlineOn: null,
        estimatedCostCents: null,
        notes: "Synthetic issue description",
        resolvedByEventId: null,
        idempotencyKey: randomUUID()
      });
      if (!item.ok) throw new Error("Synthetic M11b action item could not be created.");
    }
    // M11b follow-up: issues before tasks (even a high-priority task), and a long description.
    for (const [kind, priority, title, notes] of [
      ["task", "high", "Synthetic detailing", "Synthetic short task note"],
      ["task", "low", "Synthetic wheel alignment", null],
      [
        "issue",
        "medium",
        "Synthetic oil leak",
        Array.from(
          { length: 8 },
          (_, index) =>
            `Synthetic leak sentence ${index + 1} describes where the oil collects after a drive.`
        ).join(" ") + " Synthetic final words."
      ]
    ] as const) {
      const item = await maintenance.createActionItem(...scope, {
        kind,
        title,
        status: "open",
        priority,
        deadlineOn: null,
        estimatedCostCents: null,
        notes,
        resolvedByEventId: null,
        idempotencyKey: randomUUID()
      });
      if (!item.ok) throw new Error("Synthetic M11b action item could not be created.");
    }
    const modification = await new ModificationRepository(database.db).create(...scope, {
      name: "Synthetic exhaust",
      category: "exhaust",
      brand: "Synthetic",
      partNumber: "SYN-1",
      url: null,
      notes: "Synthetic modification note",
      status: "installed",
      fittedBeforeOwnership: false,
      installed: { on: "2025-03-01", precision: "month", km: 70_000, kmPrecision: "approximate" },
      removed: { on: null, precision: null, km: null, kmPrecision: null },
      originalPartKept: true,
      customFields: [],
      idempotencyKey: randomUUID()
    });
    if (!modification.ok) throw new Error("Synthetic M11b modification could not be created.");
    // M11b follow-up: "Original part kept" only for Yes; one card in the grid has long notes.
    for (const [name, category, originalPartKept, fittedBeforeOwnership, notes] of [
      [
        "Synthetic coilovers",
        "suspension",
        false,
        false,
        Array.from(
          { length: 6 },
          (_, index) => `Synthetic setup line ${index + 1} with ride height and damping notes.`
        ).join("\n")
      ],
      ["Synthetic intake", "intake_engine", null, true, null]
    ] as const) {
      const created = await new ModificationRepository(database.db).create(...scope, {
        name,
        category,
        brand: "Synthetic",
        partNumber: null,
        url: null,
        notes,
        status: "installed",
        fittedBeforeOwnership,
        installed: fittedBeforeOwnership
          ? { on: null, precision: null, km: null, kmPrecision: null }
          : { on: "2025-06-10", precision: "exact", km: 72_000, kmPrecision: "exact" },
        removed: { on: null, precision: null, km: null, kmPrecision: null },
        originalPartKept,
        customFields: [],
        idempotencyKey: randomUUID()
      });
      if (!created.ok) throw new Error("Synthetic M11b modification could not be created.");
    }
    const size = { widthMm: 245, aspectRatio: 35, rimDiameterIn: 19, marking: null };
    const spec = { diameterIn: 19, widthIn: 9, offsetMm: 30 };
    const wheels = await tires.createWheelSet(...scope, {
      brand: "Synthetic",
      model: "Wheels",
      front: spec,
      rear: spec,
      frontSpacerMm: 0,
      rearSpacerMm: 0,
      notes: null,
      idempotencyKey: randomUUID()
    });
    if (!wheels.ok) throw new Error("Synthetic M11b wheels could not be created.");
    const set = await tires.createTireSet(...scope, {
      brand: "Synthetic",
      model: "Summer",
      type: "summer",
      front: size,
      rear: { ...size, widthMm: 265 },
      wheelSetId: wheels.value.record.id,
      distanceBefore: { kind: "new", km: 0 },
      notes: null,
      idempotencyKey: randomUUID(),
      detachWheelsFromOtherSet: false,
      mount: {
        date: "2026-04-01",
        km: 80_000,
        kmPrecision: "exact",
        expectedOpenPeriodId: null,
        confirmChronology: false
      },
      today: localCalendarDate(new Date())
    });
    if (!set.ok) throw new Error("Synthetic M11b tire set could not be created.");
    const expenses = [
      {
        category: "modifications",
        amountCents: 100_000,
        modificationId: modification.value.record.id
      },
      { category: "insurance", amountCents: 99_999, description: "Synthetic premium" }
    ] as const;
    for (const expense of expenses) {
      const created = await maintenance.createExpense(...scope, {
        occurredOn: "2025-03-01",
        occurredOnLatest: null,
        amountPrecision: "exact",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: null,
        source: "app",
        sourceReference: null,
        idempotencyKey: randomUUID(),
        ...expense
      });
      if (!created.ok) throw new Error("Synthetic M11b expense could not be created.");
    }
    const client = await database.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerId]);
      await client.query(
        `insert into guest_links (owner_id, vehicle_id, name, token_hash, include_vin, include_factory,
           include_history, include_maintenance, include_modifications, include_wheels_tires,
           include_costs, include_documents, include_photo_places, created_at, expires_at,
           created_by_user_id)
         values ($1, $2, 'Synthetic old buyer', $3, true, true, true, true, true, true, false, false,
           false, now() - interval '2 days', now() - interval '1 day', $1)`,
        [ownerId, car.id, hashGuestSecret(`e2e-expired-${account.project}`)]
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

const m12cAccounts = (["desktop", "mobile"] as const).map((project) => ({
  email: `e2e-m12c-${project}@example.invalid`,
  adminEmail: `e2e-m12c-admin-${project}@example.invalid`,
  // The review screenshots sign in once more; a second owner with the same records keeps the
  // first under the 5-per-minute sign-in limit.
  shotsEmail: `e2e-m12c-shots-${project}@example.invalid`
}));

/**
 * M12c (polish.spec.ts): per project an owner whose car was acquired on 8 Jul 2024 at 49,000 km,
 * with twelve manual odometer readings ending at 84,555 km half an hour before seeding, €10,080.00
 * of recorded costs (a €6,000.00 repair this year, €4,000.00 insurance last year and an €80.00
 * refuel), eight empty albums and no photos; and an administrator without a vehicle who opens
 * Settings › Help. Every value is synthetic.
 */
async function seedPolishFixtures() {
  const garage = new GarageRepository(database.db);
  const odometer = new OdometerRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  const fuel = new FuelRepository(database.db);
  const gallery = new GalleryRepository(database.db);
  const year = Number(localCalendarDate(new Date()).slice(0, 4));
  for (const account of m12cAccounts.flatMap((entry) => [
    { email: entry.email, adminEmail: entry.adminEmail as string | null },
    { email: entry.shotsEmail, adminEmail: null }
  ])) {
    const ownerId = await createVerifiedUser(account.email);
    const car = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M12c car",
      fuelType: "gasoline",
      preferredFuelGrade: "98",
      acquiredOn: "2024-07-08",
      acquisitionKm: 49_000
    });
    // Twelve readings, one a month, the newest 30 minutes ago.
    const newest = Date.now() - 30 * 60_000;
    for (let index = 11; index >= 0; index -= 1) {
      const reading = await odometer.addManual({
        ownerId,
        vehicleId: car.id,
        km: 84_555 - index * 2_000,
        measuredAt: new Date(newest - index * 30 * 24 * 60 * 60_000)
      });
      if (!reading?.created) throw new Error("Synthetic M12c reading could not be created.");
    }
    const refuel = await fuel.createRefuel(ownerId, car.id, {
      station: { kind: "new", chain: "neste", location: "Synthetic M12c Road" },
      refuelledAt: new Date(Date.UTC(year - 1, 5, 20, 9, 0)),
      grade: "98",
      litres: 40,
      totalCents: 8_000,
      idempotencyKey: randomUUID()
    });
    if (!refuel.ok) throw new Error("Synthetic M12c refuel could not be created.");
    for (const entry of [
      {
        occurredOn: `${year}-01-01`,
        category: "repairs",
        amountCents: 600_000,
        description: "Synthetic M12c repair"
      },
      {
        occurredOn: `${year - 1}-06-15`,
        category: "insurance",
        amountCents: 400_000,
        description: "Synthetic M12c insurance"
      }
    ] as const) {
      const created = await maintenance.createExpense(ownerId, car.id, {
        occurredOn: entry.occurredOn,
        occurredOnLatest: null,
        category: entry.category,
        amountCents: entry.amountCents,
        amountPrecision: "exact",
        description: entry.description,
        eventId: null,
        tireSetId: null,
        modificationId: null,
        source: "app",
        sourceReference: null,
        idempotencyKey: randomUUID()
      });
      if (!created.ok) throw new Error("Synthetic M12c expense could not be created.");
    }
    for (let index = 1; index <= 8; index += 1) {
      const album = await gallery.createAlbum(ownerId, car.id, `Synthetic album ${index}`);
      if (!album.ok) throw new Error("Synthetic M12c album could not be created.");
    }
    if (!account.adminEmail) continue;
    const administratorId = await createVerifiedUser(account.adminEmail);
    await database.pool.query("update users set role = 'administrator' where id = $1", [
      administratorId
    ]);
  }
}

/**
 * M12d (reminders.spec.ts): per project one owner with a car and a task whose deadline is today,
 * so a preview always has one line. A mock connection, because the BMW switch shows only with one
 * (M12i).
 */
async function seedReminderFixtures() {
  const connections = new BmwConnectionRepository(database.db);
  const garage = new GarageRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  for (const project of ["desktop", "mobile"] as const) {
    const ownerId = await createVerifiedUser(`e2e-m12d-${project}@example.invalid`);
    const car = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M12d car"
    });
    const item = await maintenance.createActionItem(ownerId, car.id, {
      kind: "task",
      title: "Synthetic reminder task",
      status: "open",
      priority: "medium",
      deadlineOn: localCalendarDate(new Date()),
      estimatedCostCents: null,
      notes: null,
      resolvedByEventId: null,
      idempotencyKey: randomUUID()
    });
    if (!item.ok) throw new Error("Synthetic M12d task could not be created.");
    if (!(await connections.createMock(ownerId, car.id)))
      throw new Error("Synthetic M12d mock connection could not be created.");
  }
}

/**
 * M12f (bmw-connection.spec.ts): per project one owner with three cars: one on the mock connection,
 * whose daily BMW requests are used up, one on a personal connection that BMW refused, and one
 * without a connection. The personal rows hold no credentials; nothing can reach BMW with them.
 */
/** M12g (auth-security.spec.ts): per project one administrator; the spec registers the member. */
async function seedAccessFixtures() {
  for (const project of ["desktop", "mobile"] as const) {
    const userId = await createVerifiedUser(`e2e-m12g-admin-${project}@example.invalid`);
    await database.pool.query("update users set role = 'administrator' where id = $1", [userId]);
  }
}

async function seedBmwConnectionFixtures() {
  const garage = new GarageRepository(database.db);
  const connections = new BmwConnectionRepository(database.db);
  for (const project of ["desktop", "mobile"] as const) {
    const ownerId = await createVerifiedUser(`e2e-m12f-${project}@example.invalid`);
    const car = await garage.create(ownerId, { ...syntheticVehicle, model: "Synthetic M12f car" });
    const vin = "WBAE2EM2F00000001";
    const second = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M12f second car",
      vin
    });
    await garage.create(ownerId, { ...syntheticVehicle, model: "Synthetic M12f third car" });
    const mock = await connections.createMock(ownerId, car.id);
    if (!mock) throw new Error("Synthetic M12f mock connection could not be created.");
    const client = await database.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerId]);
      // Also tomorrow's requests, for a run across midnight UTC.
      await client.query(
        `insert into bmw_rest_budgets (owner_id, connection_id, window_started_at, used)
         select $1, $2, day, 50 from unnest($3::timestamptz[]) as day`,
        [
          ownerId,
          mock.id,
          [0, 1].map((days) => {
            const now = new Date();
            return new Date(
              Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)
            );
          })
        ]
      );
      const refused = await client.query<{ id: string }>(
        `insert into bmw_connections
          (owner_id, provider_mode, status, live_enabled, last_error_code, status_changed_at)
         values ($1, 'personal', 'reauthorization_required', false, 'refresh_outcome_uncertain', now())
         returning id`,
        [ownerId]
      );
      await client.query(
        "insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, enabled, verified_at) values ($1, $2, 'personal', $3, $4, true, now())",
        [ownerId, second.id, refused.rows[0]?.id, vin]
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

/**
 * M12h (data-accuracy.spec.ts): per project a manual-only car with one reading, a schedule and an
 * expense, plus a second car; and an owner whose names have no spaces, for the phone layout.
 */
async function seedAccuracyFixtures() {
  const garage = new GarageRepository(database.db);
  const odometer = new OdometerRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  const tires = new TireRepository(database.db);
  const day = (ago: number) => localCalendarDate(new Date(Date.now() - ago * 86_400_000));
  const event = {
    ownershipScope: "owner",
    occurredOnLatest: null,
    coverage: "none",
    source: "app",
    sourceReference: null,
    notes: null
  } as const;
  for (const project of ["desktop", "mobile"] as const) {
    const ownerId = await createVerifiedUser(`e2e-m12h-${project}@example.invalid`);
    const car = await garage.create(ownerId, {
      ...syntheticVehicle,
      model: "Synthetic M12h car",
      acquiredOn: "2025-01-01",
      acquisitionKm: 74_350
    });
    await garage.create(ownerId, { ...syntheticVehicle, model: "Synthetic M12h second car" });
    await odometer.addManual({
      ownerId,
      vehicleId: car.id,
      km: 84_100,
      measuredAt: new Date(Date.now() - 40 * 86_400_000)
    });
    const schedule = await maintenance.createSchedule(ownerId, car.id, {
      type: { kind: "catalogue", key: "engine_oil_filter" },
      intervalKm: 10_000,
      intervalMonths: null,
      notes: null,
      baselineOn: day(100),
      baselineKm: 80_000
    });
    if (!schedule.ok) throw new Error("Synthetic M12h schedule could not be created.");
    const visit = await maintenance.createEvent(ownerId, car.id, {
      ...event,
      occurredOn: day(60),
      odometerKm: null,
      odometerPrecision: null,
      performer: "Synthetic M12h Garage",
      workItems: [{ description: "Synthetic M12h visit", scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: {
        category: "maintenance",
        amountCents: 100_000,
        amountPrecision: "exact",
        description: "Synthetic M12h invoice"
      }
    });
    if (!visit.ok) throw new Error("Synthetic M12h event could not be created.");

    const longOwnerId = await createVerifiedUser(`e2e-m12h-long-${project}@example.invalid`);
    const longCar = await garage.create(longOwnerId, {
      ...syntheticVehicle,
      model: LONG_WORD,
      chassis: null,
      engine: LONG_WORD
    });
    await garage.create(longOwnerId, { ...syntheticVehicle, model: `${LONG_WORD}-2` });
    const longSchedule = await maintenance.createSchedule(longOwnerId, longCar.id, {
      type: { kind: "new_custom", name: LONG_WORD },
      intervalKm: null,
      intervalMonths: 12,
      notes: LONG_WORD,
      baselineOn: day(30),
      baselineKm: null
    });
    const longVisit = await maintenance.createEvent(longOwnerId, longCar.id, {
      ...event,
      occurredOn: day(10),
      odometerKm: null,
      odometerPrecision: null,
      performer: LONG_WORD,
      workItems: [{ description: LONG_WORD, scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: {
        category: "maintenance",
        amountCents: 100_000,
        amountPrecision: "exact",
        description: LONG_WORD
      }
    });
    const longItem = await maintenance.createActionItem(longOwnerId, longCar.id, {
      kind: "task",
      title: LONG_WORD,
      status: "open",
      priority: "high",
      deadlineOn: null,
      estimatedCostCents: null,
      notes: LONG_WORD,
      resolvedByEventId: null,
      idempotencyKey: randomUUID()
    });
    const wheels = await tires.createWheelSet(longOwnerId, longCar.id, {
      brand: LONG_WORD,
      model: LONG_WORD,
      front: { diameterIn: 19, widthIn: 9, offsetMm: 29 },
      rear: { diameterIn: 19, widthIn: 10, offsetMm: 40 },
      frontSpacerMm: 0,
      rearSpacerMm: 0,
      notes: LONG_WORD,
      idempotencyKey: randomUUID()
    });
    if (!longSchedule.ok || !longVisit.ok || !longItem.ok || !wheels.ok)
      throw new Error("Synthetic M12h long names could not be created.");
    const size = { widthMm: 245, aspectRatio: 35, rimDiameterIn: 19, marking: null };
    const set = await tires.createTireSet(longOwnerId, longCar.id, {
      brand: LONG_WORD,
      model: LONG_WORD,
      type: "summer",
      front: size,
      rear: size,
      wheelSetId: wheels.value.record.id,
      distanceBefore: { kind: "new", km: 0 },
      notes: LONG_WORD,
      detachWheelsFromOtherSet: false,
      today: day(0),
      idempotencyKey: randomUUID(),
      mount: {
        date: day(5),
        km: null,
        kmPrecision: null,
        expectedOpenPeriodId: null,
        confirmChronology: false
      }
    });
    if (!set.ok) throw new Error("Synthetic M12h tire set could not be created.");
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
    await seedUiPolishFixtures();
    await seedTireFixtures();
    await seedFuelFixtures();
    await seedExpenseFixtures();
    await seedModificationFixtures();
    await seedFactoryFixtures();
    await seedGalleryFixtures();
    await seedSettingsFixtures();
    await seedGuestFixtures();
    await seedPolishFixtures();
    // M12b (two-factor.spec.ts): one member per project who turns two-factor sign-in on and off.
    for (const project of ["desktop", "mobile"] as const)
      await createVerifiedUser(`e2e-m12b-${project}@example.invalid`);
    // M12b follow-up (sign-in-navigation.spec.ts): signs in and out with a delayed page.
    for (const project of ["desktop", "mobile", ...WEBKIT_PROJECTS] as const)
      await createVerifiedUser(`e2e-m12b-nav-${project}@example.invalid`);
    // M12i (manual-cars.spec.ts): a new person with an empty garage and no BMW connection.
    for (const project of ["desktop", "mobile", ...WEBKIT_PROJECTS] as const)
      await createVerifiedUser(`e2e-m12i-${project}@example.invalid`);
    // v0.20.1 (dialog-focus.spec.ts, next-service.spec.ts): the specs add the cars themselves.
    for (const project of ["desktop", "mobile", ...WEBKIT_PROJECTS] as const)
      await createVerifiedUser(`e2e-focus-${project}@example.invalid`);
    for (const project of ["desktop", "mobile"] as const)
      await createVerifiedUser(`e2e-next-service-${project}@example.invalid`);
    await seedReminderFixtures();
    await seedBmwConnectionFixtures();
    await seedAccessFixtures();
    await seedAccuracyFixtures();
    process.stdout.write("Seeded isolated synthetic E2E accounts.\n");
  } finally {
    await database.pool.end();
  }
}

void main();
