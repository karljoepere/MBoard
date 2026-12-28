import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import {
  BmwConnectionInUseError,
  type BmwConnectionRepositoryPort,
  type BmwSyncRequest,
  type LatestTelemetryRecord,
  type NormalizedTelemetryInput,
  type SafeBmwConnection
} from "@mboard/domain";

import type { MBoardDatabase, MBoardTransaction } from "./client";
import {
  bmwAuthorizationAttempts,
  bmwConnections,
  bmwRestBudgets,
  bmwVehicleLinks,
  odometerReadings,
  syncRuns,
  telemetryAvailability,
  telemetryLatest,
  telemetryRaw,
  telemetrySamples,
  vehicles
} from "./schema";
import { containerUncertaintyUpdate } from "./container-coordination";

const MOCK_EXTERNAL_VIN = "WBADUMMY000000001";
const RAW_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const SYNC_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;

/** BMW wants at least this long between two live-stream connections of one account. */
export const STREAM_RECONNECT_GAP_MS = 65_000;
/** BMW CarData allows 50 REST requests per account and UTC day. */
const REST_REQUESTS_PER_DAY = 50;
/** After an interrupted stream, syncs of one connection stay at least this far apart. */
const INTERRUPTED_SYNC_GAP_MS = 60 * 60_000;
const ROUTINE_SYNC_GAP_MS = 6 * 60 * 60_000;

function safeConnection(
  row: typeof bmwConnections.$inferSelect,
  details: Pick<SafeBmwConnection, "vehicle" | "openSignIn"> = { vehicle: null, openSignIn: null }
): SafeBmwConnection {
  return {
    id: row.id,
    providerMode: row.providerMode,
    status: row.status,
    streamStatus: row.streamStatus,
    lastSuccessfulSyncAt: row.lastSuccessfulSyncAt,
    lastMeasurementAt: row.lastMeasurementAt,
    lastErrorCode: row.lastErrorCode,
    ...details
  };
}

/** BMW counts the daily limit from midnight UTC. */
function restBudgetWindow(now: Date): { windowStartedAt: Date; resetAt: Date } {
  const windowStartedAt = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  return { windowStartedAt, resetAt: new Date(windowStartedAt.getTime() + 24 * 60 * 60_000) };
}

/** Everything an ended authorization attempt must not keep. */
const CLEARED_ATTEMPT = {
  encryptedDeviceCode: null,
  encryptedCodeVerifier: null,
  encryptedUserCode: null,
  pollClaimToken: null,
  pollClaimExpiresAt: null,
  linkClaimToken: null,
  linkClaimExpiresAt: null,
  linkClaimVin: null
} as const;

/** `container_creation_uncertain` protects against a second container, so it outlives a sign-in. */
const keepContainerMarker = sql`case when ${bmwConnections.lastErrorCode} = 'container_creation_uncertain' then ${bmwConnections.lastErrorCode} end`;

/** Serialises everything that changes which BMW account an owner has connected. */
export async function lockBmwConnections(tx: MBoardTransaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 17))`);
}

/**
 * Signs one connection out: links off, open sign-ins and syncs cancelled, tokens and lease gone,
 * which ends its live stream at the worker's next lease renewal. The connection's row and all its
 * data stay. Inside the caller's transaction, with the owner context set and the lock above held.
 */
export async function disconnectBmwConnection(
  tx: MBoardTransaction,
  ownerId: string,
  connectionId: string
): Promise<boolean> {
  const [connection] = await tx
    .select({ id: bmwConnections.id })
    .from(bmwConnections)
    .where(and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.id, connectionId)))
    .limit(1)
    .for("update");
  if (!connection) return false;
  await tx
    .update(bmwVehicleLinks)
    .set({ enabled: false, updatedAt: new Date() })
    .where(
      and(eq(bmwVehicleLinks.ownerId, ownerId), eq(bmwVehicleLinks.connectionId, connectionId))
    );
  await tx
    .update(bmwAuthorizationAttempts)
    .set({
      status: "cancelled",
      ...CLEARED_ATTEMPT,
      updatedAt: new Date()
    })
    .where(
      and(
        eq(bmwAuthorizationAttempts.ownerId, ownerId),
        eq(bmwAuthorizationAttempts.connectionId, connectionId),
        or(
          eq(bmwAuthorizationAttempts.status, "pending"),
          eq(bmwAuthorizationAttempts.status, "authorized"),
          eq(bmwAuthorizationAttempts.status, "linking")
        )
      )
    );
  await tx
    .update(syncRuns)
    .set({
      status: "cancelled",
      completedAt: new Date(),
      claimOwner: null,
      claimToken: null,
      claimExpiresAt: null,
      errorCode: "connection_disconnected"
    })
    .where(
      and(
        eq(syncRuns.ownerId, ownerId),
        eq(syncRuns.connectionId, connectionId),
        or(eq(syncRuns.status, "requested"), eq(syncRuns.status, "running"))
      )
    );
  const [row] = await tx
    .update(bmwConnections)
    .set({
      status: "disconnected",
      liveEnabled: false,
      streamStatus: "stopped",
      encryptedAccessToken: null,
      encryptedIdToken: null,
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      idTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      stateVersion: sql`${bmwConnections.stateVersion} + 1`,
      lastErrorCode: keepContainerMarker,
      tokenRefreshFailingSince: null,
      disconnectedAt: new Date(),
      statusChangedAt: new Date(),
      updatedAt: new Date()
    })
    .where(and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.id, connectionId)))
    .returning({ id: bmwConnections.id });
  return Boolean(row);
}

/** One linked car per BMW connection (ADR-030): throws when another active car holds the link. */
async function refuseSecondVehicle(
  tx: MBoardTransaction,
  ownerId: string,
  connectionId: string,
  vehicleId: string
): Promise<void> {
  const [other] = await tx
    .select({ model: vehicles.model })
    .from(bmwVehicleLinks)
    .innerJoin(
      vehicles,
      and(eq(vehicles.ownerId, bmwVehicleLinks.ownerId), eq(vehicles.id, bmwVehicleLinks.vehicleId))
    )
    .where(
      and(
        eq(bmwVehicleLinks.ownerId, ownerId),
        eq(bmwVehicleLinks.connectionId, connectionId),
        eq(bmwVehicleLinks.enabled, true),
        ne(bmwVehicleLinks.vehicleId, vehicleId),
        isNull(vehicles.archivedAt)
      )
    )
    .orderBy(asc(bmwVehicleLinks.createdAt), asc(bmwVehicleLinks.id))
    .limit(1);
  if (other) throw new BmwConnectionInUseError(other.model);
}

export class BmwConnectionRepository implements BmwConnectionRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  async listSafe(ownerId: string): Promise<SafeBmwConnection[]> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      const rows = await tx
        .select()
        .from(bmwConnections)
        .where(eq(bmwConnections.ownerId, ownerId))
        .orderBy(asc(bmwConnections.createdAt));
      const links = await tx
        .select({
          connectionId: bmwVehicleLinks.connectionId,
          id: vehicles.id,
          model: vehicles.model,
          linked: bmwVehicleLinks.enabled
        })
        .from(bmwVehicleLinks)
        .innerJoin(
          vehicles,
          and(
            eq(vehicles.ownerId, bmwVehicleLinks.ownerId),
            eq(vehicles.id, bmwVehicleLinks.vehicleId)
          )
        )
        .where(eq(bmwVehicleLinks.ownerId, ownerId))
        // The car in use first; after a disconnect, the one it was used with last.
        .orderBy(
          desc(bmwVehicleLinks.enabled),
          sql`case when ${bmwVehicleLinks.enabled} then ${bmwVehicleLinks.createdAt} end`,
          desc(bmwVehicleLinks.updatedAt),
          asc(bmwVehicleLinks.id)
        );
      const signIns = await tx
        .select({
          connectionId: bmwAuthorizationAttempts.connectionId,
          attemptId: bmwAuthorizationAttempts.id,
          vehicleId: bmwAuthorizationAttempts.intendedVehicleId,
          stateVersion: bmwAuthorizationAttempts.expectedConnectionStateVersion
        })
        .from(bmwAuthorizationAttempts)
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, ownerId),
            or(
              eq(bmwAuthorizationAttempts.status, "authorized"),
              eq(bmwAuthorizationAttempts.status, "linking")
            )
          )
        )
        .orderBy(desc(bmwAuthorizationAttempts.createdAt));
      return rows.map((row) => {
        const link = links.find(({ connectionId }) => connectionId === row.id);
        const signIn =
          row.status === "mapping_required"
            ? signIns.find(
                (attempt) =>
                  attempt.connectionId === row.id && attempt.stateVersion === row.stateVersion
              )
            : undefined;
        return safeConnection(row, {
          vehicle: link ? { id: link.id, model: link.model, linked: link.linked } : null,
          openSignIn: signIn ? { attemptId: signIn.attemptId, vehicleId: signIn.vehicleId } : null
        });
      });
    });
  }

  async getLinkedConnection(ownerId: string, vehicleId: string): Promise<SafeBmwConnection | null> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select({ connection: bmwConnections })
        .from(bmwVehicleLinks)
        .innerJoin(
          bmwConnections,
          and(
            eq(bmwConnections.ownerId, bmwVehicleLinks.ownerId),
            eq(bmwConnections.id, bmwVehicleLinks.connectionId),
            eq(bmwConnections.providerMode, bmwVehicleLinks.providerMode)
          )
        )
        .where(
          and(
            eq(bmwVehicleLinks.ownerId, ownerId),
            eq(bmwVehicleLinks.vehicleId, vehicleId),
            eq(bmwVehicleLinks.enabled, true)
          )
        )
        .limit(1);
    });
    return row ? safeConnection(row.connection) : null;
  }

  async createMock(ownerId: string, vehicleId: string): Promise<SafeBmwConnection | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 17))`);
      const [vehicle] = await tx
        .select({ id: vehicles.id, model: vehicles.model })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .limit(1);
      if (!vehicle) return null;
      const [existingLink] = await tx
        .select({ providerMode: bmwVehicleLinks.providerMode })
        .from(bmwVehicleLinks)
        .where(and(eq(bmwVehicleLinks.ownerId, ownerId), eq(bmwVehicleLinks.vehicleId, vehicleId)))
        .limit(1);
      if (existingLink?.providerMode === "personal") return null;
      const [connection] = await tx
        .insert(bmwConnections)
        .values({ ownerId, providerMode: "mock", status: "ready", liveEnabled: false })
        .onConflictDoUpdate({
          target: [bmwConnections.ownerId, bmwConnections.providerMode],
          set: {
            status: "ready",
            streamStatus: "stopped",
            disconnectedAt: null,
            updatedAt: new Date()
          }
        })
        .returning();
      if (!connection) throw new Error("Mock BMW connection insert did not return a row.");
      await refuseSecondVehicle(tx, ownerId, connection.id, vehicleId);
      await tx
        .insert(bmwVehicleLinks)
        .values({
          ownerId,
          vehicleId,
          providerMode: "mock",
          connectionId: connection.id,
          externalVin: MOCK_EXTERNAL_VIN,
          containerId: "mock-container-v1",
          enabled: true,
          verifiedAt: new Date()
        })
        .onConflictDoUpdate({
          target: [bmwVehicleLinks.ownerId, bmwVehicleLinks.vehicleId],
          set: {
            providerMode: "mock",
            connectionId: connection.id,
            externalVin: MOCK_EXTERNAL_VIN,
            containerId: "mock-container-v1",
            enabled: true,
            verifiedAt: new Date(),
            updatedAt: new Date()
          }
        });
      return safeConnection(connection, {
        vehicle: { id: vehicle.id, model: vehicle.model, linked: true },
        openSignIn: null
      });
    });
  }

  async disconnect(ownerId: string, connectionId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await lockBmwConnections(tx, ownerId);
      return disconnectBmwConnection(tx, ownerId, connectionId);
    });
  }

  /**
   * "Sync now". `null`: the connection isn't linked to this car. With today's request limit used
   * up the worker can only run it after the next UTC midnight, which `delayedUntil` says.
   */
  async requestSync(
    ownerId: string,
    connectionId: string,
    vehicleId: string,
    now = new Date()
  ): Promise<BmwSyncRequest | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}:${connectionId}:sync`}, 0))`
      );
      const [link] = await tx
        .select({ id: bmwVehicleLinks.id })
        .from(bmwVehicleLinks)
        .where(
          and(
            eq(bmwVehicleLinks.ownerId, ownerId),
            eq(bmwVehicleLinks.connectionId, connectionId),
            eq(bmwVehicleLinks.vehicleId, vehicleId),
            eq(bmwVehicleLinks.enabled, true)
          )
        )
        .limit(1);
      if (!link) return null;
      const { windowStartedAt, resetAt } = restBudgetWindow(now);
      const [budget] = await tx
        .select({ used: bmwRestBudgets.used })
        .from(bmwRestBudgets)
        .where(
          and(
            eq(bmwRestBudgets.ownerId, ownerId),
            eq(bmwRestBudgets.connectionId, connectionId),
            eq(bmwRestBudgets.windowStartedAt, windowStartedAt)
          )
        )
        .limit(1);
      const request: BmwSyncRequest = {
        delayedUntil: (budget?.used ?? 0) >= REST_REQUESTS_PER_DAY ? resetAt : null
      };
      const [pending] = await tx
        .select({ id: syncRuns.id })
        .from(syncRuns)
        .where(
          and(
            eq(syncRuns.ownerId, ownerId),
            eq(syncRuns.connectionId, connectionId),
            eq(syncRuns.vehicleId, vehicleId),
            eq(syncRuns.kind, "manual_snapshot"),
            or(eq(syncRuns.status, "requested"), eq(syncRuns.status, "running"))
          )
        )
        .limit(1);
      if (pending) return request;
      await tx.insert(syncRuns).values({
        ownerId,
        connectionId,
        vehicleId,
        kind: "manual_snapshot",
        status: "requested"
      });
      return request;
    });
  }

  /**
   * Asks for a snapshot that fills what the stream may have missed. Routinely (every few minutes)
   * it does nothing when any sync was requested in the last six hours. After an interruption the
   * data of the gap would be missing until then, so `interrupted` only waits for a sync that hasn't
   * started yet and otherwise keeps an hour between two: at most 24 a day, inside BMW's 50.
   */
  async requestReconcile(
    ownerId: string,
    connectionId: string,
    vehicleId: string,
    now = new Date(),
    options: { interrupted?: boolean } = {}
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}:${connectionId}:reconcile`}, 0))`
      );
      const [link] = await tx
        .select({ id: bmwVehicleLinks.id })
        .from(bmwVehicleLinks)
        .where(
          and(
            eq(bmwVehicleLinks.ownerId, ownerId),
            eq(bmwVehicleLinks.connectionId, connectionId),
            eq(bmwVehicleLinks.vehicleId, vehicleId),
            eq(bmwVehicleLinks.enabled, true)
          )
        )
        .limit(1);
      if (!link) return false;
      const [recent] = await tx
        .select({
          status: syncRuns.status,
          requestedAt: syncRuns.requestedAt,
          startedAt: syncRuns.startedAt
        })
        .from(syncRuns)
        .where(
          and(
            eq(syncRuns.ownerId, ownerId),
            eq(syncRuns.connectionId, connectionId),
            eq(syncRuns.vehicleId, vehicleId),
            options.interrupted
              ? or(
                  eq(syncRuns.status, "requested"),
                  sql`greatest(${syncRuns.requestedAt}, ${syncRuns.startedAt}) >= ${new Date(now.getTime() - INTERRUPTED_SYNC_GAP_MS)}`
                )
              : gte(syncRuns.requestedAt, new Date(now.getTime() - ROUTINE_SYNC_GAP_MS))
          )
        )
        .orderBy(
          desc(sql`${syncRuns.status} = 'requested'`),
          desc(sql`greatest(${syncRuns.requestedAt}, ${syncRuns.startedAt})`)
        )
        .limit(1);
      if (recent && (!options.interrupted || recent.status === "requested")) return true;
      const lastRunAt = recent
        ? Math.max(recent.requestedAt.getTime(), recent.startedAt?.getTime() ?? 0)
        : null;
      await tx.insert(syncRuns).values({
        ownerId,
        connectionId,
        vehicleId,
        kind: "reconcile",
        status: "requested",
        requestedAt: now,
        ...(lastRunAt === null
          ? {}
          : { nextAttemptAt: new Date(lastRunAt + INTERRUPTED_SYNC_GAP_MS) })
      });
      return true;
    });
  }

  async getPersonalConnectionId(ownerId: string): Promise<string | null> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.providerMode, "personal"))
        )
        .limit(1);
    });
    return row?.id ?? null;
  }

  /**
   * Whether a BMW sign-in may start for this car: checked before BMW is contacted. Throws
   * `BmwConnectionInUseError` when the owner's BMW connection already belongs to another car.
   */
  async canStartAuthorization(ownerId: string, vehicleId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      const [vehicle] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .limit(1);
      if (!vehicle) return false;
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.providerMode, "personal"))
        )
        .limit(1);
      if (connection) await refuseSecondVehicle(tx, ownerId, connection.id, vehicleId);
      return true;
    });
  }

  /**
   * Saves a started sign-in, after BMW answered the device-code request. An existing connection
   * keeps its state and tokens until `completeAuthorization` stores the new ones (M12f); only the
   * very first sign-in creates one, as `authorization_pending`. `null`: the car is gone, or another
   * first sign-in created the connection meanwhile.
   */
  async saveAuthorizationAttempt(input: {
    id: string;
    ownerId: string;
    connectionId: string;
    vehicleId: string;
    encryptedDeviceCode: string;
    encryptedCodeVerifier: string;
    encryptedUserCode: string;
    verificationUri: string;
    pollIntervalSeconds: number;
    expiresAt: Date;
  }) {
    const now = new Date();
    const [attempt] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.ownerId}, 17))`);
      const [vehicle] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, input.ownerId),
            eq(vehicles.id, input.vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .limit(1);
      if (!vehicle) return [];
      await tx
        .insert(bmwConnections)
        .values({
          id: input.connectionId,
          ownerId: input.ownerId,
          providerMode: "personal",
          status: "authorization_pending",
          statusChangedAt: now
        })
        .onConflictDoNothing({ target: [bmwConnections.ownerId, bmwConnections.providerMode] });
      const [connection] = await tx
        .select({ id: bmwConnections.id, stateVersion: bmwConnections.stateVersion })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.providerMode, "personal")
          )
        )
        .for("update")
        .limit(1);
      if (!connection) return [];
      await refuseSecondVehicle(tx, input.ownerId, connection.id, input.vehicleId);
      await tx
        .update(bmwAuthorizationAttempts)
        .set({ status: "cancelled", ...CLEARED_ATTEMPT, updatedAt: now })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.connectionId, input.connectionId),
            eq(bmwAuthorizationAttempts.status, "pending")
          )
        );
      return tx
        .insert(bmwAuthorizationAttempts)
        .values({
          id: input.id,
          ownerId: input.ownerId,
          connectionId: input.connectionId,
          intendedVehicleId: input.vehicleId,
          encryptedDeviceCode: input.encryptedDeviceCode,
          encryptedCodeVerifier: input.encryptedCodeVerifier,
          encryptedUserCode: input.encryptedUserCode,
          verificationUri: input.verificationUri,
          pollIntervalSeconds: input.pollIntervalSeconds,
          expiresAt: input.expiresAt,
          nextPollAt: now,
          expectedConnectionStateVersion: connection.stateVersion
        })
        .returning();
    });
    return attempt ?? null;
  }

  async getAuthorizationAttempt(ownerId: string, attemptId: string) {
    const [attempt] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select()
        .from(bmwAuthorizationAttempts)
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, ownerId),
            eq(bmwAuthorizationAttempts.id, attemptId)
          )
        )
        .limit(1);
    });
    return attempt ?? null;
  }

  async claimAuthorizationPoll(ownerId: string, attemptId: string, now = new Date()) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      const [attempt] = await tx
        .select()
        .from(bmwAuthorizationAttempts)
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, ownerId),
            eq(bmwAuthorizationAttempts.id, attemptId)
          )
        )
        .for("update")
        .limit(1);
      if (!attempt) return { kind: "missing" as const };
      // First: an approved sign-in must not turn "expired" because its page asks once more.
      if (attempt.status !== "pending") return { kind: "not_pending" as const };
      if (attempt.expiresAt <= now) {
        await tx
          .update(bmwAuthorizationAttempts)
          .set({
            status: "expired",
            encryptedDeviceCode: null,
            encryptedCodeVerifier: null,
            encryptedUserCode: null,
            pollClaimToken: null,
            pollClaimExpiresAt: null,
            updatedAt: now
          })
          .where(eq(bmwAuthorizationAttempts.id, attemptId));
        return { kind: "expired" as const };
      }
      if (
        attempt.nextPollAt > now ||
        (attempt.pollClaimExpiresAt && attempt.pollClaimExpiresAt > now)
      )
        return { kind: "too_soon" as const, retryAt: attempt.nextPollAt };
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, ownerId),
            eq(bmwConnections.id, attempt.connectionId),
            eq(bmwConnections.providerMode, "personal"),
            eq(bmwConnections.stateVersion, attempt.expectedConnectionStateVersion)
          )
        )
        .limit(1);
      if (!connection) return { kind: "not_pending" as const };
      const claimToken = randomUUID();
      const [claimed] = await tx
        .update(bmwAuthorizationAttempts)
        .set({
          pollClaimToken: claimToken,
          pollClaimExpiresAt: new Date(now.getTime() + 30_000),
          lastPolledAt: now,
          nextPollAt: new Date(now.getTime() + attempt.pollIntervalSeconds * 1_000),
          updatedAt: now
        })
        .where(eq(bmwAuthorizationAttempts.id, attemptId))
        .returning();
      return { kind: "claimed" as const, attempt: claimed!, claimToken };
    });
  }

  async finishAuthorizationPending(input: {
    ownerId: string;
    attemptId: string;
    claimToken: string;
    slowDownSeconds: number;
    now?: Date;
  }): Promise<boolean> {
    const now = input.now ?? new Date();
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwAuthorizationAttempts)
        .set({
          pollIntervalSeconds: sql`${bmwAuthorizationAttempts.pollIntervalSeconds} + ${input.slowDownSeconds}`,
          nextPollAt: sql`${now}::timestamptz + (${bmwAuthorizationAttempts.pollIntervalSeconds} + ${input.slowDownSeconds}) * interval '1 second'`,
          pollClaimToken: null,
          pollClaimExpiresAt: null,
          updatedAt: now
        })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.status, "pending"),
            eq(bmwAuthorizationAttempts.pollClaimToken, input.claimToken),
            sql`${bmwAuthorizationAttempts.pollClaimExpiresAt} > clock_timestamp()`
          )
        )
        .returning({ id: bmwAuthorizationAttempts.id });
    });
    return Boolean(row);
  }

  /**
   * The owner approved: replaces the connection's credentials in one step, whatever state it was
   * in, and leaves it at `mapping_required` until a car is chosen. Only here does a connection that
   * was working stop using its old tokens.
   */
  async completeAuthorization(input: {
    ownerId: string;
    attemptId: string;
    claimToken: string;
    connectionId: string;
    encryptedClientId: string;
    encryptedStreamingUsername: string;
    personalOwnerHash: string;
    externalAccountHash: string;
    encryptedAccessToken: string;
    encryptedIdToken: string;
    encryptedRefreshToken: string;
    accessTokenExpiresAt: Date;
    idTokenExpiresAt: Date;
    refreshTokenExpiresAt: Date;
    now?: Date;
  }): Promise<boolean> {
    const now = input.now ?? new Date();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.ownerId}, 17))`);
      const [attempt] = await tx
        .update(bmwAuthorizationAttempts)
        .set({
          status: "authorized",
          encryptedDeviceCode: null,
          encryptedCodeVerifier: null,
          encryptedUserCode: null,
          pollClaimToken: null,
          pollClaimExpiresAt: null,
          updatedAt: now
        })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.connectionId, input.connectionId),
            eq(bmwAuthorizationAttempts.status, "pending"),
            eq(bmwAuthorizationAttempts.pollClaimToken, input.claimToken),
            sql`${bmwAuthorizationAttempts.pollClaimExpiresAt} > clock_timestamp()`
          )
        )
        .returning({
          id: bmwAuthorizationAttempts.id,
          expectedConnectionStateVersion: bmwAuthorizationAttempts.expectedConnectionStateVersion
        });
      if (!attempt) return false;
      const [connection] = await tx
        .update(bmwConnections)
        .set({
          status: "mapping_required",
          statusChangedAt: now,
          stateVersion: sql`${bmwConnections.stateVersion} + 1`,
          liveEnabled: true,
          encryptedClientId: input.encryptedClientId,
          encryptedStreamingUsername: input.encryptedStreamingUsername,
          personalOwnerHash: input.personalOwnerHash,
          streamStatus: "stopped",
          leaseOwner: null,
          leaseExpiresAt: null,
          refreshClaimToken: null,
          refreshClaimExpiresAt: null,
          tokenRefreshFailingSince: null,
          lastErrorCode: keepContainerMarker,
          disconnectedAt: null,
          externalAccountHash: input.externalAccountHash,
          encryptedAccessToken: input.encryptedAccessToken,
          encryptedIdToken: input.encryptedIdToken,
          encryptedRefreshToken: input.encryptedRefreshToken,
          accessTokenExpiresAt: input.accessTokenExpiresAt,
          idTokenExpiresAt: input.idTokenExpiresAt,
          refreshTokenExpiresAt: input.refreshTokenExpiresAt,
          tokenVersion: sql`${bmwConnections.tokenVersion} + 1`,
          consentedAt: now,
          updatedAt: now
        })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.stateVersion, attempt.expectedConnectionStateVersion)
          )
        )
        .returning({ stateVersion: bmwConnections.stateVersion });
      if (!connection) throw new Error("authorization_state_changed");
      await tx
        .update(bmwAuthorizationAttempts)
        .set({ expectedConnectionStateVersion: connection.stateVersion })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, attempt.id)
          )
        );
      await tx
        .update(bmwAuthorizationAttempts)
        .set({ status: "cancelled", ...CLEARED_ATTEMPT, updatedAt: now })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.connectionId, input.connectionId),
            ne(bmwAuthorizationAttempts.id, attempt.id),
            inArray(bmwAuthorizationAttempts.status, ["pending", "authorized", "linking"])
          )
        );
      await tx
        .update(syncRuns)
        .set({
          status: "cancelled",
          completedAt: now,
          claimOwner: null,
          claimToken: null,
          claimExpiresAt: null,
          errorCode: "authorization_replaced"
        })
        .where(
          and(
            eq(syncRuns.ownerId, input.ownerId),
            eq(syncRuns.connectionId, input.connectionId),
            inArray(syncRuns.status, ["requested", "running"])
          )
        );
      return true;
    });
  }

  async claimAuthorizationLink(input: {
    ownerId: string;
    attemptId: string;
    vehicleId: string;
    externalVin: string;
    now?: Date;
  }) {
    const now = input.now ?? new Date();
    const normalizedVin = input.externalVin.toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(normalizedVin)) return null;
    const claimToken = randomUUID();
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.ownerId}, 17))`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${input.ownerId}:${input.vehicleId}:identity`}, 0))`
      );
      await tx
        .update(bmwAuthorizationAttempts)
        .set({
          status: "authorized",
          linkClaimToken: null,
          linkClaimExpiresAt: null,
          linkClaimVin: null,
          updatedAt: now
        })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.status, "linking"),
            sql`${bmwAuthorizationAttempts.linkClaimExpiresAt} <= clock_timestamp()`
          )
        );
      const [attempt] = await tx
        .select()
        .from(bmwAuthorizationAttempts)
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.intendedVehicleId, input.vehicleId),
            eq(bmwAuthorizationAttempts.status, "authorized")
          )
        )
        .for("update")
        .limit(1);
      if (!attempt) return [];
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, attempt.connectionId),
            eq(bmwConnections.providerMode, "personal"),
            eq(bmwConnections.status, "mapping_required"),
            eq(bmwConnections.stateVersion, attempt.expectedConnectionStateVersion)
          )
        )
        .for("update")
        .limit(1);
      if (!connection) return [];
      const [vehicle] = await tx
        .select({ vin: vehicles.vin })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, input.ownerId),
            eq(vehicles.id, input.vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .limit(1);
      if (!vehicle?.vin || vehicle.vin.toUpperCase() !== normalizedVin) return [];
      await refuseSecondVehicle(tx, input.ownerId, attempt.connectionId, input.vehicleId);
      return tx
        .update(bmwAuthorizationAttempts)
        .set({
          status: "linking",
          linkClaimToken: claimToken,
          linkClaimExpiresAt: new Date(now.getTime() + 2 * 60_000),
          linkClaimVin: normalizedVin,
          updatedAt: now
        })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.status, "authorized")
          )
        )
        .returning();
    });
    return row ? { attempt: row, claimToken } : null;
  }

  async releaseAuthorizationLinkClaim(input: {
    ownerId: string;
    attemptId: string;
    claimToken: string;
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwAuthorizationAttempts)
        .set({
          status: "authorized",
          linkClaimToken: null,
          linkClaimExpiresAt: null,
          linkClaimVin: null,
          updatedAt: new Date()
        })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.status, "linking"),
            eq(bmwAuthorizationAttempts.linkClaimToken, input.claimToken)
          )
        )
        .returning({ id: bmwAuthorizationAttempts.id });
    });
    return Boolean(row);
  }

  async markAuthorizationAttempt(
    ownerId: string,
    attemptId: string,
    status: "authorized" | "denied" | "expired" | "cancelled" | "failed",
    lastPolledAt = new Date()
  ) {
    const [attempt] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .update(bmwAuthorizationAttempts)
        .set({
          status,
          lastPolledAt,
          ...(status === "authorized"
            ? {}
            : {
                encryptedDeviceCode: null,
                encryptedCodeVerifier: null,
                encryptedUserCode: null,
                pollClaimToken: null,
                pollClaimExpiresAt: null,
                linkClaimToken: null,
                linkClaimExpiresAt: null,
                linkClaimVin: null
              }),
          updatedAt: lastPolledAt
        })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, ownerId),
            eq(bmwAuthorizationAttempts.id, attemptId),
            eq(bmwAuthorizationAttempts.status, "pending")
          )
        )
        .returning();
    });
    return attempt ?? null;
  }

  async getPrivateConnection(ownerId: string, connectionId: string) {
    const [connection] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select()
        .from(bmwConnections)
        .where(and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.id, connectionId)))
        .limit(1);
    });
    return connection ?? null;
  }

  async linkVerifiedVehicle(input: {
    ownerId: string;
    attemptId: string;
    claimToken: string;
    connectionId: string;
    vehicleId: string;
    externalVin: string;
    containerId: string;
  }): Promise<boolean> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.ownerId}, 17))`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${input.ownerId}:${input.vehicleId}:identity`}, 0))`
      );
      const [attempt] = await tx
        .select()
        .from(bmwAuthorizationAttempts)
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.connectionId, input.connectionId),
            eq(bmwAuthorizationAttempts.intendedVehicleId, input.vehicleId),
            eq(bmwAuthorizationAttempts.status, "linking"),
            eq(bmwAuthorizationAttempts.linkClaimToken, input.claimToken),
            eq(bmwAuthorizationAttempts.linkClaimVin, input.externalVin.toUpperCase()),
            sql`${bmwAuthorizationAttempts.linkClaimExpiresAt} > clock_timestamp()`
          )
        )
        .for("update")
        .limit(1);
      if (!attempt) return false;
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.providerMode, "personal"),
            eq(bmwConnections.status, "mapping_required"),
            eq(bmwConnections.stateVersion, attempt.expectedConnectionStateVersion)
          )
        )
        .for("update")
        .limit(1);
      if (!connection) return false;
      const [vehicle] = await tx
        .select({ vin: vehicles.vin })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, input.ownerId),
            eq(vehicles.id, input.vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .for("update")
        .limit(1);
      const normalizedVin = input.externalVin.toUpperCase();
      if (!vehicle?.vin || vehicle.vin.toUpperCase() !== normalizedVin) return false;
      const [existingLink] = await tx
        .select({
          connectionId: bmwVehicleLinks.connectionId,
          providerMode: bmwVehicleLinks.providerMode
        })
        .from(bmwVehicleLinks)
        .where(
          and(
            eq(bmwVehicleLinks.ownerId, input.ownerId),
            eq(bmwVehicleLinks.vehicleId, input.vehicleId)
          )
        )
        .for("update")
        .limit(1);
      if (
        existingLink?.providerMode === "personal" &&
        existingLink.connectionId !== input.connectionId
      )
        return false;
      await refuseSecondVehicle(tx, input.ownerId, input.connectionId, input.vehicleId);
      await tx
        .insert(bmwVehicleLinks)
        .values({
          ownerId: input.ownerId,
          vehicleId: input.vehicleId,
          providerMode: "personal",
          connectionId: input.connectionId,
          externalVin: normalizedVin,
          containerId: input.containerId,
          enabled: true,
          verifiedAt: new Date()
        })
        .onConflictDoUpdate({
          target: [bmwVehicleLinks.ownerId, bmwVehicleLinks.vehicleId],
          set: {
            providerMode: "personal",
            connectionId: input.connectionId,
            externalVin: normalizedVin,
            containerId: input.containerId,
            enabled: true,
            verifiedAt: now,
            updatedAt: now
          }
        });
      const [ready] = await tx
        .update(bmwConnections)
        .set({
          status: "ready",
          statusChangedAt: now,
          stateVersion: sql`${bmwConnections.stateVersion} + 1`,
          lastErrorCode: null,
          updatedAt: now
        })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.status, "mapping_required"),
            eq(bmwConnections.stateVersion, attempt.expectedConnectionStateVersion)
          )
        )
        .returning({ id: bmwConnections.id });
      if (!ready) throw new Error("authorization_state_changed");
      const [finalized] = await tx
        .update(bmwAuthorizationAttempts)
        .set({
          status: "linked",
          linkClaimToken: null,
          linkClaimExpiresAt: null,
          linkClaimVin: null,
          updatedAt: now
        })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, input.ownerId),
            eq(bmwAuthorizationAttempts.id, input.attemptId),
            eq(bmwAuthorizationAttempts.status, "linking"),
            eq(bmwAuthorizationAttempts.linkClaimToken, input.claimToken)
          )
        )
        .returning({ id: bmwAuthorizationAttempts.id });
      if (!finalized) throw new Error("authorization_state_changed");
      const [pending] = await tx
        .select({ id: syncRuns.id })
        .from(syncRuns)
        .where(
          and(
            eq(syncRuns.ownerId, input.ownerId),
            eq(syncRuns.connectionId, input.connectionId),
            eq(syncRuns.vehicleId, input.vehicleId),
            or(eq(syncRuns.status, "requested"), eq(syncRuns.status, "running"))
          )
        )
        .limit(1);
      if (!pending)
        await tx.insert(syncRuns).values({
          ownerId: input.ownerId,
          connectionId: input.connectionId,
          vehicleId: input.vehicleId,
          kind: "initial_snapshot",
          status: "requested",
          requestedAt: now
        });
      return true;
    });
  }

  /**
   * The right to open the connection's live stream. Refused while another worker holds it, and
   * (M12f) until 65 seconds have passed since the last stream connection ended, whichever worker
   * process had it. A row from before M12f has no such time: then the start of this worker counts,
   * because the previous one was stopped just before. A time further ahead than the gap itself can
   * only come from a clock that was set back, so it is ignored.
   */
  async acquireLease(input: {
    ownerId: string;
    connectionId: string;
    workerId: string;
    now: Date;
    durationMs: number;
    minimumGapMs?: number;
    workerStartedAt?: Date;
  }) {
    const gapMs = input.minimumGapMs ?? STREAM_RECONNECT_GAP_MS;
    const lastEndedAt = sql`coalesce(${bmwConnections.lastStreamDisconnectedAt}, case when ${bmwConnections.leaseGeneration} > 0 then ${input.workerStartedAt ?? null}::timestamptz end)`;
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwConnections)
        .set({
          leaseOwner: input.workerId,
          leaseExpiresAt: new Date(input.now.getTime() + input.durationMs),
          leaseGeneration: sql`${bmwConnections.leaseGeneration} + 1`,
          updatedAt: input.now
        })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.providerMode, "personal"),
            eq(bmwConnections.status, "ready"),
            eq(bmwConnections.liveEnabled, true),
            or(
              isNull(bmwConnections.leaseExpiresAt),
              lte(bmwConnections.leaseExpiresAt, input.now)
            ),
            sql`(${lastEndedAt} is null or ${lastEndedAt} not between ${new Date(input.now.getTime() - gapMs + 1)}::timestamptz and ${new Date(input.now.getTime() + gapMs)}::timestamptz)`
          )
        )
        .returning({
          generation: bmwConnections.leaseGeneration,
          expiresAt: bmwConnections.leaseExpiresAt,
          lastStreamDisconnectedAt: bmwConnections.lastStreamDisconnectedAt
        });
    });
    return row ?? null;
  }

  async renewLease(input: {
    ownerId: string;
    connectionId: string;
    workerId: string;
    generation: number;
    now: Date;
    durationMs: number;
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwConnections)
        .set({
          leaseExpiresAt: new Date(input.now.getTime() + input.durationMs),
          updatedAt: input.now
        })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.leaseOwner, input.workerId),
            eq(bmwConnections.leaseGeneration, input.generation),
            eq(bmwConnections.status, "ready"),
            eq(bmwConnections.liveEnabled, true),
            gt(bmwConnections.leaseExpiresAt, input.now)
          )
        )
        .returning({ id: bmwConnections.id });
    });
    return Boolean(row);
  }

  /**
   * After every stream connection or attempt, also one that lost its lease or needs a new sign-in,
   * so it isn't fenced. `updated_at` stays as it is: the row's state didn't change.
   */
  async recordStreamDisconnected(input: {
    ownerId: string;
    connectionId: string;
    at: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await tx
        .update(bmwConnections)
        .set({ lastStreamDisconnectedAt: input.at })
        .where(
          and(eq(bmwConnections.ownerId, input.ownerId), eq(bmwConnections.id, input.connectionId))
        );
    });
  }

  /** `streamStatus` is what stays shown: `backoff` while the same worker will connect again. */
  async releaseLease(input: {
    ownerId: string;
    connectionId: string;
    workerId: string;
    generation: number;
    streamStatus?: "stopped" | "backoff";
    errorCode?: string | null;
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwConnections)
        .set({
          leaseOwner: null,
          leaseExpiresAt: null,
          streamStatus: input.streamStatus ?? "stopped",
          ...(input.errorCode === undefined ? {} : { lastErrorCode: input.errorCode }),
          updatedAt: new Date()
        })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.leaseOwner, input.workerId),
            eq(bmwConnections.leaseGeneration, input.generation)
          )
        )
        .returning({ id: bmwConnections.id });
    });
    return Boolean(row);
  }

  async setStreamStatus(input: {
    ownerId: string;
    connectionId: string;
    workerId: string;
    generation: number;
    status: "stopped" | "connecting" | "connected" | "subscribed" | "backoff" | "error";
    errorCode?: string | null;
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwConnections)
        .set({
          streamStatus: input.status,
          ...(input.errorCode === undefined ? {} : { lastErrorCode: input.errorCode }),
          updatedAt: new Date()
        })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.leaseOwner, input.workerId),
            eq(bmwConnections.leaseGeneration, input.generation)
          )
        )
        .returning({ id: bmwConnections.id });
    });
    return Boolean(row);
  }

  async reserveRestRequest(
    ownerId: string,
    connectionId: string,
    now = new Date(),
    limit = REST_REQUESTS_PER_DAY
  ): Promise<{ allowed: boolean; remaining: number; resetAt: Date }> {
    const { windowStartedAt, resetAt } = restBudgetWindow(now);
    const result = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx
        .insert(bmwRestBudgets)
        .values({ ownerId, connectionId, windowStartedAt, used: 0, updatedAt: now })
        .onConflictDoNothing();
      return tx
        .update(bmwRestBudgets)
        .set({ used: sql`${bmwRestBudgets.used} + 1`, updatedAt: now })
        .where(
          and(
            eq(bmwRestBudgets.ownerId, ownerId),
            eq(bmwRestBudgets.connectionId, connectionId),
            eq(bmwRestBudgets.windowStartedAt, windowStartedAt),
            lt(bmwRestBudgets.used, limit)
          )
        )
        .returning({ used: bmwRestBudgets.used });
    });
    const used = result[0]?.used;
    return {
      allowed: used !== undefined,
      remaining: Math.max(0, limit - (used ?? limit)),
      resetAt
    };
  }

  async withContainerLock<T>(
    ownerId: string,
    connectionId: string,
    operation: (state: {
      reconcileOnly: boolean;
      markCreationDispatched: () => Promise<void>;
      markInspectionCompleted: () => void;
    }) => Promise<T>
  ) {
    const claimToken = randomUUID();
    const deadline = Date.now() + 10_000;
    let connection: { stateVersion: number; lastErrorCode: string | null } | undefined;
    while (!connection) {
      [connection] = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
        return tx
          .update(bmwConnections)
          .set({
            containerClaimToken: claimToken,
            containerClaimExpiresAt: sql`clock_timestamp() + interval '60 seconds'`,
            updatedAt: new Date()
          })
          .where(
            and(
              eq(bmwConnections.ownerId, ownerId),
              eq(bmwConnections.id, connectionId),
              eq(bmwConnections.status, "mapping_required"),
              or(
                isNull(bmwConnections.containerClaimToken),
                sql`${bmwConnections.containerClaimExpiresAt} <= clock_timestamp()`
              )
            )
          )
          .returning({
            stateVersion: bmwConnections.stateVersion,
            lastErrorCode: bmwConnections.lastErrorCode
          });
      });
      if (connection) break;
      const current = await this.getPrivateConnection(ownerId, connectionId);
      if (!current || current.status !== "mapping_required")
        throw new Error("container_scope_unavailable");
      if (Date.now() >= deadline) throw new Error("container_operation_busy");
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    const reconcileOnly = connection.lastErrorCode === "container_creation_uncertain";
    let creationDispatched = false;
    let inspectionCompleted = false;
    const markCreationDispatched = async () => {
      const [marked] = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
        return tx
          .update(bmwConnections)
          .set({ lastErrorCode: "container_creation_uncertain", updatedAt: new Date() })
          .where(
            and(
              eq(bmwConnections.ownerId, ownerId),
              eq(bmwConnections.id, connectionId),
              eq(bmwConnections.status, "mapping_required"),
              eq(bmwConnections.stateVersion, connection.stateVersion),
              eq(bmwConnections.containerClaimToken, claimToken),
              sql`${bmwConnections.containerClaimExpiresAt} > clock_timestamp()`
            )
          )
          .returning({ id: bmwConnections.id });
      });
      if (!marked) throw new Error("container_scope_unavailable");
      creationDispatched = true;
    };
    const markInspectionCompleted = () => {
      inspectionCompleted = true;
    };
    try {
      const value = await operation({
        reconcileOnly,
        markCreationDispatched,
        markInspectionCompleted
      });
      const [current] = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
        return tx
          .update(bmwConnections)
          .set({
            containerClaimToken: null,
            containerClaimExpiresAt: null,
            ...(reconcileOnly || creationDispatched ? { lastErrorCode: null } : {}),
            updatedAt: new Date()
          })
          .where(
            and(
              eq(bmwConnections.ownerId, ownerId),
              eq(bmwConnections.id, connectionId),
              eq(bmwConnections.status, "mapping_required"),
              eq(bmwConnections.stateVersion, connection.stateVersion),
              eq(bmwConnections.containerClaimToken, claimToken),
              sql`${bmwConnections.containerClaimExpiresAt} > clock_timestamp()`
            )
          )
          .returning({ id: bmwConnections.id });
      });
      if (!current) throw new Error("container_scope_unavailable");
      return value;
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error && typeof error.code === "string"
          ? error.code
          : null;
      const uncertaintyUpdate = containerUncertaintyUpdate({
        errorCode: code,
        reconcileOnly,
        inspectionCompleted
      });
      await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
        await tx
          .update(bmwConnections)
          .set({
            containerClaimToken: null,
            containerClaimExpiresAt: null,
            ...(uncertaintyUpdate !== undefined ? { lastErrorCode: uncertaintyUpdate } : {}),
            updatedAt: new Date()
          })
          .where(
            and(
              eq(bmwConnections.ownerId, ownerId),
              eq(bmwConnections.id, connectionId),
              eq(bmwConnections.stateVersion, connection.stateVersion),
              eq(bmwConnections.containerClaimToken, claimToken)
            )
          );
      });
      throw error;
    }
  }

  async withSerializedRefresh<T>(input: {
    ownerId: string;
    connectionId: string;
    now: Date;
    streamFence?: { leaseOwner: string; leaseGeneration: number };
    syncFence?: { runId: string; claimToken: string };
    /** The web's vehicle choice after a sign-in: a connection that isn't `ready` yet. */
    mappingFence?: { stateVersion: number };
    refresh: (connection: typeof bmwConnections.$inferSelect) => Promise<{
      value: T;
      encryptedAccessToken: string;
      encryptedIdToken: string;
      encryptedRefreshToken?: string;
      accessTokenExpiresAt: Date;
      idTokenExpiresAt: Date;
      refreshTokenExpiresAt?: Date;
      write?: boolean;
    }>;
  }): Promise<T> {
    if (!input.streamFence && !input.syncFence && !input.mappingFence)
      throw new Error("refresh_fence_lost");
    const status = input.mappingFence ? "mapping_required" : "ready";
    const claimToken = randomUUID();
    const deadline = Date.now() + 10_000;
    let connection: typeof bmwConnections.$inferSelect | undefined;
    while (!connection) {
      [connection] = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
        return tx
          .update(bmwConnections)
          .set({
            refreshClaimToken: claimToken,
            refreshClaimExpiresAt: sql`clock_timestamp() + interval '60 seconds'`,
            updatedAt: new Date()
          })
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId),
              eq(bmwConnections.providerMode, "personal"),
              eq(bmwConnections.status, status),
              input.mappingFence
                ? eq(bmwConnections.stateVersion, input.mappingFence.stateVersion)
                : undefined,
              eq(bmwConnections.liveEnabled, true),
              or(
                isNull(bmwConnections.refreshClaimToken),
                sql`${bmwConnections.refreshClaimExpiresAt} <= clock_timestamp()`
              ),
              input.streamFence
                ? and(
                    eq(bmwConnections.leaseOwner, input.streamFence.leaseOwner),
                    eq(bmwConnections.leaseGeneration, input.streamFence.leaseGeneration),
                    sql`${bmwConnections.leaseExpiresAt} > clock_timestamp()`
                  )
                : undefined,
              input.syncFence
                ? sql`exists (
                    select 1 from ${syncRuns}
                    where ${syncRuns.ownerId} = ${input.ownerId}
                      and ${syncRuns.id} = ${input.syncFence.runId}
                      and ${syncRuns.connectionId} = ${input.connectionId}
                      and ${syncRuns.status} = 'running'
                      and ${syncRuns.claimToken} = ${input.syncFence.claimToken}
                      and ${syncRuns.claimExpiresAt} > clock_timestamp()
                  )`
                : undefined
            )
          )
          .returning();
      });
      if (connection) break;
      const current = await this.getPrivateConnection(input.ownerId, input.connectionId);
      if (
        !current ||
        current.providerMode !== "personal" ||
        current.status !== status ||
        (input.mappingFence && current.stateVersion !== input.mappingFence.stateVersion) ||
        !current.liveEnabled
      )
        throw new Error("refresh_scope_unavailable");
      if (
        input.streamFence &&
        (current.leaseOwner !== input.streamFence.leaseOwner ||
          current.leaseGeneration !== input.streamFence.leaseGeneration ||
          !current.leaseExpiresAt ||
          current.leaseExpiresAt.getTime() <= Date.now())
      )
        throw new Error("refresh_fence_lost");
      if (input.syncFence) {
        const syncFence = input.syncFence;
        const [validClaim] = await this.db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
          return tx
            .select({ id: syncRuns.id })
            .from(syncRuns)
            .where(
              and(
                eq(syncRuns.ownerId, input.ownerId),
                eq(syncRuns.id, syncFence.runId),
                eq(syncRuns.connectionId, input.connectionId),
                eq(syncRuns.status, "running"),
                eq(syncRuns.claimToken, syncFence.claimToken),
                sql`${syncRuns.claimExpiresAt} > clock_timestamp()`
              )
            )
            .limit(1);
        });
        if (!validClaim) throw new Error("refresh_fence_lost");
      }
      if (Date.now() >= deadline) throw new Error("refresh_operation_busy");
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    try {
      const refreshed = await input.refresh(connection);
      const set: Partial<typeof bmwConnections.$inferInsert> = {
        refreshClaimToken: null,
        refreshClaimExpiresAt: null,
        updatedAt: new Date()
      };
      if (refreshed.write !== false) {
        Object.assign(set, {
          encryptedAccessToken: refreshed.encryptedAccessToken,
          encryptedIdToken: refreshed.encryptedIdToken,
          accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
          idTokenExpiresAt: refreshed.idTokenExpiresAt,
          tokenVersion: connection.tokenVersion + 1,
          tokenRefreshFailingSince: null
        });
        if (refreshed.encryptedRefreshToken)
          set.encryptedRefreshToken = refreshed.encryptedRefreshToken;
        if (refreshed.refreshTokenExpiresAt)
          set.refreshTokenExpiresAt = refreshed.refreshTokenExpiresAt;
      }
      const [written] = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
        return tx
          .update(bmwConnections)
          .set(set)
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId),
              eq(bmwConnections.stateVersion, connection.stateVersion),
              eq(bmwConnections.tokenVersion, connection.tokenVersion),
              eq(bmwConnections.status, status),
              eq(bmwConnections.liveEnabled, true),
              eq(bmwConnections.refreshClaimToken, claimToken),
              sql`${bmwConnections.refreshClaimExpiresAt} > clock_timestamp()`,
              input.streamFence
                ? and(
                    eq(bmwConnections.leaseOwner, input.streamFence.leaseOwner),
                    eq(bmwConnections.leaseGeneration, input.streamFence.leaseGeneration),
                    sql`${bmwConnections.leaseExpiresAt} > clock_timestamp()`
                  )
                : undefined,
              input.syncFence
                ? sql`exists (
                    select 1 from ${syncRuns}
                    where ${syncRuns.ownerId} = ${input.ownerId}
                      and ${syncRuns.id} = ${input.syncFence.runId}
                      and ${syncRuns.connectionId} = ${input.connectionId}
                      and ${syncRuns.status} = 'running'
                      and ${syncRuns.claimToken} = ${input.syncFence.claimToken}
                      and ${syncRuns.claimExpiresAt} > clock_timestamp()
                  )`
                : undefined
            )
          )
          .returning({ id: bmwConnections.id });
      });
      if (!written) throw new Error("refresh_fence_lost");
      return refreshed.value;
    } catch (error) {
      await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
        await tx
          .update(bmwConnections)
          .set({ refreshClaimToken: null, refreshClaimExpiresAt: null, updatedAt: new Date() })
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId),
              eq(bmwConnections.refreshClaimToken, claimToken)
            )
          );
      });
      throw error;
    }
  }

  /**
   * A refresh failed without BMW refusing the token: remembers since when. The next successful
   * refresh, a new sign-in or a disconnect clears it.
   */
  async recordRefreshFailure(input: {
    ownerId: string;
    connectionId: string;
    expectedStateVersion: number;
    expectedTokenVersion: number;
    at: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await tx
        .update(bmwConnections)
        .set({ tokenRefreshFailingSince: input.at })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.stateVersion, input.expectedStateVersion),
            eq(bmwConnections.tokenVersion, input.expectedTokenVersion),
            isNull(bmwConnections.tokenRefreshFailingSince)
          )
        );
    });
  }

  /** The stored credentials of every connection in use, for the data alarm's keyring check. */
  async listStoredCredentials() {
    return this.db
      .select({
        ownerId: bmwConnections.ownerId,
        connectionId: bmwConnections.id,
        streaming_username: bmwConnections.encryptedStreamingUsername,
        access_token: bmwConnections.encryptedAccessToken,
        id_token: bmwConnections.encryptedIdToken,
        refresh_token: bmwConnections.encryptedRefreshToken
      })
      .from(bmwConnections)
      .where(
        and(
          eq(bmwConnections.providerMode, "personal"),
          eq(bmwConnections.liveEnabled, true),
          eq(bmwConnections.status, "ready")
        )
      );
  }

  async requireReauthorization(input: {
    ownerId: string;
    connectionId: string;
    errorCode: string;
    expectedStateVersion: number;
    expectedTokenVersion: number;
    streamFence?: { leaseOwner: string; leaseGeneration: number };
    syncFence?: { runId: string; claimToken: string };
    mappingFence?: { stateVersion: number };
  }) {
    if (!input.streamFence && !input.syncFence && !input.mappingFence)
      throw new Error("reauthorization_fence_required");
    const status = input.mappingFence ? "mapping_required" : "ready";
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.stateVersion, input.expectedStateVersion),
            eq(bmwConnections.tokenVersion, input.expectedTokenVersion),
            eq(bmwConnections.status, status),
            eq(bmwConnections.liveEnabled, true),
            input.streamFence
              ? and(
                  eq(bmwConnections.leaseOwner, input.streamFence.leaseOwner),
                  eq(bmwConnections.leaseGeneration, input.streamFence.leaseGeneration),
                  sql`${bmwConnections.leaseExpiresAt} > clock_timestamp()`
                )
              : undefined
          )
        )
        .limit(1)
        .for("update");
      if (!connection) return [];
      if (input.syncFence) {
        const [validSync] = await tx
          .select({ id: syncRuns.id })
          .from(syncRuns)
          .where(
            and(
              eq(syncRuns.ownerId, input.ownerId),
              eq(syncRuns.id, input.syncFence.runId),
              eq(syncRuns.connectionId, input.connectionId),
              eq(syncRuns.status, "running"),
              eq(syncRuns.claimToken, input.syncFence.claimToken),
              sql`${syncRuns.claimExpiresAt} > clock_timestamp()`
            )
          )
          .limit(1);
        if (!validSync) return [];
      }
      const updated = await tx
        .update(bmwConnections)
        .set({
          status: "reauthorization_required",
          streamStatus: "authorization_failed",
          lastErrorCode: input.errorCode,
          statusChangedAt: new Date(),
          tokenRefreshFailingSince: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: new Date()
        })
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.stateVersion, input.expectedStateVersion),
            eq(bmwConnections.tokenVersion, input.expectedTokenVersion),
            eq(bmwConnections.status, status),
            eq(bmwConnections.liveEnabled, true),
            input.streamFence
              ? and(
                  eq(bmwConnections.leaseOwner, input.streamFence.leaseOwner),
                  eq(bmwConnections.leaseGeneration, input.streamFence.leaseGeneration),
                  sql`${bmwConnections.leaseExpiresAt} > clock_timestamp()`
                )
              : undefined
          )
        )
        .returning({ id: bmwConnections.id });
      if (updated[0]) {
        await tx
          .update(syncRuns)
          .set({
            status: "cancelled",
            completedAt: new Date(),
            claimOwner: null,
            claimToken: null,
            claimExpiresAt: null,
            errorCode: "authorization_required"
          })
          .where(
            and(
              eq(syncRuns.ownerId, input.ownerId),
              eq(syncRuns.connectionId, input.connectionId),
              or(eq(syncRuns.status, "requested"), eq(syncRuns.status, "running"))
            )
          );
      }
      return updated;
    });
    return Boolean(row);
  }

  async listReadyPersonalStreams(personalOwnerHash: string) {
    return (
      this.db
        .select({
          ownerId: bmwConnections.ownerId,
          connectionId: bmwConnections.id,
          vehicleId: bmwVehicleLinks.vehicleId
        })
        .from(bmwConnections)
        .innerJoin(
          bmwVehicleLinks,
          and(
            eq(bmwVehicleLinks.ownerId, bmwConnections.ownerId),
            eq(bmwVehicleLinks.connectionId, bmwConnections.id),
            eq(bmwVehicleLinks.enabled, true)
          )
        )
        .where(
          and(
            eq(bmwConnections.providerMode, "personal"),
            eq(bmwConnections.liveEnabled, true),
            eq(bmwConnections.status, "ready"),
            eq(bmwConnections.personalOwnerHash, personalOwnerHash)
          )
        )
        // One car per connection (ADR-030). Older data could hold two: the first link is streamed.
        .orderBy(asc(bmwVehicleLinks.createdAt), asc(bmwVehicleLinks.id))
    );
  }

  async claimNextSync(claimOwner: string, now = new Date()) {
    const claimToken = randomUUID();
    const claimExpiresAt = new Date(now.getTime() + 5 * 60_000);
    await this.db.execute(sql`
      update sync_runs
      set status = 'failed', completed_at = ${now}, error_code = 'worker_claim_expired',
          claim_owner = null, claim_token = null, claim_expires_at = null
      where status = 'running'
        and claim_expires_at <= ${now}
        and attempt_count >= 3
    `);
    const result = await this.db.execute<{
      id: string;
      owner_id: string;
      connection_id: string;
      vehicle_id: string | null;
      kind: "initial_snapshot" | "manual_snapshot" | "reconcile" | "retention";
      attempt_count: number;
      claim_token: string;
    }>(sql`
      with candidate as (
        select id
        from sync_runs
        where (
            (status = 'requested' and (next_attempt_at is null or next_attempt_at <= ${now}))
            or (status = 'running' and claim_expires_at <= ${now} and attempt_count < 3)
          )
        order by requested_at, id
        for update skip locked
        limit 1
      )
      update sync_runs
      set status = 'running', started_at = ${now}, attempt_count = attempt_count + 1,
          claim_owner = ${claimOwner}, claim_token = ${claimToken}, claim_expires_at = ${claimExpiresAt},
          error_code = case when status = 'running' then 'worker_claim_expired' else error_code end
      where id in (select id from candidate)
       returning id, owner_id, connection_id, vehicle_id, kind, attempt_count, claim_token
    `);
    return result.rows[0] ?? null;
  }

  async getWorkerContext(ownerId: string, connectionId: string, vehicleId: string) {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select({ connection: bmwConnections, link: bmwVehicleLinks })
        .from(bmwConnections)
        .innerJoin(
          bmwVehicleLinks,
          and(
            eq(bmwVehicleLinks.ownerId, bmwConnections.ownerId),
            eq(bmwVehicleLinks.connectionId, bmwConnections.id),
            eq(bmwVehicleLinks.vehicleId, vehicleId),
            eq(bmwVehicleLinks.enabled, true)
          )
        )
        .innerJoin(
          vehicles,
          and(
            eq(vehicles.ownerId, bmwVehicleLinks.ownerId),
            eq(vehicles.id, bmwVehicleLinks.vehicleId),
            isNull(vehicles.archivedAt),
            or(
              eq(bmwConnections.providerMode, "mock"),
              sql`upper(${vehicles.vin}) = ${bmwVehicleLinks.externalVin}`
            )
          )
        )
        .where(
          and(
            eq(bmwConnections.ownerId, ownerId),
            eq(bmwConnections.id, connectionId),
            eq(bmwConnections.status, "ready"),
            or(eq(bmwConnections.providerMode, "mock"), eq(bmwConnections.liveEnabled, true))
          )
        )
        .limit(1);
    });
    return row ?? null;
  }

  async completeSync(input: {
    ownerId: string;
    runId: string;
    connectionId: string;
    status: "succeeded" | "failed" | "cancelled";
    claimToken: string;
    errorCode?: string;
    completedAt?: Date;
  }): Promise<boolean> {
    const completedAt = input.completedAt ?? new Date();
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.status, "ready")
          )
        )
        .limit(1)
        .for("update");
      if (!connection) return [];
      const completed = await tx
        .update(syncRuns)
        .set({
          status: input.status,
          errorCode: input.errorCode,
          completedAt,
          claimOwner: null,
          claimToken: null,
          claimExpiresAt: null
        })
        .where(
          and(
            eq(syncRuns.ownerId, input.ownerId),
            eq(syncRuns.id, input.runId),
            eq(syncRuns.connectionId, input.connectionId),
            eq(syncRuns.status, "running"),
            eq(syncRuns.claimToken, input.claimToken),
            sql`${syncRuns.claimExpiresAt} > clock_timestamp()`
          )
        )
        .returning({ id: syncRuns.id });
      if (completed[0] && input.status === "succeeded") {
        await tx
          .update(bmwConnections)
          .set({ lastSuccessfulSyncAt: completedAt, lastErrorCode: null, updatedAt: completedAt })
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId)
            )
          );
      } else if (completed[0] && input.errorCode) {
        await tx
          .update(bmwConnections)
          .set({ lastErrorCode: input.errorCode, updatedAt: completedAt })
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId)
            )
          );
      }
      return completed;
    });
    return Boolean(row);
  }

  async retrySync(input: {
    ownerId: string;
    runId: string;
    connectionId: string;
    errorCode: string;
    nextAttemptAt: Date;
    claimToken: string;
    /** `false`: BMW was never asked (a token refresh is pausing), so the attempt doesn't count. */
    countAttempt?: boolean;
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.status, "ready")
          )
        )
        .limit(1)
        .for("update");
      if (!connection) return [];
      const retried = await tx
        .update(syncRuns)
        .set({
          status: "requested",
          startedAt: null,
          completedAt: null,
          errorCode: input.errorCode,
          nextAttemptAt: input.nextAttemptAt,
          ...(input.countAttempt === false
            ? { attemptCount: sql`greatest(${syncRuns.attemptCount} - 1, 0)` }
            : {}),
          claimOwner: null,
          claimToken: null,
          claimExpiresAt: null
        })
        .where(
          and(
            eq(syncRuns.ownerId, input.ownerId),
            eq(syncRuns.id, input.runId),
            eq(syncRuns.connectionId, input.connectionId),
            eq(syncRuns.status, "running"),
            eq(syncRuns.claimToken, input.claimToken),
            sql`${syncRuns.claimExpiresAt} > clock_timestamp()`
          )
        )
        .returning({ id: syncRuns.id });
      if (retried[0]) {
        await tx
          .update(bmwConnections)
          .set({ lastErrorCode: input.errorCode, updatedAt: new Date() })
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId)
            )
          );
      }
      return retried;
    });
    return Boolean(row);
  }
}

export class TelemetryRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async ingest(input: {
    ownerId: string;
    vehicleId: string;
    connectionId: string | null;
    source: "mock" | "bmw_rest" | "bmw_mqtt";
    receivedAt: Date;
    leaseGeneration?: number;
    leaseOwner?: string;
    syncRunId?: string;
    syncClaimToken?: string;
    measurements: readonly NormalizedTelemetryInput[];
    sanitizedRaw?: unknown;
  }): Promise<{ inserted: number; duplicates: number; conflicts: number }> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const providerMode = input.source === "mock" ? "mock" : "personal";
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.ownerId}, 17))`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${input.ownerId}:${input.vehicleId}:identity`}, 0))`
      );
      const [vehicle] = await tx
        .select({ id: vehicles.id, vin: vehicles.vin })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, input.ownerId),
            eq(vehicles.id, input.vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .limit(1);
      if (!vehicle) throw new Error("Vehicle is unavailable in the worker scope.");
      if (!input.connectionId) throw new Error("A fenced BMW connection is required.");
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.providerMode, providerMode),
            eq(bmwConnections.status, "ready"),
            input.source === "bmw_mqtt"
              ? and(
                  eq(bmwConnections.liveEnabled, true),
                  eq(bmwConnections.leaseOwner, input.leaseOwner ?? ""),
                  eq(bmwConnections.leaseGeneration, input.leaseGeneration ?? -1),
                  sql`${bmwConnections.leaseExpiresAt} > clock_timestamp()`
                )
              : undefined
          )
        )
        .for("update")
        .limit(1);
      if (!connection) throw new Error("BMW worker scope is no longer authorized.");
      const [scope] = await tx
        .select({ id: bmwVehicleLinks.id, externalVin: bmwVehicleLinks.externalVin })
        .from(bmwVehicleLinks)
        .where(
          and(
            eq(bmwVehicleLinks.ownerId, input.ownerId),
            eq(bmwVehicleLinks.connectionId, input.connectionId),
            eq(bmwVehicleLinks.vehicleId, input.vehicleId),
            eq(bmwVehicleLinks.providerMode, providerMode),
            eq(bmwVehicleLinks.enabled, true)
          )
        )
        .for("update")
        .limit(1);
      if (!scope) throw new Error("BMW worker scope is no longer authorized.");
      if (
        providerMode === "personal" &&
        (!vehicle.vin || vehicle.vin.toUpperCase() !== scope.externalVin)
      )
        throw new Error("BMW vehicle identity is no longer current.");
      if (input.source === "bmw_mqtt") {
        if (!input.leaseOwner || input.leaseGeneration === undefined)
          throw new Error("A stream lease fence is required.");
        // The locked connection row above is the stream lease fence. Its expiry is compared with
        // database time at persistence, never with the earlier receipt timestamp.
      } else {
        if (!input.syncRunId || !input.syncClaimToken)
          throw new Error("A sync claim fence is required.");
        const [claim] = await tx
          .select({ id: syncRuns.id })
          .from(syncRuns)
          .where(
            and(
              eq(syncRuns.ownerId, input.ownerId),
              eq(syncRuns.id, input.syncRunId),
              eq(syncRuns.connectionId, input.connectionId),
              eq(syncRuns.vehicleId, input.vehicleId),
              eq(syncRuns.status, "running"),
              eq(syncRuns.claimToken, input.syncClaimToken),
              sql`${syncRuns.claimExpiresAt} > clock_timestamp()`
            )
          )
          .for("update")
          .limit(1);
        if (!claim) throw new Error("Stale BMW sync claim.");
      }

      if (input.sanitizedRaw !== undefined) {
        const serialized = JSON.stringify(input.sanitizedRaw);
        const byteCount = Buffer.byteLength(serialized, "utf8");
        if (byteCount > 262_144) throw new Error("Sanitized telemetry payload is too large.");
        const fingerprint = createHash("sha256").update(serialized).digest("hex");
        await tx
          .insert(telemetryRaw)
          .values({
            ownerId: input.ownerId,
            vehicleId: input.vehicleId,
            providerMode,
            source: input.source,
            sanitizedPayload: input.sanitizedRaw,
            byteCount,
            fingerprint,
            providerEnvelopeAt: input.measurements[0]?.providerEnvelopeAt ?? null,
            receivedAt: input.receivedAt,
            expiresAt: new Date(input.receivedAt.getTime() + RAW_RETENTION_MS)
          })
          .onConflictDoNothing();
      }

      let inserted = 0;
      let duplicates = 0;
      let conflicts = 0;
      let newestAvailableMeasurement: Date | null = null;
      for (const measurement of input.measurements) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`${input.ownerId}:${input.vehicleId}:${measurement.descriptor}`}, 0))`
        );
        const [sameTime] = measurement.measuredAt
          ? await tx
              .select({ dedupKey: telemetrySamples.dedupKey })
              .from(telemetrySamples)
              .where(
                and(
                  eq(telemetrySamples.ownerId, input.ownerId),
                  eq(telemetrySamples.vehicleId, input.vehicleId),
                  eq(telemetrySamples.providerMode, providerMode),
                  eq(telemetrySamples.descriptor, measurement.descriptor),
                  eq(telemetrySamples.measuredAt, measurement.measuredAt),
                  eq(telemetrySamples.availability, "available")
                )
              )
              .orderBy(asc(telemetrySamples.createdAt), asc(telemetrySamples.id))
              .limit(1)
          : [];
        const conflict =
          measurement.availability === "available" &&
          Boolean(sameTime && sameTime.dedupKey !== measurement.dedupKey);
        const [sample] = await tx
          .insert(telemetrySamples)
          .values({
            ownerId: input.ownerId,
            vehicleId: input.vehicleId,
            providerMode,
            connectionId: input.connectionId,
            descriptor: measurement.descriptor,
            measuredAt: measurement.measuredAt,
            providerEnvelopeAt: measurement.providerEnvelopeAt,
            receivedAt: input.receivedAt,
            normalizedValue:
              measurement.normalizedValue === null ? null : String(measurement.normalizedValue),
            normalizedStatusCode: measurement.normalizedStatusCode,
            structuredValue: measurement.structuredValue,
            canonicalUnit: measurement.canonicalUnit,
            originalValue: measurement.originalValue,
            originalUnit: measurement.originalUnit,
            source: input.source,
            availability: conflict ? "conflict" : measurement.availability,
            dedupKey: measurement.dedupKey,
            reviewReason: conflict ? "same_timestamp_conflict" : measurement.reason,
            leaseGeneration: input.leaseGeneration
          })
          .onConflictDoNothing({
            target: [
              telemetrySamples.ownerId,
              telemetrySamples.vehicleId,
              telemetrySamples.providerMode,
              telemetrySamples.dedupKey
            ]
          })
          .returning();
        if (!sample) {
          duplicates += 1;
          continue;
        }
        inserted += 1;
        if (conflict) conflicts += 1;

        await tx
          .insert(telemetryAvailability)
          .values({
            ownerId: input.ownerId,
            vehicleId: input.vehicleId,
            providerMode,
            descriptor: measurement.descriptor,
            state: conflict ? "conflict" : measurement.availability,
            observedAt: measurement.observedAt,
            sourceMeasuredAt: measurement.measuredAt,
            lastValidAt:
              !conflict && measurement.availability === "available" ? measurement.measuredAt : null,
            reason: conflict ? "same_timestamp_conflict" : measurement.reason
          })
          .onConflictDoUpdate({
            target: [
              telemetryAvailability.ownerId,
              telemetryAvailability.vehicleId,
              telemetryAvailability.providerMode,
              telemetryAvailability.descriptor
            ],
            set: {
              state: conflict ? "conflict" : measurement.availability,
              observedAt: measurement.observedAt,
              sourceMeasuredAt: measurement.measuredAt,
              lastValidAt:
                !conflict && measurement.availability === "available"
                  ? sql`greatest(${telemetryAvailability.lastValidAt}, ${measurement.measuredAt})`
                  : sql`${telemetryAvailability.lastValidAt}`,
              reason: conflict ? "same_timestamp_conflict" : measurement.reason,
              updatedAt: input.receivedAt
            },
            setWhere: sql`excluded.observed_at >= ${telemetryAvailability.observedAt}`
          });

        if (!conflict && measurement.availability === "available" && measurement.measuredAt) {
          if (!newestAvailableMeasurement || measurement.measuredAt > newestAvailableMeasurement)
            newestAvailableMeasurement = measurement.measuredAt;
          await tx
            .insert(telemetryLatest)
            .values({
              ownerId: input.ownerId,
              vehicleId: input.vehicleId,
              providerMode,
              descriptor: measurement.descriptor,
              sampleId: sample.id,
              measuredAt: measurement.measuredAt,
              updatedAt: input.receivedAt
            })
            .onConflictDoUpdate({
              target: [
                telemetryLatest.ownerId,
                telemetryLatest.vehicleId,
                telemetryLatest.providerMode,
                telemetryLatest.descriptor
              ],
              set: {
                sampleId: sample.id,
                measuredAt: measurement.measuredAt,
                updatedAt: input.receivedAt
              },
              setWhere: sql`excluded.measured_at > ${telemetryLatest.measuredAt}`
            });
          if (
            providerMode === "personal" &&
            measurement.descriptor === "vehicle.vehicle.travelledDistance" &&
            measurement.normalizedValue !== null &&
            Number.isInteger(measurement.normalizedValue)
          ) {
            await this.addBmwOdometer(tx, {
              ownerId: input.ownerId,
              vehicleId: input.vehicleId,
              km: measurement.normalizedValue,
              measuredAt: measurement.measuredAt
            });
          }
        }
      }
      if (input.connectionId && newestAvailableMeasurement) {
        await tx
          .update(bmwConnections)
          .set({
            lastMeasurementAt: sql`greatest(coalesce(${bmwConnections.lastMeasurementAt}, ${newestAvailableMeasurement}), ${newestAvailableMeasurement})`,
            updatedAt: input.receivedAt
          })
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId)
            )
          );
      }
      return { inserted, duplicates, conflicts };
    });
  }

  async latest(
    ownerId: string,
    vehicleId: string,
    providerMode: "mock" | "personal"
  ): Promise<LatestTelemetryRecord[]> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select({
          descriptor: telemetrySamples.descriptor,
          // The projection's non-null timestamp, equal by construction to the referenced available
          // sample's source time; selecting it keeps the result honestly typed without a cast.
          measuredAt: telemetryLatest.measuredAt,
          receivedAt: telemetrySamples.receivedAt,
          normalizedValue: telemetrySamples.normalizedValue,
          normalizedStatusCode: telemetrySamples.normalizedStatusCode,
          structuredValue: telemetrySamples.structuredValue,
          canonicalUnit: telemetrySamples.canonicalUnit,
          source: telemetrySamples.source
        })
        .from(telemetryLatest)
        .innerJoin(telemetrySamples, eq(telemetryLatest.sampleId, telemetrySamples.id))
        .where(
          and(
            eq(telemetryLatest.ownerId, ownerId),
            eq(telemetryLatest.vehicleId, vehicleId),
            eq(telemetryLatest.providerMode, providerMode),
            eq(telemetrySamples.providerMode, providerMode)
          )
        );
    });
  }

  async cleanup(now = new Date()): Promise<{ rawDeleted: number; syncDeleted: number }> {
    const raw = await this.db.execute<{ id: string }>(sql`
      with expired as (
        select id from telemetry_raw
        where expires_at <= ${now}
        order by expires_at, id
        limit 500
      )
      delete from telemetry_raw
      using expired
      where telemetry_raw.id = expired.id
      returning telemetry_raw.id
    `);
    const sync = await this.db.execute<{ id: string }>(sql`
      with expired as (
        select id from sync_runs
        where completed_at <= ${new Date(now.getTime() - SYNC_RETENTION_MS)}
          and status in ('succeeded', 'failed', 'coalesced', 'cancelled')
        order by completed_at, id
        limit 500
      )
      delete from sync_runs
      using expired
      where sync_runs.id = expired.id
      returning sync_runs.id
    `);
    return { rawDeleted: raw.rows.length, syncDeleted: sync.rows.length };
  }

  private async addBmwOdometer(
    tx: Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0],
    input: { ownerId: string; vehicleId: string; km: number; measuredAt: Date }
  ): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${input.ownerId}:${input.vehicleId}:odometer`}, 0))`
    );
    const [duplicate] = await tx
      .select({ id: odometerReadings.id })
      .from(odometerReadings)
      .where(
        and(
          eq(odometerReadings.ownerId, input.ownerId),
          eq(odometerReadings.vehicleId, input.vehicleId),
          eq(odometerReadings.provenance, "bmw"),
          eq(odometerReadings.measuredAt, input.measuredAt),
          eq(odometerReadings.km, input.km)
        )
      )
      .limit(1);
    if (duplicate) return;
    const [sameTimestamp] = await tx
      .select({ id: odometerReadings.id, km: odometerReadings.km })
      .from(odometerReadings)
      .where(
        and(
          eq(odometerReadings.ownerId, input.ownerId),
          eq(odometerReadings.vehicleId, input.vehicleId),
          eq(odometerReadings.reviewStatus, "accepted"),
          eq(odometerReadings.measuredAt, input.measuredAt)
        )
      )
      .limit(1);
    const [before] = await tx
      .select({ km: odometerReadings.km })
      .from(odometerReadings)
      .where(
        and(
          eq(odometerReadings.ownerId, input.ownerId),
          eq(odometerReadings.vehicleId, input.vehicleId),
          eq(odometerReadings.reviewStatus, "accepted"),
          lt(odometerReadings.measuredAt, input.measuredAt)
        )
      )
      .orderBy(desc(odometerReadings.measuredAt))
      .limit(1);
    const [after] = await tx
      .select({ km: odometerReadings.km })
      .from(odometerReadings)
      .where(
        and(
          eq(odometerReadings.ownerId, input.ownerId),
          eq(odometerReadings.vehicleId, input.vehicleId),
          eq(odometerReadings.reviewStatus, "accepted"),
          gt(odometerReadings.measuredAt, input.measuredAt)
        )
      )
      .orderBy(asc(odometerReadings.measuredAt))
      .limit(1);
    const inconsistent =
      Boolean(sameTimestamp && sameTimestamp.km !== input.km) ||
      Boolean(before && input.km < before.km) ||
      Boolean(after && input.km > after.km);
    await tx.insert(odometerReadings).values({
      id: randomUUID(),
      ownerId: input.ownerId,
      vehicleId: input.vehicleId,
      km: input.km,
      measuredAt: input.measuredAt,
      provenance: "bmw",
      reviewStatus: inconsistent ? "needs_review" : "accepted",
      createdByUserId: input.ownerId
    });
  }
}
