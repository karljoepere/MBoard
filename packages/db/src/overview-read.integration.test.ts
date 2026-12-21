import { createHash, randomUUID } from "node:crypto";

import {
  OVERVIEW_TELEMETRY_DESCRIPTORS,
  OverviewService,
  type ApplicationPrincipal,
  type NormalizedTelemetryInput
} from "@mboard/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BmwConnectionRepository, TelemetryRepository } from "./bmw-repositories";
import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { OverviewReadRepository } from "./overview-repository";
import { GarageRepository, OdometerRepository } from "./repositories";
import { bmwConnections, bmwVehicleLinks, syncRuns, users, vehicles } from "./schema";

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Overview integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Overview integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Overview integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Overview integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());

const runtimeConnections = new BmwConnectionRepository(runtime.db);
const runtimeGarage = new GarageRepository(runtime.db);
const runtimeOdometer = new OdometerRepository(runtime.db);
const runtimeOverview = new OverviewReadRepository(runtime.db);
const workerTelemetry = new TelemetryRepository(worker.db);
const overviewService = new OverviewService(runtimeGarage, runtimeOdometer, runtimeOverview);
const descriptors = Object.values(OVERVIEW_TELEMETRY_DESCRIPTORS);

const owners = {
  mockOwner: randomUUID(),
  attacker: randomUUID(),
  transition: randomUUID(),
  personal: randomUUID(),
  lease: randomUUID(),
  received: randomUUID()
};
const vehiclesByOwner = {
  mock: randomUUID(),
  mockArchived: randomUUID(),
  transition: randomUUID(),
  personal: randomUUID(),
  lease: randomUUID(),
  received: randomUUID()
};
const personalConnectionId = randomUUID();
const leaseConnectionId = randomUUID();
const receivedConnectionId = randomUUID();

const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});

function measurement(input: {
  descriptor: string;
  value: number | null;
  unit: NormalizedTelemetryInput["canonicalUnit"];
  measuredAt: Date | null;
  availability?: NormalizedTelemetryInput["availability"];
}): NormalizedTelemetryInput {
  const availability = input.availability ?? (input.value === null ? "unavailable" : "available");
  return {
    descriptor: input.descriptor,
    measuredAt: input.measuredAt,
    observedAt: input.measuredAt ?? new Date(),
    providerEnvelopeAt: null,
    normalizedValue: input.value,
    normalizedStatusCode: null,
    structuredValue: null,
    canonicalUnit: input.unit,
    originalValue: input.value === null ? null : String(input.value),
    originalUnit: input.unit,
    availability,
    reason:
      availability === "unavailable"
        ? "provider_value_unavailable"
        : availability === "quarantined"
          ? "invalid_or_implausible_value"
          : null,
    dedupKey: createHash("sha256")
      .update(
        [input.descriptor, input.measuredAt?.toISOString(), availability, input.value].join("|")
      )
      .digest("hex")
  };
}

/** Ingests through the production worker boundary with a fenced, running sync claim. */
async function ingestFenced(input: {
  ownerId: string;
  vehicleId: string;
  connectionId: string;
  source: "mock" | "bmw_rest";
  measurements: NormalizedTelemetryInput[];
  receivedAt?: Date;
}) {
  const claimToken = randomUUID();
  const [run] = await administrative.db
    .insert(syncRuns)
    .values({
      ownerId: input.ownerId,
      connectionId: input.connectionId,
      vehicleId: input.vehicleId,
      kind: "manual_snapshot",
      status: "running",
      startedAt: new Date(),
      attemptCount: 1,
      claimOwner: "overview-integration",
      claimToken,
      claimExpiresAt: sql`now() + interval '5 minutes'`
    })
    .returning({ id: syncRuns.id });
  try {
    return await workerTelemetry.ingest({
      ownerId: input.ownerId,
      vehicleId: input.vehicleId,
      connectionId: input.connectionId,
      source: input.source,
      receivedAt: input.receivedAt ?? new Date(),
      syncRunId: run!.id,
      syncClaimToken: claimToken,
      measurements: input.measurements
    });
  } finally {
    await administrative.db
      .update(syncRuns)
      .set({
        status: "succeeded",
        completedAt: new Date(),
        claimOwner: null,
        claimToken: null,
        claimExpiresAt: null
      })
      .where(eq(syncRuns.id, run!.id));
  }
}

const at = (iso: string) => new Date(iso);

beforeAll(async () => {
  await administrative.db.insert(users).values(
    Object.entries(owners).map(([name, id]) => ({
      id,
      email: `overview-${name.toLowerCase()}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Overview ${name}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  await administrative.db.insert(vehicles).values([
    {
      id: vehiclesByOwner.mock,
      ownerId: owners.mockOwner,
      model: "Synthetic mock car",
      fuelTankLiters: "52.00"
    },
    { id: vehiclesByOwner.mockArchived, ownerId: owners.mockOwner, model: "Synthetic archived" },
    {
      id: vehiclesByOwner.transition,
      ownerId: owners.transition,
      model: "Synthetic transition",
      vin: "WBAMVERV000000001"
    },
    {
      id: vehiclesByOwner.personal,
      ownerId: owners.personal,
      model: "Synthetic personal",
      vin: "WBAMVERV000000002"
    },
    {
      id: vehiclesByOwner.lease,
      ownerId: owners.lease,
      model: "Synthetic lease",
      vin: "WBAMVERV000000003"
    },
    {
      id: vehiclesByOwner.received,
      ownerId: owners.received,
      model: "Synthetic data time",
      vin: "WBAMVERV000000004"
    }
  ]);
  for (const [connectionId, ownerId, vehicleId, vin] of [
    [personalConnectionId, owners.personal, vehiclesByOwner.personal, "WBAMVERV000000002"],
    [leaseConnectionId, owners.lease, vehiclesByOwner.lease, "WBAMVERV000000003"],
    [receivedConnectionId, owners.received, vehiclesByOwner.received, "WBAMVERV000000004"]
  ] as const) {
    await administrative.db.insert(bmwConnections).values({
      id: connectionId,
      ownerId,
      providerMode: "personal",
      status: "ready",
      liveEnabled: true,
      personalOwnerHash: `synthetic-gate-${connectionId.slice(0, 8)}`
    });
    await administrative.db.insert(bmwVehicleLinks).values({
      ownerId,
      vehicleId,
      providerMode: "personal",
      connectionId,
      externalVin: vin,
      containerId: "synthetic-overview-container",
      enabled: true,
      verifiedAt: at("2026-11-27T00:00:00Z")
    });
  }
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("Overview read model against real PostgreSQL", () => {
  it("returns disconnected mock history through the retained disabled link", async () => {
    const connection = await runtimeConnections.createMock(owners.mockOwner, vehiclesByOwner.mock);
    expect(connection).not.toBeNull();
    const measuredAt = at("2026-01-10T10:00:00Z");
    await ingestFenced({
      ownerId: owners.mockOwner,
      vehicleId: vehiclesByOwner.mock,
      connectionId: connection!.id,
      source: "mock",
      measurements: [
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.fuelLitres,
          value: 31,
          unit: "litres",
          measuredAt
        }),
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm,
          value: 250,
          unit: "km",
          measuredAt
        })
      ]
    });
    const connected = await overviewService.forVehicle(
      principal(owners.mockOwner),
      vehiclesByOwner.mock
    );
    expect(connected).toMatchObject({
      mode: "mock",
      health: "connected_not_streaming",
      telemetry: {
        fuelLitres: { state: "available", value: 31, provenance: "mock" },
        fuelPercentage: { kind: "estimated", percent: 60 },
        rangeKm: { state: "available", value: 250, provenance: "mock" }
      }
    });

    expect(await runtimeConnections.disconnect(owners.mockOwner, connection!.id)).toBe(true);
    const snapshot = await runtimeOverview.read(
      owners.mockOwner,
      vehiclesByOwner.mock,
      descriptors
    );
    expect(snapshot.link).toMatchObject({
      providerMode: "mock",
      linkEnabled: false,
      connectionStatus: "disconnected",
      leaseActive: false
    });
    expect(snapshot.link?.historicalSince).toBeInstanceOf(Date);
    const disconnected = await overviewService.forVehicle(
      principal(owners.mockOwner),
      vehiclesByOwner.mock
    );
    expect(disconnected).toMatchObject({
      health: "disconnected",
      telemetry: {
        fuelLitres: { state: "available", value: 31, measuredAt },
        rangeKm: { state: "available", value: 250, measuredAt }
      }
    });
    expect(disconnected?.connection?.historicalSince).toBeInstanceOf(Date);
    expect(disconnected?.connection?.inactiveReason).toBe("connection_disconnected");
  });

  it("denies foreign and archived vehicles and never leaks connection state", async () => {
    expect(
      await overviewService.forVehicle(principal(owners.attacker), vehiclesByOwner.mock)
    ).toBeNull();
    expect(await runtimeOverview.read(owners.attacker, vehiclesByOwner.mock, descriptors)).toEqual({
      link: null,
      telemetry: []
    });
    expect(
      await runtimeOverview.telemetry(owners.attacker, vehiclesByOwner.mock, "mock", descriptors)
    ).toEqual([]);
    expect(await overviewService.selected(principal(owners.attacker))).toEqual({ kind: "empty" });
    // A forged selection of a foreign vehicle is refused by the owner-scoped repository.
    expect(await runtimeGarage.select(owners.attacker, vehiclesByOwner.mock)).toBe(false);

    expect(await runtimeGarage.select(owners.mockOwner, vehiclesByOwner.mock)).toBe(true);
    expect(await runtimeGarage.archive(owners.mockOwner, vehiclesByOwner.mockArchived)).toBe(true);
    expect(
      await overviewService.forVehicle(principal(owners.mockOwner), vehiclesByOwner.mockArchived)
    ).toBeNull();
    const selected = await overviewService.selected(principal(owners.mockOwner));
    expect(selected).toMatchObject({ kind: "vehicle", vehicle: { id: vehiclesByOwner.mock } });

    const forgedContext = await runtime.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${owners.attacker}, true)`);
      return tx.execute(
        sql`select count(*)::int as count from telemetry_latest where vehicle_id = ${vehiclesByOwner.mock}`
      );
    });
    expect(forgedContext.rows[0]).toEqual({ count: 0 });
  });

  it("partitions provider modes across a production mock-to-personal transition", async () => {
    const ownerId = owners.transition;
    const vehicleId = vehiclesByOwner.transition;
    const mock = await runtimeConnections.createMock(ownerId, vehicleId);
    await ingestFenced({
      ownerId,
      vehicleId,
      connectionId: mock!.id,
      source: "mock",
      measurements: [
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.fuelLitres,
          value: 31,
          unit: "litres",
          measuredAt: at("2026-01-10T10:00:00Z")
        })
      ]
    });

    const personalId = randomUUID();
    const attemptId = randomUUID();
    const pending = await runtimeConnections.createPersonalConnection({
      connectionId: personalId,
      ownerId,
      vehicleId,
      encryptedClientId: "synthetic-overview-client",
      encryptedStreamingUsername: "synthetic-overview-stream",
      personalOwnerHash: "synthetic-overview-gate"
    });
    await runtimeConnections.saveAuthorizationAttempt({
      id: attemptId,
      ownerId,
      connectionId: personalId,
      vehicleId,
      encryptedDeviceCode: "synthetic-overview-device",
      encryptedCodeVerifier: "synthetic-overview-verifier",
      encryptedUserCode: "synthetic-overview-code",
      verificationUri: "https://customer.bmwgroup.com/device",
      pollIntervalSeconds: 5,
      expiresAt: new Date(Date.now() + 20 * 60_000),
      expectedStateVersion: pending!.stateVersion
    });
    const poll = await runtimeConnections.claimAuthorizationPoll(ownerId, attemptId, new Date());
    if (poll.kind !== "claimed") throw new Error("Synthetic authorization poll was not claimed.");
    expect(
      await runtimeConnections.completeAuthorization({
        ownerId,
        attemptId,
        claimToken: poll.claimToken,
        connectionId: personalId,
        externalAccountHash: `synthetic-overview-account-${personalId}`,
        encryptedAccessToken: "synthetic-overview-access",
        encryptedIdToken: "synthetic-overview-id",
        encryptedRefreshToken: "synthetic-overview-refresh",
        accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
        idTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
        refreshTokenExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60_000)
      })
    ).toBe(true);
    const claim = await runtimeConnections.claimAuthorizationLink({
      ownerId,
      attemptId,
      vehicleId,
      externalVin: "WBAMVERV000000001"
    });
    expect(
      await runtimeConnections.linkVerifiedVehicle({
        ownerId,
        attemptId,
        claimToken: claim!.claimToken,
        connectionId: personalId,
        vehicleId,
        externalVin: "WBAMVERV000000001",
        containerId: "synthetic-overview-container"
      })
    ).toBe(true);

    const afterLink = await overviewService.forVehicle(principal(ownerId), vehicleId);
    expect(afterLink?.mode).toBe("personal");
    expect(afterLink?.telemetry.fuelLitres).toEqual({ state: "no_data" });
    // The mock partition's data doesn't date the personal link (M12b follow-up).
    expect(afterLink?.connection?.lastDataReceivedAt).toBeNull();

    await ingestFenced({
      ownerId,
      vehicleId,
      connectionId: personalId,
      source: "bmw_rest",
      measurements: [
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.fuelLitres,
          value: 13,
          unit: "litres",
          measuredAt: at("2026-11-28T12:09:31Z")
        })
      ]
    });
    const personal = await overviewService.forVehicle(principal(ownerId), vehicleId);
    expect(personal?.telemetry.fuelLitres).toMatchObject({
      state: "available",
      value: 13,
      provenance: "bmw"
    });
    const mockPartition = await runtimeOverview.telemetry(ownerId, vehicleId, "mock", descriptors);
    expect(mockPartition.map((record) => record.latest?.source)).toEqual(["mock"]);
    const personalPartition = await runtimeOverview.telemetry(
      ownerId,
      vehicleId,
      "personal",
      descriptors
    );
    expect(personalPartition.every((record) => record.latest?.source !== "mock")).toBe(true);
    expect(personalPartition.map((record) => record.latest?.value)).toEqual([
      { kind: "numeric", value: 13 }
    ]);

    expect(await runtimeConnections.disconnect(ownerId, personalId)).toBe(true);
    const historical = await overviewService.forVehicle(principal(ownerId), vehicleId);
    expect(historical).toMatchObject({
      mode: "personal",
      health: "disconnected",
      telemetry: { fuelLitres: { state: "available", value: 13, provenance: "bmw" } }
    });
    // A disabled personal link still blocks a later mock link, so mock values cannot reappear.
    expect(await runtimeConnections.createMock(ownerId, vehicleId)).toBeNull();
  });

  it("distinguishes vehicle-reported unavailable from never received", async () => {
    await ingestFenced({
      ownerId: owners.personal,
      vehicleId: vehiclesByOwner.personal,
      connectionId: personalConnectionId,
      source: "bmw_rest",
      measurements: [
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.fuelPercent,
          value: null,
          unit: "percent",
          measuredAt: null
        })
      ]
    });
    const model = await overviewService.forVehicle(
      principal(owners.personal),
      vehiclesByOwner.personal
    );
    expect(model?.telemetry.fuelLitres).toEqual({ state: "no_data" });
    expect(model?.telemetry.batteryStateOfCharge).toEqual({ state: "no_data" });
    const fuelPercent = (
      await runtimeOverview.telemetry(owners.personal, vehiclesByOwner.personal, "personal", [
        OVERVIEW_TELEMETRY_DESCRIPTORS.fuelPercent
      ])
    )[0];
    expect(fuelPercent).toMatchObject({ latest: null, availability: { state: "unavailable" } });
    expect(model?.telemetry.fuelPercentage).toEqual({ kind: "none" });
  });

  it("never presents conflicted or quarantined values as current", async () => {
    const measuredAt = at("2026-11-28T12:30:00Z");
    const first = measurement({
      descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm,
      value: 101,
      unit: "km",
      measuredAt
    });
    await ingestFenced({
      ownerId: owners.personal,
      vehicleId: vehiclesByOwner.personal,
      connectionId: personalConnectionId,
      source: "bmw_rest",
      measurements: [first]
    });
    const accepted = await overviewService.forVehicle(
      principal(owners.personal),
      vehiclesByOwner.personal
    );
    expect(accepted?.telemetry.rangeKm).toMatchObject({ state: "available", value: 101 });

    const conflict = await ingestFenced({
      ownerId: owners.personal,
      vehicleId: vehiclesByOwner.personal,
      connectionId: personalConnectionId,
      source: "bmw_rest",
      measurements: [
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm,
          value: 140,
          unit: "km",
          measuredAt
        })
      ]
    });
    expect(conflict.conflicts).toBe(1);
    const record = (
      await runtimeOverview.telemetry(owners.personal, vehiclesByOwner.personal, "personal", [
        OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm
      ])
    )[0];
    expect(record?.latest).toMatchObject({
      value: { kind: "numeric", value: 101 },
      disputed: true
    });
    const disputed = await overviewService.forVehicle(
      principal(owners.personal),
      vehiclesByOwner.personal
    );
    expect(disputed?.telemetry.rangeKm).toEqual({
      state: "under_review",
      measuredAt,
      provenance: "bmw"
    });

    await ingestFenced({
      ownerId: owners.personal,
      vehicleId: vehiclesByOwner.personal,
      connectionId: personalConnectionId,
      source: "bmw_rest",
      measurements: [
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.batteryVoltage,
          value: null,
          unit: "volts",
          measuredAt: at("2026-11-28T12:31:00Z"),
          availability: "quarantined"
        })
      ]
    });
    const quarantined = await overviewService.forVehicle(
      principal(owners.personal),
      vehiclesByOwner.personal
    );
    expect(quarantined?.telemetry.batteryVoltage).toMatchObject({ state: "invalid" });

    const newer = at("2026-11-28T12:45:00Z");
    await ingestFenced({
      ownerId: owners.personal,
      vehicleId: vehiclesByOwner.personal,
      connectionId: personalConnectionId,
      source: "bmw_rest",
      measurements: [
        measurement({
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm,
          value: 95,
          unit: "km",
          measuredAt: newer
        })
      ]
    });
    const resolved = await overviewService.forVehicle(
      principal(owners.personal),
      vehiclesByOwner.personal
    );
    expect(resolved?.telemetry.rangeKm).toMatchObject({
      state: "available",
      value: 95,
      measuredAt: newer
    });
  });

  it("dates the status line by the newest data through either path (M12b follow-up)", async () => {
    const ownerId = owners.received;
    const vehicleId = vehiclesByOwner.received;
    const odometer = (km: number, measuredAt: string) =>
      measurement({
        descriptor: "vehicle.vehicle.travelledDistance",
        value: km,
        unit: "km",
        measuredAt: at(measuredAt)
      });
    const fuel = (litres: number, measuredAt: string) =>
      measurement({
        descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.fuelLitres,
        value: litres,
        unit: "litres",
        measuredAt: at(measuredAt)
      });
    const dataTime = async () =>
      (await overviewService.forVehicle(principal(ownerId), vehicleId))?.connection
        ?.lastDataReceivedAt ?? null;
    const restTime = async () =>
      (
        await administrative.db
          .select({ at: bmwConnections.lastSuccessfulSyncAt })
          .from(bmwConnections)
          .where(eq(bmwConnections.id, receivedConnectionId))
      )[0]?.at ?? null;
    /** A stream message through the worker's lease fence, as the MQTT path stores it. */
    const stream = async (receivedAt: string, measurements: NormalizedTelemetryInput[]) => {
      await administrative.db
        .update(bmwConnections)
        .set({
          streamStatus: "subscribed",
          leaseOwner: "synthetic-data-time-worker",
          leaseGeneration: 3,
          leaseExpiresAt: sql`now() + interval '5 minutes'`
        })
        .where(eq(bmwConnections.id, receivedConnectionId));
      return workerTelemetry.ingest({
        ownerId,
        vehicleId,
        connectionId: receivedConnectionId,
        source: "bmw_mqtt",
        receivedAt: at(receivedAt),
        leaseOwner: "synthetic-data-time-worker",
        leaseGeneration: 3,
        measurements
      });
    };

    expect(await dataTime()).toBeNull();

    // A REST snapshot at 17:18 (local 19:18), recorded as the last full sync.
    await ingestFenced({
      ownerId,
      vehicleId,
      connectionId: receivedConnectionId,
      source: "bmw_rest",
      receivedAt: at("2026-12-21T15:18:00Z"),
      measurements: [odometer(84_100, "2026-12-21T15:10:00Z"), fuel(40, "2026-12-21T15:10:00Z")]
    });
    await administrative.db
      .update(bmwConnections)
      .set({ lastSuccessfulSyncAt: at("2026-12-21T15:18:00Z") })
      .where(eq(bmwConnections.id, receivedConnectionId));
    expect(await dataTime()).toEqual(at("2026-12-21T15:18:00Z"));

    // The drive arrives through the stream: the line moves, the full-sync time does not.
    await stream("2026-12-21T17:24:00Z", [odometer(84_160, "2026-12-21T17:23:30Z")]);
    expect(await dataTime()).toEqual(at("2026-12-21T17:24:00Z"));
    expect(await restTime()).toEqual(at("2026-12-21T15:18:00Z"));

    // A late message with an older measurement, and a snapshot that brings nothing new, don't move it.
    await stream("2026-12-21T17:40:00Z", [fuel(41, "2026-12-21T15:00:00Z")]);
    await ingestFenced({
      ownerId,
      vehicleId,
      connectionId: receivedConnectionId,
      source: "bmw_rest",
      receivedAt: at("2026-12-21T17:45:00Z"),
      measurements: [odometer(84_160, "2026-12-21T17:23:30Z"), fuel(40, "2026-12-21T15:10:00Z")]
    });
    expect(await dataTime()).toEqual(at("2026-12-21T17:24:00Z"));
    const fuelState = (await overviewService.forVehicle(principal(ownerId), vehicleId))?.telemetry
      .fuelLitres;
    expect(fuelState).toMatchObject({ state: "available", value: 40 });

    // Another owner's vehicle receiving data later changes nothing here, and the reverse.
    const otherTime = async () =>
      (await overviewService.forVehicle(principal(owners.personal), vehiclesByOwner.personal))
        ?.connection?.lastDataReceivedAt ?? null;
    const otherBefore = await otherTime();
    await ingestFenced({
      ownerId: owners.personal,
      vehicleId: vehiclesByOwner.personal,
      connectionId: personalConnectionId,
      source: "bmw_rest",
      receivedAt: at("2026-12-21T19:00:00Z"),
      measurements: [fuel(20, "2026-12-21T18:59:00Z")]
    });
    expect(await dataTime()).toEqual(at("2026-12-21T17:24:00Z"));
    // Its own time is the newer of what it had (earlier tests store "now") and this arrival.
    const otherExpected = [otherBefore, at("2026-12-21T19:00:00Z")]
      .filter((value): value is Date => value !== null)
      .reduce((a, b) => (a > b ? a : b));
    expect(await otherTime()).toEqual(otherExpected);
    // Another owner can't read this vehicle's model at all.
    expect(await overviewService.forVehicle(principal(owners.attacker), vehicleId)).toBeNull();

    // A newer measurement through REST moves it too.
    await ingestFenced({
      ownerId,
      vehicleId,
      connectionId: receivedConnectionId,
      source: "bmw_rest",
      receivedAt: at("2026-12-21T19:50:00Z"),
      measurements: [fuel(38, "2026-12-21T19:45:00Z")]
    });
    expect(await dataTime()).toEqual(at("2026-12-21T19:50:00Z"));
    expect(await otherTime()).toEqual(otherExpected);
  });

  it("evaluates the stream lease with database time", async () => {
    const setLease = (expression: ReturnType<typeof sql>) =>
      administrative.db
        .update(bmwConnections)
        .set({
          streamStatus: "subscribed",
          leaseOwner: "synthetic-worker",
          leaseExpiresAt: expression
        })
        .where(eq(bmwConnections.id, leaseConnectionId));

    await setLease(sql`now() + interval '5 minutes'`);
    let snapshot = await runtimeOverview.read(owners.lease, vehiclesByOwner.lease, descriptors);
    expect(snapshot.link?.leaseActive).toBe(true);
    expect(
      (await overviewService.forVehicle(principal(owners.lease), vehiclesByOwner.lease))?.health
    ).toBe("live");

    await setLease(sql`now() - interval '1 second'`);
    snapshot = await runtimeOverview.read(owners.lease, vehiclesByOwner.lease, descriptors);
    expect(snapshot.link?.leaseActive).toBe(false);
    expect(
      (await overviewService.forVehicle(principal(owners.lease), vehiclesByOwner.lease))?.health
    ).toBe("connected_not_streaming");

    await administrative.db
      .update(bmwConnections)
      .set({ leaseOwner: null, leaseExpiresAt: null, streamStatus: "stopped" })
      .where(eq(bmwConnections.id, leaseConnectionId));
    snapshot = await runtimeOverview.read(owners.lease, vehiclesByOwner.lease, descriptors);
    expect(snapshot.link?.leaseActive).toBe(false);
  });

  it("reports a link disabled while its connection is not disconnected as inactive", async () => {
    // M5a: a BMW-verified VIN is locked, so the production garage update now rejects the VIN
    // change that previously disabled this link and leaves the link enabled.
    await expect(
      runtimeGarage.update(
        owners.lease,
        vehiclesByOwner.lease,
        {
          registrationNumber: null,
          vin: "WBAMVERV000000009",
          model: "Synthetic lease",
          chassis: null,
          modelYear: null,
          engine: null,
          fuelType: null,
          preferredFuelGrade: null,
          fuelTankLiters: null,
          acquiredOn: null,
          acquisitionKm: null,
          acquisitionPriceEurCents: null
        },
        { confirmVinCorrection: true }
      )
    ).rejects.toMatchObject({ name: "VinPolicyError", decision: "locked" });
    const [stillEnabled] = await administrative.db
      .select({ enabled: bmwVehicleLinks.enabled })
      .from(bmwVehicleLinks)
      .where(eq(bmwVehicleLinks.vehicleId, vehiclesByOwner.lease));
    expect(stillEnabled?.enabled).toBe(true);
    // The retained defense-in-depth path (a link disabled without an owner disconnect) still
    // yields the inactive read-model state.
    await administrative.db
      .update(bmwVehicleLinks)
      .set({ enabled: false, updatedAt: new Date() })
      .where(eq(bmwVehicleLinks.vehicleId, vehiclesByOwner.lease));
    const model = await overviewService.forVehicle(principal(owners.lease), vehiclesByOwner.lease);
    expect(model).toMatchObject({
      mode: "personal",
      health: "disconnected",
      connection: { inactiveReason: "link_inactive" }
    });
    expect(model?.connection?.historicalSince).toBeInstanceOf(Date);
  });
});
