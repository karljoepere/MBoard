import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWorkerOnce } from "../../../apps/worker/src/index";

import { BmwConnectionRepository, TelemetryRepository } from "./bmw-repositories";
import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { odometerReadings, telemetryRaw, telemetrySamples, users, vehicles } from "./schema";

const environment = readDatabaseEnvironment();
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl) throw new Error("Integration tests require DATABASE_MIGRATION_URL.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const workerPassword = "synthetic-test-worker-password";
const workerUrl = new URL(migrationUrl);
workerUrl.username = "mboard_test_worker";
workerUrl.password = workerPassword;
const worker = createDatabase(workerUrl.toString());

const ownerA = randomUUID();
const ownerB = randomUUID();
const vehicleA = randomUUID();
const vehicleB = randomUUID();

const runtimeConnections = new BmwConnectionRepository(runtime.db);
const workerConnections = new BmwConnectionRepository(worker.db);
const workerTelemetry = new TelemetryRepository(worker.db);

function measurement(input: {
  descriptor: string;
  value: number | null;
  measuredAt: string;
  dedupKey: string;
  availability?: "available" | "unavailable" | "quarantined";
}) {
  return {
    descriptor: input.descriptor,
    measuredAt: new Date(input.measuredAt),
    providerEnvelopeAt: null,
    normalizedValue: input.value,
    canonicalUnit: input.descriptor.includes("travelledDistance")
      ? ("km" as const)
      : ("litres" as const),
    originalValue: input.value === null ? null : String(input.value),
    originalUnit: input.descriptor.includes("travelledDistance") ? "km" : "l",
    availability: input.availability ?? (input.value === null ? "unavailable" : "available"),
    reason: input.value === null ? "provider_value_unavailable" : null,
    dedupKey: input.dedupKey
  };
}

beforeAll(async () => {
  await administrative.pool.query(
    `alter role mboard_test_worker login password '${workerPassword}'`
  );
  await administrative.db.insert(users).values([
    {
      id: ownerA,
      email: "bmw-owner-a@example.invalid",
      name: "Synthetic BMW Owner A",
      emailVerified: true,
      applicationAccessEnabled: true
    },
    {
      id: ownerB,
      email: "bmw-owner-b@example.invalid",
      name: "Synthetic BMW Owner B",
      emailVerified: true,
      applicationAccessEnabled: true
    }
  ]);
  await administrative.db.insert(vehicles).values([
    { id: vehicleA, ownerId: ownerA, model: "Synthetic A" },
    { id: vehicleB, ownerId: ownerB, model: "Synthetic B" }
  ]);
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("BMW worker lease and telemetry ingestion", () => {
  it("claims sync work with a narrow worker role and fences stale leases", async () => {
    const connection = await runtimeConnections.createMock(ownerA, vehicleA);
    expect(connection?.providerMode).toBe("mock");
    await runtimeConnections.requestSync(ownerA, connection!.id, vehicleA);
    const claimed = await workerConnections.claimNextSync(new Date("2026-11-27T00:00:00Z"));
    expect(claimed).toMatchObject({
      owner_id: ownerA,
      connection_id: connection!.id,
      attempt_count: 1
    });
    expect(
      await workerConnections.retrySync({
        ownerId: ownerA,
        runId: claimed!.id,
        connectionId: connection!.id,
        errorCode: "provider_unavailable",
        nextAttemptAt: new Date("2026-11-27T00:02:00Z")
      })
    ).toBe(true);
    expect(await workerConnections.claimNextSync(new Date("2026-11-27T00:01:59Z"))).toBeNull();
    const retried = await workerConnections.claimNextSync(new Date("2026-11-27T00:02:00Z"));
    expect(retried).toMatchObject({ id: claimed!.id, attempt_count: 2 });
    expect(
      await workerConnections.completeSync({
        ownerId: ownerA,
        runId: retried!.id,
        connectionId: connection!.id,
        status: "succeeded"
      })
    ).toBe(true);

    const first = await workerConnections.acquireLease({
      ownerId: ownerA,
      connectionId: connection!.id,
      workerId: "worker-a",
      now: new Date("2026-11-27T00:00:00Z"),
      durationMs: 60_000
    });
    expect(first?.generation).toBeGreaterThan(0);
    expect(
      await workerConnections.renewLease({
        ownerId: ownerA,
        connectionId: connection!.id,
        workerId: "worker-a",
        generation: first!.generation,
        now: new Date("2026-11-27T00:00:30Z"),
        durationMs: 60_000
      })
    ).toBe(true);
    expect(
      await workerConnections.renewLease({
        ownerId: ownerA,
        connectionId: connection!.id,
        workerId: "stale-worker",
        generation: first!.generation,
        now: new Date("2026-11-27T00:00:31Z"),
        durationMs: 60_000
      })
    ).toBe(false);
    expect(
      await workerConnections.setStreamStatus({
        ownerId: ownerA,
        connectionId: connection!.id,
        workerId: "worker-a",
        generation: first!.generation,
        status: "subscribed",
        errorCode: null
      })
    ).toBe(true);
    expect(
      await workerConnections.setStreamStatus({
        ownerId: ownerA,
        connectionId: connection!.id,
        workerId: "stale-worker",
        generation: first!.generation,
        status: "error",
        errorCode: "stale_update"
      })
    ).toBe(false);

    const rotation = {
      ownerId: ownerA,
      connectionId: connection!.id,
      expectedTokenVersion: 0,
      encryptedAccessToken: "synthetic-access-envelope",
      encryptedIdToken: "synthetic-id-envelope",
      encryptedRefreshToken: "synthetic-refresh-envelope",
      accessTokenExpiresAt: new Date("2026-11-27T01:00:00Z"),
      idTokenExpiresAt: new Date("2026-11-27T01:00:00Z"),
      refreshTokenExpiresAt: new Date("2026-12-11T00:00:00Z")
    };
    const rotations = await Promise.all([
      workerConnections.rotateTokens(rotation),
      workerConnections.rotateTokens(rotation)
    ]);
    expect(rotations.sort()).toEqual([false, true]);
  });

  it("deduplicates, quarantines conflicts, preserves latest, and integrates BMW odometer", async () => {
    const [connection] = await runtimeConnections.listSafe(ownerA);
    const descriptor = "vehicle.vehicle.travelledDistance";
    const receivedAt = new Date("2026-11-27T01:00:00Z");
    const result = await workerTelemetry.ingest({
      ownerId: ownerA,
      vehicleId: vehicleA,
      connectionId: connection!.id,
      source: "mock",
      receivedAt,
      measurements: [
        measurement({
          descriptor,
          value: 64_000,
          measuredAt: "2026-11-27T00:30:00Z",
          dedupKey: "odo-new"
        }),
        measurement({
          descriptor,
          value: 63_000,
          measuredAt: "2026-11-26T00:30:00Z",
          dedupKey: "odo-old"
        }),
        measurement({
          descriptor,
          value: null,
          measuredAt: "2026-11-27T00:45:00Z",
          dedupKey: "odo-null"
        })
      ],
      sanitizedRaw: { descriptors: [descriptor] }
    });
    expect(result).toEqual({ inserted: 3, duplicates: 0, conflicts: 0 });
    const duplicate = await workerTelemetry.ingest({
      ownerId: ownerA,
      vehicleId: vehicleA,
      connectionId: connection!.id,
      source: "mock",
      receivedAt,
      measurements: [
        measurement({
          descriptor,
          value: 64_000,
          measuredAt: "2026-11-27T00:30:00Z",
          dedupKey: "odo-new"
        }),
        measurement({
          descriptor,
          value: 64_001,
          measuredAt: "2026-11-27T00:30:00Z",
          dedupKey: "odo-conflict"
        })
      ]
    });
    expect(duplicate).toEqual({ inserted: 1, duplicates: 1, conflicts: 1 });
    expect((await workerTelemetry.latest(ownerA, vehicleA))[0]).toMatchObject({
      normalizedValue: "64000.000000",
      measuredAt: new Date("2026-11-27T00:30:00Z")
    });
    const samples = await administrative.db
      .select()
      .from(telemetrySamples)
      .where(eq(telemetrySamples.ownerId, ownerA));
    expect(samples.filter(({ availability }) => availability === "conflict")).toHaveLength(1);
    const odometer = await administrative.db
      .select()
      .from(odometerReadings)
      .where(eq(odometerReadings.ownerId, ownerA));
    expect(odometer.filter(({ provenance }) => provenance === "bmw")).toHaveLength(2);
  });

  it("processes a deterministic mock snapshot through the real worker boundary", async () => {
    const connection = await runtimeConnections.createMock(ownerB, vehicleB);
    expect(connection).not.toBeNull();
    expect(await runtimeConnections.requestSync(ownerB, connection!.id, vehicleB)).toBe(true);

    expect(
      await runWorkerOnce({
        connections: workerConnections,
        telemetry: workerTelemetry,
        environment: {
          APP_ENV: "test",
          DATABASE_WORKER_URL: workerUrl.toString(),
          BMW_PROVIDER: "mock",
          BMW_PERSONAL_ENABLED: false
        },
        keyring: null
      })
    ).toBe(true);
    const latest = await new TelemetryRepository(runtime.db).latest(ownerB, vehicleB);
    expect(latest.length).toBeGreaterThan(0);
    expect(latest.some(({ source }) => source === "mock")).toBe(true);

    const reconcileAt = new Date("2026-11-27T06:30:00Z");
    expect(
      await workerConnections.requestReconcile(ownerB, connection!.id, vehicleB, reconcileAt)
    ).toBe(true);
    expect(
      await workerConnections.requestReconcile(ownerB, connection!.id, vehicleB, reconcileAt)
    ).toBe(true);
    const reconcile = await workerConnections.claimNextSync(reconcileAt);
    expect(reconcile).toMatchObject({ kind: "reconcile", owner_id: ownerB });
    expect(
      await workerConnections.completeSync({
        ownerId: ownerB,
        runId: reconcile!.id,
        connectionId: connection!.id,
        status: "succeeded"
      })
    ).toBe(true);
    expect(await workerConnections.claimNextSync(reconcileAt)).toBeNull();
  });

  it("enforces cross-tenant RLS and raw retention without deleting history", async () => {
    const [connection] = await runtimeConnections.listSafe(ownerA);
    await expect(
      workerTelemetry.ingest({
        ownerId: ownerB,
        vehicleId: vehicleA,
        connectionId: connection!.id,
        source: "mock",
        receivedAt: new Date(),
        measurements: []
      })
    ).rejects.toThrow(/scope|unavailable/i);
    const beforeSamples = await administrative.db
      .select()
      .from(telemetrySamples)
      .where(eq(telemetrySamples.ownerId, ownerA));
    await administrative.db
      .update(telemetryRaw)
      .set({ expiresAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(telemetryRaw.ownerId, ownerA));
    const cleanup = await workerTelemetry.cleanup(new Date("2026-11-27T00:00:00Z"));
    expect(cleanup.rawDeleted).toBeGreaterThan(0);
    expect(
      await administrative.db
        .select()
        .from(telemetrySamples)
        .where(eq(telemetrySamples.ownerId, ownerA))
    ).toHaveLength(beforeSamples.length);
  });
});
