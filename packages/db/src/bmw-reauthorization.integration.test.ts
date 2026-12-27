import { createHash, randomBytes, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  decryptCredential,
  encryptCredential,
  parseCredentialKeyring,
  type CredentialKeyring
} from "../../integrations/src/credential-crypto";

import { linkVehicle, signIn } from "../test/bmw-sign-in";

import { BmwConnectionRepository, TelemetryRepository } from "./bmw-repositories";
import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import {
  bmwAuthorizationAttempts,
  bmwConnections,
  bmwVehicleLinks,
  odometerReadings,
  telemetrySamples,
  users,
  vehicles
} from "./schema";

/*
 * Milestone 12a (ADR-026): the owner's development data moves to production, where the BMW
 * keyring and the configuration are new. The owner's disconnected personal link comes with the
 * data; this proves, with synthetic rows and no BMW request, that it can be authorized again under
 * a different keyring (same key version, different key bytes) and the same owner email, through
 * the same repository calls the authorize, poll and link routes make, without manual SQL, and that
 * the BMW history stays.
 */

const environment = readDatabaseEnvironment();
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (
  environment.APP_ENV !== "test" ||
  !migrationUrl ||
  new URL(migrationUrl).pathname !== "/mboard_test"
)
  throw new Error("The re-authorization test requires the guarded mboard_test database.");
const workerUrl = process.env.DATABASE_WORKER_URL;
if (!workerUrl || new URL(workerUrl).username !== "mboard_test_worker")
  throw new Error("The re-authorization test requires the dedicated test worker role.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl);
const connections = new BmwConnectionRepository(runtime.db);
const workerConnections = new BmwConnectionRepository(worker.db);
const workerTelemetry = new TelemetryRepository(worker.db);

const ownerId = randomUUID();
const vehicleId = randomUUID();
const email = `reauthorize-${ownerId}@example.invalid`;
const vin = "WBASYNTH0REAUTH12";
const keyring = (): CredentialKeyring =>
  parseCredentialKeyring(`1:${randomBytes(32).toString("base64")}`, 1);
const developmentKeyring = keyring();
const productionKeyring = keyring();
const ownerGateHash = (value: string) =>
  createHash("sha256").update(value.trim().toLowerCase()).digest("hex");

/** The authorize → poll → link sequence of the routes, with synthetic provider results. */
async function authorize(ring: CredentialKeyring, label: string): Promise<string> {
  const connectionId = (await connections.getPersonalConnectionId(ownerId)) ?? randomUUID();
  const attemptId = await signIn(connections, {
    ownerId,
    vehicleId,
    connectionId,
    personalOwnerHash: ownerGateHash(email),
    externalAccountHash: `synthetic-account-${ownerId}`,
    encrypt: (kind) => encryptCredential(`${kind}-${label}`, { ownerId, connectionId, kind }, ring)
  });
  expect(await linkVehicle(connections, { ownerId, vehicleId, connectionId, attemptId, vin })).toBe(
    true
  );
  return connectionId;
}

async function history() {
  const samples = await administrative.db
    .select({ id: telemetrySamples.id })
    .from(telemetrySamples)
    .where(eq(telemetrySamples.ownerId, ownerId));
  const odometer = await administrative.db
    .select({ km: odometerReadings.km, provenance: odometerReadings.provenance })
    .from(odometerReadings)
    .where(eq(odometerReadings.ownerId, ownerId));
  return { samples: samples.length, odometer };
}

beforeAll(async () => {
  await administrative.db.insert(users).values({
    id: ownerId,
    name: "Synthetic re-authorization owner",
    email,
    emailVerified: true,
    applicationAccessEnabled: true
  });
  await administrative.db
    .insert(vehicles)
    .values({ id: vehicleId, ownerId, model: "Synthetic re-authorization car", vin });
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("BMW re-authorization after the data move (M12a)", () => {
  it("authorizes a disconnected link again under a new keyring and keeps its history", async () => {
    // Development: authorized, linked, one REST snapshot ingested, then disconnected.
    const connectionId = await authorize(developmentKeyring, "development");
    // Other suites may leave requested runs behind; this one's snapshot goes first in the queue.
    await administrative.pool.query(
      "update sync_runs set requested_at = '2000-01-01T00:00:00Z' where owner_id = $1 and status = 'requested'",
      [ownerId]
    );
    const run = await workerConnections.claimNextSync("reauthorization-worker");
    expect(run).toMatchObject({ owner_id: ownerId, connection_id: connectionId });
    await workerTelemetry.ingest({
      ownerId,
      vehicleId,
      connectionId,
      source: "bmw_rest",
      receivedAt: new Date("2026-12-10T08:00:01Z"),
      syncRunId: run!.id,
      syncClaimToken: run!.claim_token,
      measurements: [
        {
          descriptor: "vehicle.vehicle.travelledDistance",
          measuredAt: new Date("2026-12-10T08:00:00Z"),
          observedAt: new Date("2026-12-10T08:00:00Z"),
          providerEnvelopeAt: null,
          normalizedValue: 91_234,
          normalizedStatusCode: null,
          structuredValue: null,
          canonicalUnit: "km",
          originalValue: "91234",
          originalUnit: "km",
          availability: "available",
          reason: null,
          dedupKey: "synthetic-reauthorization-odometer"
        }
      ]
    });
    await workerConnections.completeSync({
      ownerId,
      runId: run!.id,
      connectionId,
      status: "succeeded",
      claimToken: run!.claim_token
    });
    expect(await connections.disconnect(ownerId, connectionId)).toBe(true);
    const before = await history();
    expect(before.samples).toBe(1);
    expect(before.odometer).toEqual([{ km: 91_234, provenance: "bmw" }]);

    // The leftover development ciphertext cannot be read with the production keyring: the new
    // server must never need it.
    const [disconnected] = await administrative.db
      .select()
      .from(bmwConnections)
      .where(eq(bmwConnections.id, connectionId));
    expect(disconnected).toMatchObject({
      status: "disconnected",
      liveEnabled: false,
      encryptedAccessToken: null,
      encryptedIdToken: null,
      encryptedRefreshToken: null
    });
    expect(() =>
      decryptCredential(
        disconnected!.encryptedClientId!,
        { ownerId, connectionId, kind: "client_id" },
        productionKeyring
      )
    ).toThrow();

    // Production: the same calls with the new keyring and configuration, same owner email.
    expect(await authorize(productionKeyring, "production")).toBe(connectionId);
    const [ready] = await administrative.db
      .select()
      .from(bmwConnections)
      .where(eq(bmwConnections.id, connectionId));
    expect(ready).toMatchObject({ status: "ready", liveEnabled: true });
    const context = { ownerId, connectionId };
    for (const [column, kind, plaintext] of [
      [ready!.encryptedClientId, "client_id", "client_id-production"],
      [ready!.encryptedStreamingUsername, "streaming_username", "streaming_username-production"],
      [ready!.encryptedAccessToken, "access_token", "access_token-production"],
      [ready!.encryptedIdToken, "id_token", "id_token-production"],
      [ready!.encryptedRefreshToken, "refresh_token", "refresh_token-production"]
    ] as const)
      expect(decryptCredential(column!, { ...context, kind }, productionKeyring)).toBe(plaintext);
    // No attempt keeps development ciphertext that anything would try to read.
    const attempts = await administrative.db
      .select()
      .from(bmwAuthorizationAttempts)
      .where(eq(bmwAuthorizationAttempts.ownerId, ownerId));
    for (const attempt of attempts) {
      expect(attempt.encryptedDeviceCode).toBeNull();
      expect(attempt.encryptedCodeVerifier).toBeNull();
      expect(attempt.encryptedUserCode).toBeNull();
    }

    // The production worker, configured with the same owner email, finds the stream.
    expect(await workerConnections.listReadyPersonalStreams(ownerGateHash(email))).toContainEqual({
      ownerId,
      connectionId,
      vehicleId
    });
    const [link] = await administrative.db
      .select()
      .from(bmwVehicleLinks)
      .where(and(eq(bmwVehicleLinks.ownerId, ownerId), eq(bmwVehicleLinks.vehicleId, vehicleId)));
    expect(link).toMatchObject({ connectionId, enabled: true, externalVin: vin });
    // History is unchanged.
    expect(await history()).toEqual(before);
  });
});
