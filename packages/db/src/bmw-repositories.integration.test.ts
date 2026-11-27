import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWorkerOnce } from "../../../apps/worker/src/index";

import { BmwConnectionRepository, TelemetryRepository } from "./bmw-repositories";
import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { OdometerRepository } from "./repositories";
import {
  bmwConnections,
  bmwVehicleLinks,
  odometerReadings,
  syncRuns,
  telemetryRaw,
  telemetrySamples,
  users,
  vehicles
} from "./schema";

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
const ownerC = randomUUID();
const ownerD = randomUUID();
const vehicleA = randomUUID();
const vehicleB = randomUUID();
const vehicleC = randomUUID();
const vehicleD = randomUUID();
const personalConnectionId = randomUUID();
const authorizationConnectionId = randomUUID();

const runtimeConnections = new BmwConnectionRepository(runtime.db);
const workerConnections = new BmwConnectionRepository(worker.db);
const workerTelemetry = new TelemetryRepository(worker.db);
const runtimeOdometer = new OdometerRepository(runtime.db);
let personalLeaseGeneration = 0;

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
    },
    {
      id: ownerC,
      email: "bmw-owner-c@example.invalid",
      name: "Synthetic BMW Owner C",
      emailVerified: true,
      applicationAccessEnabled: true
    },
    {
      id: ownerD,
      email: "bmw-owner-d@example.invalid",
      name: "Synthetic BMW Owner D",
      emailVerified: true,
      applicationAccessEnabled: true
    }
  ]);
  await administrative.db.insert(vehicles).values([
    { id: vehicleA, ownerId: ownerA, model: "Synthetic A" },
    { id: vehicleB, ownerId: ownerB, model: "Synthetic B" },
    {
      id: vehicleC,
      ownerId: ownerC,
      model: "Synthetic C",
      vin: "WBAAAAAA000000001"
    },
    {
      id: vehicleD,
      ownerId: ownerD,
      model: "Synthetic D",
      vin: "WBAAAAAA000000002"
    }
  ]);
  await administrative.db.insert(bmwConnections).values({
    id: personalConnectionId,
    ownerId: ownerC,
    providerMode: "personal",
    status: "ready",
    liveEnabled: true,
    personalOwnerHash: "synthetic-owner-gate"
  });
  await administrative.db.insert(bmwConnections).values({
    id: authorizationConnectionId,
    ownerId: ownerD,
    providerMode: "personal",
    status: "authorization_pending",
    liveEnabled: true,
    personalOwnerHash: "synthetic-owner-d-gate"
  });
  await administrative.db.insert(bmwVehicleLinks).values({
    ownerId: ownerC,
    vehicleId: vehicleC,
    providerMode: "personal",
    connectionId: personalConnectionId,
    externalVin: "WBAAAAAA000000001",
    containerId: "synthetic-container",
    enabled: true,
    verifiedAt: new Date("2026-11-27T00:00:00Z")
  });
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("BMW worker lease and telemetry ingestion", () => {
  it("claims sync work with a narrow worker role and fences stale leases", async () => {
    const connection = await runtimeConnections.createMock(ownerA, vehicleA);
    expect(connection?.providerMode).toBe("mock");
    await runtimeConnections.requestSync(ownerA, connection!.id, vehicleA);
    const claimed = await workerConnections.claimNextSync(
      "worker-a",
      new Date("2026-11-27T00:00:00Z")
    );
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
        nextAttemptAt: new Date("2026-11-27T00:02:00Z"),
        claimToken: claimed!.claim_token
      })
    ).toBe(true);
    expect(
      await workerConnections.claimNextSync("worker-a", new Date("2026-11-27T00:01:59Z"))
    ).toBeNull();
    const retried = await workerConnections.claimNextSync(
      "worker-a",
      new Date("2026-11-27T00:02:00Z")
    );
    expect(retried).toMatchObject({ id: claimed!.id, attempt_count: 2 });
    expect(
      await workerConnections.completeSync({
        ownerId: ownerA,
        runId: retried!.id,
        connectionId: connection!.id,
        status: "succeeded",
        claimToken: retried!.claim_token
      })
    ).toBe(true);

    const first = await workerConnections.acquireLease({
      ownerId: ownerC,
      connectionId: personalConnectionId,
      workerId: "stream-session-a",
      now: new Date("2026-11-27T00:00:00Z"),
      durationMs: 60_000
    });
    expect(first?.generation).toBeGreaterThan(0);
    expect(
      await workerConnections.acquireLease({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stream-session-a",
        now: new Date("2026-11-27T00:00:01Z"),
        durationMs: 60_000
      })
    ).toBeNull();
    expect(
      await workerConnections.renewLease({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stream-session-a",
        generation: first!.generation,
        now: new Date("2026-11-27T00:00:30Z"),
        durationMs: 60_000
      })
    ).toBe(true);
    expect(
      await workerConnections.renewLease({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stale-worker",
        generation: first!.generation,
        now: new Date("2026-11-27T00:00:31Z"),
        durationMs: 60_000
      })
    ).toBe(false);
    expect(
      await workerConnections.setStreamStatus({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stream-session-a",
        generation: first!.generation,
        status: "subscribed",
        errorCode: null
      })
    ).toBe(true);
    expect(
      await workerConnections.setStreamStatus({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stale-worker",
        generation: first!.generation,
        status: "error",
        errorCode: "stale_update"
      })
    ).toBe(false);

    const rotation = {
      ownerId: ownerC,
      connectionId: personalConnectionId,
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

    expect(await runtimeConnections.requestSync(ownerC, personalConnectionId, vehicleC)).toBe(true);
    const restRun = await workerConnections.claimNextSync(
      "rest-session",
      new Date("2026-11-27T00:00:40Z")
    );
    expect(restRun).toMatchObject({ owner_id: ownerC, connection_id: personalConnectionId });
    await expect(
      workerTelemetry.ingest({
        ownerId: ownerC,
        vehicleId: vehicleC,
        connectionId: personalConnectionId,
        source: "bmw_rest",
        receivedAt: new Date("2026-11-27T00:00:41Z"),
        syncRunId: restRun!.id,
        syncClaimToken: restRun!.claim_token,
        measurements: [
          measurement({
            descriptor: "vehicle.drivetrain.fuelSystem.remainingFuel",
            value: 31,
            measuredAt: "2026-11-27T00:00:40Z",
            dedupKey: "personal-rest-fuel"
          })
        ]
      })
    ).resolves.toMatchObject({ inserted: 1 });
    expect(
      await workerConnections.renewLease({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stream-session-a",
        generation: first!.generation,
        now: new Date("2026-11-27T00:00:45Z"),
        durationMs: 60_000
      })
    ).toBe(true);
    await workerConnections.completeSync({
      ownerId: ownerC,
      runId: restRun!.id,
      connectionId: personalConnectionId,
      status: "succeeded",
      claimToken: restRun!.claim_token
    });
    const takeover = await workerConnections.acquireLease({
      ownerId: ownerC,
      connectionId: personalConnectionId,
      workerId: "stream-session-b",
      now: new Date("2026-11-27T00:01:46Z"),
      durationMs: 60_000
    });
    expect(takeover!.generation).toBeGreaterThan(first!.generation);
    personalLeaseGeneration = takeover!.generation;
    await expect(
      workerTelemetry.ingest({
        ownerId: ownerC,
        vehicleId: vehicleC,
        connectionId: personalConnectionId,
        source: "bmw_mqtt",
        receivedAt: new Date("2026-11-27T00:01:47Z"),
        leaseOwner: "stream-session-a",
        leaseGeneration: first!.generation,
        measurements: []
      })
    ).rejects.toThrow(/stale/i);
  });

  it("deduplicates, quarantines conflicts, preserves latest, and integrates BMW odometer", async () => {
    const [connection] = await runtimeConnections.listSafe(ownerA);
    await runtimeConnections.requestSync(ownerA, connection!.id, vehicleA);
    const sync = await workerConnections.claimNextSync(
      "worker-telemetry",
      new Date("2026-11-27T01:00:00Z")
    );
    const descriptor = "vehicle.vehicle.travelledDistance";
    const receivedAt = new Date("2026-11-27T01:00:00Z");
    const result = await workerTelemetry.ingest({
      ownerId: ownerA,
      vehicleId: vehicleA,
      connectionId: connection!.id,
      source: "mock",
      receivedAt,
      syncRunId: sync!.id,
      syncClaimToken: sync!.claim_token,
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
      syncRunId: sync!.id,
      syncClaimToken: sync!.claim_token,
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
    expect((await workerTelemetry.latest(ownerA, vehicleA, "mock"))[0]).toMatchObject({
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
    expect(odometer.filter(({ provenance }) => provenance === "bmw")).toHaveLength(0);
    await workerConnections.completeSync({
      ownerId: ownerA,
      runId: sync!.id,
      connectionId: connection!.id,
      status: "succeeded",
      claimToken: sync!.claim_token
    });
  });

  it("serializes the complete external refresh operation", async () => {
    let externalProviderCalls = 0;
    const baseline = await workerConnections.getPrivateConnection(ownerC, personalConnectionId);
    const refresh = async (current: NonNullable<typeof baseline>) => {
      if (current.tokenVersion > baseline!.tokenVersion)
        return {
          value: "reused",
          encryptedAccessToken: current.encryptedAccessToken!,
          encryptedIdToken: current.encryptedIdToken!,
          accessTokenExpiresAt: current.accessTokenExpiresAt!,
          idTokenExpiresAt: current.idTokenExpiresAt!,
          write: false
        };
      externalProviderCalls += 1;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      return {
        value: "refreshed",
        encryptedAccessToken: "synthetic-refreshed-access",
        encryptedIdToken: "synthetic-refreshed-id",
        encryptedRefreshToken: "synthetic-refreshed-refresh",
        accessTokenExpiresAt: new Date("2026-11-27T03:00:00Z"),
        idTokenExpiresAt: new Date("2026-11-27T03:00:00Z"),
        refreshTokenExpiresAt: new Date("2026-12-11T02:00:00Z")
      };
    };
    const results = await Promise.all([
      workerConnections.withSerializedRefresh({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        now: new Date("2026-11-27T00:02:00Z"),
        streamFence: { leaseOwner: "stream-session-b", leaseGeneration: personalLeaseGeneration },
        refresh
      }),
      workerConnections.withSerializedRefresh({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        now: new Date("2026-11-27T00:02:00Z"),
        streamFence: { leaseOwner: "stream-session-b", leaseGeneration: personalLeaseGeneration },
        refresh
      })
    ]);
    expect(externalProviderCalls).toBe(1);
    expect(results.sort()).toEqual(["refreshed", "reused"]);
  });

  it("enforces a shared UTC-day REST budget atomically", async () => {
    const at = new Date("2026-11-27T23:59:00Z");
    const reservations = await Promise.all(
      Array.from({ length: 55 }, () =>
        workerConnections.reserveRestRequest(ownerC, personalConnectionId, at)
      )
    );
    expect(reservations.filter(({ allowed }) => allowed)).toHaveLength(50);
    expect(reservations.filter(({ allowed }) => !allowed)).toHaveLength(5);
    expect(reservations[0]?.resetAt.toISOString()).toBe("2026-11-28T00:00:00.000Z");
    await expect(
      workerConnections.reserveRestRequest(
        ownerC,
        personalConnectionId,
        new Date("2026-11-28T00:00:00Z")
      )
    ).resolves.toMatchObject({ allowed: true, remaining: 49 });
  });

  it("leaves a connection disconnected when disconnect races an in-flight refresh", async () => {
    let releaseProvider!: () => void;
    let providerEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      providerEntered = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const refresh = workerConnections.withSerializedRefresh({
      ownerId: ownerC,
      connectionId: personalConnectionId,
      now: new Date("2026-11-27T00:02:01Z"),
      streamFence: { leaseOwner: "stream-session-b", leaseGeneration: personalLeaseGeneration },
      refresh: async () => {
        providerEntered();
        await released;
        return {
          value: true,
          encryptedAccessToken: "synthetic-racing-access",
          encryptedIdToken: "synthetic-racing-id",
          encryptedRefreshToken: "synthetic-racing-refresh",
          accessTokenExpiresAt: new Date("2026-11-27T04:00:00Z"),
          idTokenExpiresAt: new Date("2026-11-27T04:00:00Z"),
          refreshTokenExpiresAt: new Date("2026-12-11T02:00:00Z")
        };
      }
    });
    await entered;
    const disconnect = runtimeConnections.disconnect(ownerC, personalConnectionId);
    releaseProvider();
    await expect(refresh).resolves.toBe(true);
    await expect(disconnect).resolves.toBe(true);
    await expect(
      runtimeConnections.getPrivateConnection(ownerC, personalConnectionId)
    ).resolves.toMatchObject({
      status: "disconnected",
      encryptedAccessToken: null,
      encryptedIdToken: null,
      encryptedRefreshToken: null
    });
  });

  it("keeps mock history isolated when a vehicle switches to personal mode", async () => {
    const personalId = randomUUID();
    await administrative.db
      .update(vehicles)
      .set({ vin: "WBAAAAAA000000003" })
      .where(eq(vehicles.id, vehicleA));
    await administrative.db.insert(bmwConnections).values({
      id: personalId,
      ownerId: ownerA,
      providerMode: "personal",
      status: "ready",
      liveEnabled: true,
      personalOwnerHash: "synthetic-owner-a-gate"
    });
    await administrative.db
      .update(bmwVehicleLinks)
      .set({
        connectionId: personalId,
        providerMode: "personal",
        externalVin: "WBAAAAAA000000003",
        containerId: "synthetic-personal-container",
        enabled: true
      })
      .where(eq(bmwVehicleLinks.vehicleId, vehicleA));
    await expect(runtimeConnections.getLinkedConnection(ownerA, vehicleA)).resolves.toMatchObject({
      id: personalId,
      providerMode: "personal"
    });
    expect(await runtimeConnections.createMock(ownerA, vehicleA)).toBeNull();
    expect(await runtimeConnections.requestSync(ownerA, personalId, vehicleA)).toBe(true);
    await runtimeOdometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicleA,
      km: 65_000,
      measuredAt: new Date("2026-11-27T00:30:00Z"),
      now: new Date("2026-11-27T02:00:00Z")
    });
    const run = await workerConnections.claimNextSync(
      "personal-switch-worker",
      new Date("2026-11-27T02:00:00Z")
    );
    await workerTelemetry.ingest({
      ownerId: ownerA,
      vehicleId: vehicleA,
      connectionId: personalId,
      source: "bmw_rest",
      receivedAt: new Date("2026-11-27T02:00:01Z"),
      syncRunId: run!.id,
      syncClaimToken: run!.claim_token,
      measurements: [
        measurement({
          descriptor: "vehicle.vehicle.travelledDistance",
          value: 65_000,
          measuredAt: "2026-11-27T00:30:00Z",
          dedupKey: "odo-new"
        })
      ]
    });
    expect(await workerTelemetry.latest(ownerA, vehicleA, "mock")).toEqual([
      expect.objectContaining({ normalizedValue: "64000.000000", source: "mock" })
    ]);
    expect(await workerTelemetry.latest(ownerA, vehicleA, "personal")).toEqual([
      expect.objectContaining({ normalizedValue: "65000.000000", source: "bmw_rest" })
    ]);
    const odometer = await administrative.db
      .select()
      .from(odometerReadings)
      .where(eq(odometerReadings.ownerId, ownerA));
    expect(odometer.filter(({ provenance }) => provenance === "bmw")).toHaveLength(1);
    expect(odometer.filter(({ reviewStatus }) => reviewStatus === "accepted")).toHaveLength(2);
    await workerConnections.completeSync({
      ownerId: ownerA,
      runId: run!.id,
      connectionId: personalId,
      status: "succeeded",
      claimToken: run!.claim_token
    });
    await administrative.db
      .update(vehicles)
      .set({ vin: "WBAAAAAA000000004" })
      .where(eq(vehicles.id, vehicleA));
    await runtimeConnections.requestSync(ownerA, personalId, vehicleA);
    const staleVinRun = await workerConnections.claimNextSync(
      "stale-vin-worker",
      new Date("2026-11-27T02:10:00Z")
    );
    await expect(
      workerTelemetry.ingest({
        ownerId: ownerA,
        vehicleId: vehicleA,
        connectionId: personalId,
        source: "bmw_rest",
        receivedAt: new Date("2026-11-27T02:10:01Z"),
        syncRunId: staleVinRun!.id,
        syncClaimToken: staleVinRun!.claim_token,
        measurements: []
      })
    ).rejects.toThrow(/identity/i);
    await workerConnections.completeSync({
      ownerId: ownerA,
      runId: staleVinRun!.id,
      connectionId: personalId,
      status: "cancelled",
      claimToken: staleVinRun!.claim_token
    });
  });

  it("serializes authorization polling, persists slow_down, and fences disconnect", async () => {
    const attemptId = randomUUID();
    const startedAt = new Date();
    const saved = await runtimeConnections.saveAuthorizationAttempt({
      id: attemptId,
      ownerId: ownerD,
      connectionId: authorizationConnectionId,
      vehicleId: vehicleD,
      encryptedDeviceCode: "synthetic-device-envelope",
      encryptedCodeVerifier: "synthetic-verifier-envelope",
      encryptedUserCode: "synthetic-user-code-envelope",
      verificationUri: "https://customer.bmwgroup.com/device",
      pollIntervalSeconds: 5,
      expiresAt: new Date(startedAt.getTime() + 10 * 60_000),
      expectedStateVersion: 0
    });
    expect(saved).not.toBeNull();
    const now = new Date(startedAt.getTime() + 1_000);
    const claims = await Promise.all([
      runtimeConnections.claimAuthorizationPoll(ownerD, attemptId, now),
      runtimeConnections.claimAuthorizationPoll(ownerD, attemptId, now)
    ]);
    const claimed = claims.find((claim) => claim.kind === "claimed");
    expect(claims.filter((claim) => claim.kind === "claimed")).toHaveLength(1);
    expect(claims.some((claim) => claim.kind === "too_soon")).toBe(true);
    if (!claimed || claimed.kind !== "claimed") throw new Error("Synthetic poll was not claimed.");
    expect(
      await runtimeConnections.finishAuthorizationPending({
        ownerId: ownerD,
        attemptId,
        claimToken: claimed.claimToken,
        slowDownSeconds: 5,
        now
      })
    ).toBe(true);
    const slowed = await runtimeConnections.getAuthorizationAttempt(ownerD, attemptId);
    expect(slowed?.pollIntervalSeconds).toBe(10);
    expect(
      await runtimeConnections.claimAuthorizationPoll(
        ownerD,
        attemptId,
        new Date(slowed!.nextPollAt.getTime() - 1)
      )
    ).toMatchObject({ kind: "too_soon" });
    const secondClaim = await runtimeConnections.claimAuthorizationPoll(
      ownerD,
      attemptId,
      slowed!.nextPollAt
    );
    if (secondClaim.kind !== "claimed") throw new Error("Synthetic second poll was not claimed.");
    expect(await runtimeConnections.disconnect(ownerD, authorizationConnectionId)).toBe(true);
    expect(
      await runtimeConnections.completeAuthorization({
        ownerId: ownerD,
        attemptId,
        claimToken: secondClaim.claimToken,
        connectionId: authorizationConnectionId,
        externalAccountHash: "synthetic-account-hash",
        encryptedAccessToken: "synthetic-access-envelope",
        encryptedIdToken: "synthetic-id-envelope",
        encryptedRefreshToken: "synthetic-refresh-envelope",
        accessTokenExpiresAt: new Date(now.getTime() + 60 * 60_000),
        idTokenExpiresAt: new Date(now.getTime() + 60 * 60_000),
        refreshTokenExpiresAt: new Date(now.getTime() + 14 * 24 * 60 * 60_000)
      })
    ).toBe(false);
    const cancelled = await runtimeConnections.getAuthorizationAttempt(ownerD, attemptId);
    expect(cancelled).toMatchObject({
      status: "cancelled",
      encryptedDeviceCode: null,
      encryptedCodeVerifier: null,
      encryptedUserCode: null
    });
    const reactivated = await runtimeConnections.createPersonalConnection({
      connectionId: authorizationConnectionId,
      ownerId: ownerD,
      vehicleId: vehicleD,
      encryptedClientId: "synthetic-client-envelope",
      encryptedStreamingUsername: "synthetic-stream-envelope",
      personalOwnerHash: "synthetic-owner-d-gate"
    });
    const finalAttemptId = randomUUID();
    await runtimeConnections.saveAuthorizationAttempt({
      id: finalAttemptId,
      ownerId: ownerD,
      connectionId: authorizationConnectionId,
      vehicleId: vehicleD,
      encryptedDeviceCode: "synthetic-device-envelope-2",
      encryptedCodeVerifier: "synthetic-verifier-envelope-2",
      encryptedUserCode: "synthetic-user-code-envelope-2",
      verificationUri: "https://customer.bmwgroup.com/device",
      pollIntervalSeconds: 5,
      expiresAt: new Date(startedAt.getTime() + 20 * 60_000),
      expectedStateVersion: reactivated!.stateVersion
    });
    const finalPoll = await runtimeConnections.claimAuthorizationPoll(
      ownerD,
      finalAttemptId,
      new Date()
    );
    if (finalPoll.kind !== "claimed") throw new Error("Final synthetic poll was not claimed.");
    expect(
      await runtimeConnections.completeAuthorization({
        ownerId: ownerD,
        attemptId: finalAttemptId,
        claimToken: finalPoll.claimToken,
        connectionId: authorizationConnectionId,
        externalAccountHash: "synthetic-account-hash",
        encryptedAccessToken: "synthetic-access-envelope-2",
        encryptedIdToken: "synthetic-id-envelope-2",
        encryptedRefreshToken: "synthetic-refresh-envelope-2",
        accessTokenExpiresAt: new Date(now.getTime() + 60 * 60_000),
        idTokenExpiresAt: new Date(now.getTime() + 60 * 60_000),
        refreshTokenExpiresAt: new Date(now.getTime() + 14 * 24 * 60 * 60_000)
      })
    ).toBe(true);
    const linkClaims = await Promise.all([
      runtimeConnections.claimAuthorizationLink(ownerD, finalAttemptId),
      runtimeConnections.claimAuthorizationLink(ownerD, finalAttemptId)
    ]);
    const finalLink = linkClaims.find(Boolean);
    expect(linkClaims.filter(Boolean)).toHaveLength(1);
    expect(
      await runtimeConnections.finishAuthorizationLink({
        ownerId: ownerD,
        attemptId: finalAttemptId,
        claimToken: finalLink!.claimToken,
        linked: true
      })
    ).toBe(true);
    expect(await runtimeConnections.claimAuthorizationLink(ownerD, finalAttemptId)).toBeNull();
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
        keyring: null,
        processId: "worker-test",
        ownerGateHash: null
      })
    ).toBe(true);
    const latest = await new TelemetryRepository(runtime.db).latest(ownerB, vehicleB, "mock");
    expect(latest.length).toBeGreaterThan(0);
    expect(latest.some(({ source }) => source === "mock")).toBe(true);

    const reconcileAt = new Date("2026-11-28T06:30:00Z");
    expect(
      await workerConnections.requestReconcile(ownerB, connection!.id, vehicleB, reconcileAt)
    ).toBe(true);
    expect(
      await workerConnections.requestReconcile(ownerB, connection!.id, vehicleB, reconcileAt)
    ).toBe(true);
    const reconcile = await workerConnections.claimNextSync("worker-test", reconcileAt);
    expect(reconcile).toMatchObject({ kind: "reconcile", owner_id: ownerB });
    expect(
      await workerConnections.completeSync({
        ownerId: ownerB,
        runId: reconcile!.id,
        connectionId: connection!.id,
        status: "succeeded",
        claimToken: reconcile!.claim_token
      })
    ).toBe(true);
    expect(await workerConnections.claimNextSync("worker-test", reconcileAt)).toBeNull();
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

  it("recovers abandoned jobs and terminally fences repeated worker crashes", async () => {
    const crashOwner = randomUUID();
    const crashVehicle = randomUUID();
    await administrative.db.insert(users).values({
      id: crashOwner,
      email: `worker-crash-${crashOwner}@example.invalid`,
      name: "Synthetic Crash Owner",
      emailVerified: true,
      applicationAccessEnabled: true
    });
    await administrative.db.insert(vehicles).values({
      id: crashVehicle,
      ownerId: crashOwner,
      model: "Synthetic Crash Vehicle"
    });
    const connection = await runtimeConnections.createMock(crashOwner, crashVehicle);
    await runtimeConnections.requestSync(crashOwner, connection!.id, crashVehicle);
    const start = new Date("2026-11-29T00:00:00Z");
    const first = await workerConnections.claimNextSync("crash-worker-1", start);
    const second = await workerConnections.claimNextSync(
      "crash-worker-2",
      new Date(start.getTime() + 5 * 60_000 + 1)
    );
    const third = await workerConnections.claimNextSync(
      "crash-worker-3",
      new Date(start.getTime() + 10 * 60_000 + 2)
    );
    expect([first?.id, second?.id, third?.id]).toEqual([first?.id, first?.id, first?.id]);
    expect(third?.attempt_count).toBe(3);
    const next = await workerConnections.claimNextSync(
      "crash-worker-4",
      new Date(start.getTime() + 15 * 60_000 + 3)
    );
    expect(next?.id).not.toBe(first?.id);
    const [abandoned] = await administrative.db
      .select({ status: syncRuns.status, errorCode: syncRuns.errorCode })
      .from(syncRuns)
      .where(eq(syncRuns.id, first!.id));
    expect(abandoned).toEqual({ status: "failed", errorCode: "worker_claim_expired" });
    if (next)
      await workerConnections.completeSync({
        ownerId: next.owner_id,
        runId: next.id,
        connectionId: next.connection_id,
        status: "cancelled",
        claimToken: next.claim_token
      });
    expect(await runtimeConnections.requestSync(crashOwner, connection!.id, crashVehicle)).toBe(
      true
    );
    const replacement = await workerConnections.claimNextSync(
      "replacement-worker",
      new Date(start.getTime() + 15 * 60_000 + 4)
    );
    expect(replacement?.id).not.toBe(first?.id);
  });
});
