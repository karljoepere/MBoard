/**
 * M12c performance dataset (docs/TESTING.md, "Performance baseline"): one synthetic owner whose
 * single car carries roughly ten times the owner's real history, written through the application's
 * repositories into the isolated `mboard_test` database only. Every name, value and file key is
 * synthetic; no file bytes are stored (photo rows point at keys that do not exist).
 *
 * Run after a guarded reset: `pnpm --filter @mboard/web e2e:perf-seed`, then
 * `MBOARD_PERF=1` with the performance spec (see docs/TESTING.md).
 */
import {
  BmwConnectionRepository,
  FuelRepository,
  GalleryRepository,
  GarageRepository,
  MaintenanceRepository,
  OdometerRepository,
  TelemetryRepository,
  createDatabase
} from "@mboard/db";
import { BMW_DESCRIPTORS, normalizeMeasurement } from "@mboard/integrations";
import { createHash, randomUUID } from "node:crypto";

import { auth } from "../lib/auth";
import { database } from "../lib/server/database";
import { getServerEnvironment } from "../lib/server/env";

const environment = getServerEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("The performance dataset is allowed only with APP_ENV=test.");
if (new URL(process.env.DATABASE_URL ?? "http://invalid").pathname !== "/mboard_test")
  throw new Error("The performance dataset is written only to the mboard_test database.");

export const perfEmail = "e2e-perf-owner@example.invalid";
const password = "E2E-synthetic-password-123";
const DAY = 24 * 60 * 60_000;

const counts = {
  odometerReadings: 2_000,
  serviceEvents: 300,
  refuels: 200,
  standaloneExpenses: 500,
  telemetryPoints: 5_000, // × 4 descriptors = 20,000 samples
  photos: 600,
  albums: 12
};

async function createVerifiedUser(email: string): Promise<string> {
  const existing = await database.pool.query<{ id: string }>(
    "select id from users where email = $1",
    [email]
  );
  if (existing.rows.length > 0)
    throw new Error(
      "The performance owner already exists: reset mboard_test (pnpm e2e:prepare) first."
    );
  const result = await auth.api.signUpEmail({
    body: { email, name: "Synthetic performance owner", password },
    headers: new Headers({
      "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET,
      "x-real-ip": "192.0.2.20"
    })
  });
  const stored = await database.pool.query<{ id: string }>(
    "select id from users where email = $1",
    [email]
  );
  const userId = stored.rows[0]?.id;
  if (!userId || userId !== result.user.id)
    throw new Error("The performance owner was not stored.");
  await database.pool.query("update users set application_access_enabled = true where id = $1", [
    userId
  ]);
  const rows = await database.pool.query<{ action_url: string }>(
    "select action_url from development_emails where recipient = $1 and purpose = 'email-verification' order by created_at desc limit 1",
    [email]
  );
  const actionUrl = rows.rows[0]?.action_url;
  if (!actionUrl) throw new Error("Verification capture missing.");
  const verification = await auth.handler(
    new Request(actionUrl, { headers: { "x-real-ip": "192.0.2.20" }, redirect: "manual" })
  );
  if (![302, 303, 307].includes(verification.status)) throw new Error("Verification failed.");
  return userId;
}

function testWorkerUrl(): string {
  const configured = process.env.DATABASE_WORKER_URL;
  if (!configured) throw new Error("The performance dataset requires DATABASE_WORKER_URL.");
  const url = new URL(configured);
  if (url.username !== "mboard_test_worker" || url.pathname !== "/mboard_test")
    throw new Error("The performance dataset requires the dedicated test worker role.");
  return url.toString();
}

function isoDate(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

async function main() {
  const started = Date.now();
  const garage = new GarageRepository(database.db);
  const odometer = new OdometerRepository(database.db);
  const maintenance = new MaintenanceRepository(database.db);
  const fuel = new FuelRepository(database.db);
  const gallery = new GalleryRepository(database.db);
  const connections = new BmwConnectionRepository(database.db);

  const ownerId = await createVerifiedUser(perfEmail);
  const firstDay = Date.UTC(2015, 7, 1, 9, 0);
  const car = await garage.create(ownerId, {
    registrationNumber: null,
    vin: null,
    model: "Synthetic performance car",
    chassis: "F87",
    modelYear: 2015,
    engine: "S55",
    fuelType: "gasoline",
    preferredFuelGrade: "98",
    fuelTankLiters: "52.00",
    acquiredOn: isoDate(firstDay),
    acquisitionKm: 20_000,
    acquisitionPriceEurCents: 4_500_000
  });

  // 2,000 manual readings, one every two days, the newest about four months ago.
  for (let index = 0; index < counts.odometerReadings; index += 1) {
    const reading = await odometer.addManual({
      ownerId,
      vehicleId: car.id,
      km: 20_000 + index * 30,
      measuredAt: new Date(firstDay + index * 2 * DAY)
    });
    if (!reading?.created) throw new Error("Synthetic reading could not be created.");
  }
  const spanDays = counts.odometerReadings * 2;

  for (let index = 0; index < counts.serviceEvents; index += 1) {
    const day = firstDay + Math.floor((index * spanDays * DAY) / counts.serviceEvents);
    const event = await maintenance.createEvent(ownerId, car.id, {
      ownershipScope: "owner",
      occurredOn: isoDate(day),
      occurredOnLatest: null,
      odometerKm: 20_000 + Math.floor((day - firstDay) / (2 * DAY)) * 30,
      odometerPrecision: "exact",
      coverage: "none",
      source: "app",
      sourceReference: null,
      performer: `Synthetic garage ${index % 7}`,
      notes: index % 3 === 0 ? `Synthetic note ${index}` : null,
      workItems: [
        { description: `Synthetic work item ${index}a`, scheduleId: null, performed: true },
        { description: `Synthetic work item ${index}b`, scheduleId: null, performed: true }
      ],
      idempotencyKey: randomUUID(),
      expense: {
        category: index % 2 === 0 ? "maintenance" : "repairs",
        amountCents: 10_000 + (index % 50) * 1_000,
        amountPrecision: index % 10 === 0 ? "approximate" : "exact",
        description: `Synthetic service ${index}`
      }
    });
    if (!event.ok) throw new Error(`Synthetic service event could not be created: ${event.error}`);
  }

  for (let index = 0; index < counts.refuels; index += 1) {
    const day = firstDay + Math.floor((index * spanDays * DAY) / counts.refuels);
    const refuel = await fuel.createRefuel(ownerId, car.id, {
      station: { kind: "new", chain: "neste", location: `Synthetic Road ${index % 5}` },
      refuelledAt: new Date(day + 3_600_000),
      grade: "98",
      litres: 40 + (index % 10),
      totalCents: 7_000 + (index % 20) * 100,
      idempotencyKey: randomUUID()
    });
    if (!refuel.ok) throw new Error(`Synthetic refuel could not be created: ${refuel.error}`);
  }

  const categories = ["insurance", "taxes_fees", "other", "detailing", "repairs"] as const;
  for (let index = 0; index < counts.standaloneExpenses; index += 1) {
    const day = firstDay + Math.floor((index * spanDays * DAY) / counts.standaloneExpenses);
    const created = await maintenance.createExpense(ownerId, car.id, {
      occurredOn: isoDate(day),
      occurredOnLatest: null,
      category: categories[index % categories.length] ?? "other",
      amountCents: index % 25 === 0 ? null : 2_000 + (index % 40) * 500,
      amountPrecision: index % 9 === 0 && index % 25 !== 0 ? "approximate" : "exact",
      description: `Synthetic expense ${index}`,
      eventId: null,
      tireSetId: null,
      modificationId: null,
      source: "app",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    if (!created.ok) throw new Error(`Synthetic expense could not be created: ${created.error}`);
  }

  // A mock connection and 20,000 telemetry samples through the worker role's ingest boundary.
  const connection = await connections.createMock(ownerId, car.id);
  if (!connection) throw new Error("Synthetic mock connection could not be created.");
  const worker = createDatabase(testWorkerUrl());
  try {
    const telemetry = new TelemetryRepository(worker.db);
    const workerConnections = new BmwConnectionRepository(worker.db);
    // REST and mock samples are fenced by a claimed sync run, as the worker does it.
    await connections.requestSync(ownerId, connection.id, car.id);
    const run = await workerConnections.claimNextSync("perf-seed");
    if (!run || run.owner_id !== ownerId || run.vehicle_id !== car.id)
      throw new Error("The synthetic sync run could not be claimed.");
    const now = Date.now();
    const batch = 100;
    for (let start = 0; start < counts.telemetryPoints; start += batch) {
      const measurements = [];
      for (let index = start; index < Math.min(start + batch, counts.telemetryPoints); index += 1) {
        // One point every 30 minutes, the newest 30 minutes ago.
        const measuredAt = new Date(
          now - (counts.telemetryPoints - index) * 30 * 60_000
        ).toISOString();
        for (const [descriptor, value, unit] of [
          [BMW_DESCRIPTORS.FUEL_LITERS, 10 + (index % 40), "l"],
          [BMW_DESCRIPTORS.FUEL_PERCENT, 20 + (index % 70), "%"],
          [BMW_DESCRIPTORS.REMAINING_RANGE, 100 + (index % 300), "km"],
          [BMW_DESCRIPTORS.BATTERY_VOLTAGE, 12 + (index % 8) / 10, "V"]
        ] as const) {
          const normalized = normalizeMeasurement({ descriptor, value, unit, measuredAt });
          if (normalized) measurements.push(normalized);
        }
      }
      await telemetry.ingest({
        ownerId,
        vehicleId: car.id,
        connectionId: connection.id,
        source: "mock",
        receivedAt: new Date(),
        syncRunId: run.id,
        syncClaimToken: run.claim_token,
        measurements
      });
    }
    await workerConnections.completeSync({
      ownerId,
      runId: run.id,
      connectionId: connection.id,
      status: "succeeded",
      claimToken: run.claim_token
    });
  } finally {
    await worker.pool.end();
  }

  const albumIds: string[] = [];
  for (let index = 1; index <= counts.albums; index += 1) {
    const album = await gallery.createAlbum(ownerId, car.id, `Synthetic album ${index}`);
    if (!album.ok) throw new Error("Synthetic album could not be created.");
    albumIds.push(album.value.id);
  }
  for (let index = 0; index < counts.photos; index += 1) {
    const taken = new Date(firstDay + Math.floor((index * spanDays * DAY) / counts.photos));
    const photo = await gallery.createPhoto(
      ownerId,
      car.id,
      {
        storageKey: randomUUID(),
        thumbnailStorageKey: randomUUID(),
        byteSize: 2_000_000,
        thumbnailByteSize: 40_000,
        sha256: createHash("sha256").update(`perf-${index}`).digest("hex"),
        width: 4032,
        height: 3024,
        thumbnailWidth: 480,
        thumbnailHeight: 360,
        takenLocal: taken.toISOString().slice(0, 19).replace("T", " "),
        placeName: null,
        placeCountryCode: null
      },
      albumIds[index % albumIds.length] ?? null,
      Number.MAX_SAFE_INTEGER
    );
    if (!photo.ok) throw new Error(`Synthetic photo could not be created: ${photo.error}`);
  }

  process.stdout.write(
    `Seeded the synthetic performance dataset (${JSON.stringify(counts)}) in ${Math.round(
      (Date.now() - started) / 1000
    )} s.\n`
  );
}

void main().finally(() => database.pool.end());
