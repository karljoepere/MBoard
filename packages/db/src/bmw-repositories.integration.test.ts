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
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Integration tests require DATABASE_WORKER_URL.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Integration tests require the dedicated test worker role and database.");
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
  measuredAt: string | null;
  dedupKey: string;
  availability?: "available" | "unavailable" | "quarantined";
}) {
  return {
    descriptor: input.descriptor,
    measuredAt: input.measuredAt ? new Date(input.measuredAt) : null,
    observedAt: input.measuredAt ? new Date(input.measuredAt) : new Date("2026-11-27T00:45:00Z"),
    providerEnvelopeAt: null,
    normalizedValue: input.value,
    normalizedStatusCode: null,
    structuredValue: null,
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
    const fenceBase = new Date();
    const at = (offsetMs: number) => new Date(fenceBase.getTime() + offsetMs);
    const connection = await runtimeConnections.createMock(ownerA, vehicleA);
    expect(connection?.providerMode).toBe("mock");
    await runtimeConnections.requestSync(ownerA, connection!.id, vehicleA);
    const claimed = await workerConnections.claimNextSync("worker-a", at(0));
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
        nextAttemptAt: at(2 * 60_000),
        claimToken: claimed!.claim_token
      })
    ).toBe(true);
    expect(await workerConnections.claimNextSync("worker-a", at(2 * 60_000 - 1))).toBeNull();
    const retried = await workerConnections.claimNextSync("worker-a", at(2 * 60_000));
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
      now: at(0),
      durationMs: 60_000
    });
    expect(first?.generation).toBeGreaterThan(0);
    expect(
      await workerConnections.acquireLease({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stream-session-a",
        now: at(1_000),
        durationMs: 60_000
      })
    ).toBeNull();
    expect(
      await workerConnections.renewLease({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stream-session-a",
        generation: first!.generation,
        now: at(30_000),
        durationMs: 60_000
      })
    ).toBe(true);
    expect(
      await workerConnections.renewLease({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        workerId: "stale-worker",
        generation: first!.generation,
        now: at(31_000),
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

    expect(await runtimeConnections.requestSync(ownerC, personalConnectionId, vehicleC)).toBe(true);
    const restRun = await workerConnections.claimNextSync("rest-session", at(40_000));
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
        now: at(45_000),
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
      now: at(106_000),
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
    ).rejects.toThrow(/stale|scope/i);
  });

  it("deduplicates, quarantines conflicts, preserves latest, and integrates BMW odometer", async () => {
    const [connection] = await runtimeConnections.listSafe(ownerA);
    await runtimeConnections.requestSync(ownerA, connection!.id, vehicleA);
    const sync = await workerConnections.claimNextSync("worker-telemetry");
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
          measuredAt: null,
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

  it("distinguishes known and uncertain container outcomes with safe reconciliation", async () => {
    const containerConnectionId = randomUUID();
    await administrative.db.insert(bmwConnections).values({
      id: containerConnectionId,
      ownerId: ownerB,
      providerMode: "personal",
      status: "mapping_required",
      liveEnabled: true,
      personalOwnerHash: "synthetic-container-owner"
    });
    const failure = (code: string) => Object.assign(new Error(code), { code });
    await expect(
      workerConnections.withContainerLock(
        ownerB,
        containerConnectionId,
        async ({ reconcileOnly }) => {
          expect(reconcileOnly).toBe(false);
          throw failure("container_required");
        }
      )
    ).rejects.toMatchObject({ code: "container_required" });
    await expect(
      workerConnections.getPrivateConnection(ownerB, containerConnectionId)
    ).resolves.toMatchObject({ lastErrorCode: null });

    await expect(
      workerConnections.withContainerLock(ownerB, containerConnectionId, async () => {
        throw failure("container_creation_uncertain");
      })
    ).rejects.toMatchObject({ code: "container_creation_uncertain" });
    await expect(
      workerConnections.getPrivateConnection(ownerB, containerConnectionId)
    ).resolves.toMatchObject({ lastErrorCode: "container_creation_uncertain" });

    await expect(
      workerConnections.withContainerLock(
        ownerB,
        containerConnectionId,
        async ({ reconcileOnly }) => {
          expect(reconcileOnly).toBe(true);
          throw failure("container_required");
        }
      )
    ).rejects.toMatchObject({ code: "container_required" });
    await expect(
      workerConnections.withContainerLock(
        ownerB,
        containerConnectionId,
        async ({ reconcileOnly }) => {
          expect(reconcileOnly).toBe(false);
          return "explicitly-approved-container";
        }
      )
    ).resolves.toBe("explicitly-approved-container");
  });

  it("rejects refresh persistence after its originating REST claim expires", async () => {
    expect(await runtimeConnections.requestSync(ownerC, personalConnectionId, vehicleC)).toBe(true);
    const expired = await workerConnections.claimNextSync(
      "expired-refresh",
      new Date(Date.now() - 10 * 60_000)
    );
    let providerCalled = false;
    await expect(
      workerConnections.withSerializedRefresh({
        ownerId: ownerC,
        connectionId: personalConnectionId,
        now: new Date(),
        syncFence: { runId: expired!.id, claimToken: expired!.claim_token },
        refresh: async () => {
          providerCalled = true;
          throw new Error("provider_must_not_run");
        }
      })
    ).rejects.toThrow("refresh_fence_lost");
    expect(providerCalled).toBe(false);
    const recovered = await workerConnections.claimNextSync("expired-refresh-cleanup");
    expect(recovered?.id).toBe(expired?.id);
    await workerConnections.completeSync({
      ownerId: ownerC,
      runId: recovered!.id,
      connectionId: personalConnectionId,
      status: "cancelled",
      claimToken: recovered!.claim_token
    });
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
    await expect(disconnect).resolves.toBe(true);
    releaseProvider();
    await expect(refresh).rejects.toThrow("refresh_fence_lost");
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
    const transitionAttemptId = randomUUID();
    await administrative.db
      .update(vehicles)
      .set({ vin: "WBAAAAAA000000003" })
      .where(eq(vehicles.id, vehicleA));
    const pending = await runtimeConnections.createPersonalConnection({
      connectionId: personalId,
      ownerId: ownerA,
      vehicleId: vehicleA,
      encryptedClientId: "synthetic-transition-client",
      encryptedStreamingUsername: "synthetic-transition-stream",
      personalOwnerHash: "synthetic-owner-a-gate"
    });
    await runtimeConnections.saveAuthorizationAttempt({
      id: transitionAttemptId,
      ownerId: ownerA,
      connectionId: personalId,
      vehicleId: vehicleA,
      encryptedDeviceCode: "synthetic-transition-device",
      encryptedCodeVerifier: "synthetic-transition-verifier",
      encryptedUserCode: "synthetic-transition-code",
      verificationUri: "https://customer.bmwgroup.com/device",
      pollIntervalSeconds: 5,
      expiresAt: new Date(Date.now() + 20 * 60_000),
      expectedStateVersion: pending!.stateVersion
    });
    const poll = await runtimeConnections.claimAuthorizationPoll(
      ownerA,
      transitionAttemptId,
      new Date()
    );
    if (poll.kind !== "claimed") throw new Error("Transition authorization was not claimed.");
    expect(
      await runtimeConnections.completeAuthorization({
        ownerId: ownerA,
        attemptId: transitionAttemptId,
        claimToken: poll.claimToken,
        connectionId: personalId,
        externalAccountHash: "synthetic-transition-account",
        encryptedAccessToken: "synthetic-transition-access",
        encryptedIdToken: "synthetic-transition-id",
        encryptedRefreshToken: "synthetic-transition-refresh",
        accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
        idTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
        refreshTokenExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60_000)
      })
    ).toBe(true);
    const linkClaim = await runtimeConnections.claimAuthorizationLink({
      ownerId: ownerA,
      attemptId: transitionAttemptId,
      vehicleId: vehicleA,
      externalVin: "WBAAAAAA000000003"
    });
    expect(linkClaim).not.toBeNull();
    expect(
      await runtimeConnections.linkVerifiedVehicle({
        ownerId: ownerA,
        attemptId: transitionAttemptId,
        claimToken: linkClaim!.claimToken,
        connectionId: personalId,
        vehicleId: vehicleA,
        externalVin: "WBAAAAAA000000009",
        containerId: "synthetic-wrong-container"
      })
    ).toBe(false);
    await expect(runtimeConnections.getLinkedConnection(ownerA, vehicleA)).resolves.toMatchObject({
      providerMode: "mock"
    });
    expect(
      await runtimeConnections.linkVerifiedVehicle({
        ownerId: ownerA,
        attemptId: transitionAttemptId,
        claimToken: linkClaim!.claimToken,
        connectionId: personalId,
        vehicleId: vehicleA,
        externalVin: "WBAAAAAA000000003",
        containerId: "synthetic-personal-container"
      })
    ).toBe(true);
    await expect(runtimeConnections.getLinkedConnection(ownerA, vehicleA)).resolves.toMatchObject({
      id: personalId,
      providerMode: "personal"
    });
    expect(await runtimeConnections.createMock(ownerA, vehicleA)).toBeNull();
    await runtimeOdometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicleA,
      km: 65_000,
      measuredAt: new Date("2026-11-27T00:30:00Z"),
      now: new Date("2026-11-27T02:00:00Z")
    });
    const run = await workerConnections.claimNextSync("personal-switch-worker");
    expect(run).toMatchObject({
      owner_id: ownerA,
      connection_id: personalId,
      vehicle_id: vehicleA,
      kind: "initial_snapshot"
    });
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
    const staleVinRun = await workerConnections.claimNextSync("stale-vin-worker");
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
    const linkInput = {
      ownerId: ownerD,
      attemptId: finalAttemptId,
      vehicleId: vehicleD,
      externalVin: "WBAAAAAA000000002"
    };
    const linkClaims = await Promise.all([
      runtimeConnections.claimAuthorizationLink(linkInput),
      runtimeConnections.claimAuthorizationLink(linkInput)
    ]);
    const finalLink = linkClaims.find(Boolean);
    expect(linkClaims.filter(Boolean)).toHaveLength(1);
    expect(
      await runtimeConnections.linkVerifiedVehicle({
        ownerId: ownerD,
        attemptId: finalAttemptId,
        claimToken: finalLink!.claimToken,
        connectionId: authorizationConnectionId,
        vehicleId: vehicleD,
        externalVin: "WBAAAAAA000000002",
        containerId: "synthetic-authorized-container"
      })
    ).toBe(true);
    expect(await runtimeConnections.claimAuthorizationLink(linkInput)).toBeNull();
    await expect(runtimeConnections.getLinkedConnection(ownerD, vehicleD)).resolves.toMatchObject({
      id: authorizationConnectionId,
      providerMode: "personal",
      status: "ready"
    });
    const initialSync = await workerConnections.claimNextSync("authorized-initial-sync");
    expect(initialSync).toMatchObject({
      owner_id: ownerD,
      connection_id: authorizationConnectionId,
      vehicle_id: vehicleD,
      kind: "initial_snapshot"
    });
    await workerConnections.completeSync({
      ownerId: ownerD,
      runId: initialSync!.id,
      connectionId: authorizationConnectionId,
      status: "cancelled",
      claimToken: initialSync!.claim_token
    });
  });

  it("fences final linking against concurrent disconnect and superseding authorization", async () => {
    async function preparedLink(suffix: string) {
      const ownerId = randomUUID();
      const vehicleId = randomUUID();
      const connectionId = randomUUID();
      const attemptId = randomUUID();
      const vin = `WBAAAAAA0000000${suffix}`;
      await administrative.db.insert(users).values({
        id: ownerId,
        email: `link-race-${suffix}@example.invalid`,
        name: `Synthetic Link Race ${suffix}`,
        emailVerified: true,
        applicationAccessEnabled: true
      });
      await administrative.db.insert(vehicles).values({
        id: vehicleId,
        ownerId,
        model: `Synthetic Link Race ${suffix}`,
        vin
      });
      const pending = await runtimeConnections.createPersonalConnection({
        connectionId,
        ownerId,
        vehicleId,
        encryptedClientId: `synthetic-client-${suffix}`,
        encryptedStreamingUsername: `synthetic-stream-${suffix}`,
        personalOwnerHash: `synthetic-owner-${suffix}`
      });
      await runtimeConnections.saveAuthorizationAttempt({
        id: attemptId,
        ownerId,
        connectionId,
        vehicleId,
        encryptedDeviceCode: `synthetic-device-${suffix}`,
        encryptedCodeVerifier: `synthetic-verifier-${suffix}`,
        encryptedUserCode: `synthetic-code-${suffix}`,
        verificationUri: "https://customer.bmwgroup.com/device",
        pollIntervalSeconds: 5,
        expiresAt: new Date(Date.now() + 20 * 60_000),
        expectedStateVersion: pending!.stateVersion
      });
      const poll = await runtimeConnections.claimAuthorizationPoll(ownerId, attemptId, new Date());
      if (poll.kind !== "claimed") throw new Error("Synthetic link-race poll was not claimed.");
      expect(
        await runtimeConnections.completeAuthorization({
          ownerId,
          attemptId,
          claimToken: poll.claimToken,
          connectionId,
          externalAccountHash: `synthetic-link-race-account-${suffix}`,
          encryptedAccessToken: `synthetic-access-${suffix}`,
          encryptedIdToken: `synthetic-id-${suffix}`,
          encryptedRefreshToken: `synthetic-refresh-${suffix}`,
          accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
          idTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
          refreshTokenExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60_000)
        })
      ).toBe(true);
      const claim = await runtimeConnections.claimAuthorizationLink({
        ownerId,
        attemptId,
        vehicleId,
        externalVin: vin
      });
      if (!claim) throw new Error("Synthetic link-race claim was not acquired.");
      return { ownerId, vehicleId, connectionId, attemptId, vin, claim };
    }

    const racing = await preparedLink("05");
    const [linked, disconnected] = await Promise.all([
      runtimeConnections.linkVerifiedVehicle({
        ownerId: racing.ownerId,
        attemptId: racing.attemptId,
        claimToken: racing.claim.claimToken,
        connectionId: racing.connectionId,
        vehicleId: racing.vehicleId,
        externalVin: racing.vin,
        containerId: "synthetic-race-container"
      }),
      runtimeConnections.disconnect(racing.ownerId, racing.connectionId)
    ]);
    expect(disconnected).toBe(true);
    expect(typeof linked).toBe("boolean");
    await expect(
      runtimeConnections.getPrivateConnection(racing.ownerId, racing.connectionId)
    ).resolves.toMatchObject({ status: "disconnected" });

    const superseded = await preparedLink("06");
    const newer = await runtimeConnections.createPersonalConnection({
      connectionId: superseded.connectionId,
      ownerId: superseded.ownerId,
      vehicleId: superseded.vehicleId,
      encryptedClientId: "synthetic-new-client",
      encryptedStreamingUsername: "synthetic-new-stream",
      personalOwnerHash: "synthetic-new-owner"
    });
    expect(newer!.stateVersion).toBeGreaterThan(
      superseded.claim.attempt.expectedConnectionStateVersion
    );
    expect(
      await runtimeConnections.linkVerifiedVehicle({
        ownerId: superseded.ownerId,
        attemptId: superseded.attemptId,
        claimToken: superseded.claim.claimToken,
        connectionId: superseded.connectionId,
        vehicleId: superseded.vehicleId,
        externalVin: superseded.vin,
        containerId: "synthetic-stale-container"
      })
    ).toBe(false);
    await expect(
      runtimeConnections.getPrivateConnection(superseded.ownerId, superseded.connectionId)
    ).resolves.toMatchObject({ status: "authorization_pending" });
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
    const sampleCount = await administrative.db
      .select({ id: telemetrySamples.id })
      .from(telemetrySamples)
      .where(eq(telemetrySamples.ownerId, ownerB));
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
        processId: "worker-test-dedup",
        ownerGateHash: null
      })
    ).toBe(true);
    const repeatedSampleCount = await administrative.db
      .select({ id: telemetrySamples.id })
      .from(telemetrySamples)
      .where(eq(telemetrySamples.ownerId, ownerB));
    expect(repeatedSampleCount).toHaveLength(sampleCount.length);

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
