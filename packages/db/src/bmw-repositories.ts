import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, gt, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import type {
  BmwConnectionRepositoryPort,
  LatestTelemetryRecord,
  NormalizedTelemetryInput,
  SafeBmwConnection
} from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import {
  bmwAuthorizationAttempts,
  bmwConnections,
  bmwVehicleLinks,
  odometerReadings,
  syncRuns,
  telemetryAvailability,
  telemetryLatest,
  telemetryRaw,
  telemetrySamples,
  vehicles
} from "./schema";

const MOCK_EXTERNAL_VIN = "WBADUMMY000000001";
const RAW_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const SYNC_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;

function safeConnection(row: typeof bmwConnections.$inferSelect): SafeBmwConnection {
  return {
    id: row.id,
    providerMode: row.providerMode,
    status: row.status,
    streamStatus: row.streamStatus,
    lastSuccessfulSyncAt: row.lastSuccessfulSyncAt,
    lastMeasurementAt: row.lastMeasurementAt,
    lastErrorCode: row.lastErrorCode
  };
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
      return rows.map(safeConnection);
    });
  }

  async createMock(ownerId: string, vehicleId: string): Promise<SafeBmwConnection | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 17))`);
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
      if (!vehicle) return null;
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
      await tx
        .insert(bmwVehicleLinks)
        .values({
          ownerId,
          vehicleId,
          connectionId: connection.id,
          externalVin: MOCK_EXTERNAL_VIN,
          containerId: "mock-container-v1",
          enabled: true,
          verifiedAt: new Date()
        })
        .onConflictDoUpdate({
          target: [bmwVehicleLinks.ownerId, bmwVehicleLinks.vehicleId],
          set: {
            connectionId: connection.id,
            externalVin: MOCK_EXTERNAL_VIN,
            containerId: "mock-container-v1",
            enabled: true,
            verifiedAt: new Date(),
            updatedAt: new Date()
          }
        });
      return safeConnection(connection);
    });
  }

  async disconnect(ownerId: string, connectionId: string): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx
        .update(bmwVehicleLinks)
        .set({ enabled: false, updatedAt: new Date() })
        .where(
          and(eq(bmwVehicleLinks.ownerId, ownerId), eq(bmwVehicleLinks.connectionId, connectionId))
        );
      return tx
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
          disconnectedAt: new Date(),
          updatedAt: new Date()
        })
        .where(and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.id, connectionId)))
        .returning({ id: bmwConnections.id });
    });
    return Boolean(row);
  }

  async requestSync(ownerId: string, connectionId: string, vehicleId: string): Promise<boolean> {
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
      if (!link) return false;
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
      if (pending) return true;
      await tx.insert(syncRuns).values({
        ownerId,
        connectionId,
        vehicleId,
        kind: "manual_snapshot",
        status: "requested"
      });
      return true;
    });
  }

  async requestReconcile(
    ownerId: string,
    connectionId: string,
    vehicleId: string,
    now = new Date()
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
        .select({ id: syncRuns.id })
        .from(syncRuns)
        .where(
          and(
            eq(syncRuns.ownerId, ownerId),
            eq(syncRuns.connectionId, connectionId),
            eq(syncRuns.vehicleId, vehicleId),
            gte(syncRuns.requestedAt, new Date(now.getTime() - 6 * 60 * 60_000))
          )
        )
        .limit(1);
      if (recent) return true;
      await tx.insert(syncRuns).values({
        ownerId,
        connectionId,
        vehicleId,
        kind: "reconcile",
        status: "requested",
        requestedAt: now
      });
      return true;
    });
  }

  async createPersonalConnection(input: {
    connectionId: string;
    ownerId: string;
    vehicleId: string;
    encryptedClientId: string;
    encryptedStreamingUsername: string;
  }) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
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
      if (!vehicle) return null;
      const [connection] = await tx
        .insert(bmwConnections)
        .values({
          id: input.connectionId,
          ownerId: input.ownerId,
          providerMode: "personal",
          status: "authorization_pending",
          liveEnabled: true,
          encryptedClientId: input.encryptedClientId,
          encryptedStreamingUsername: input.encryptedStreamingUsername
        })
        .onConflictDoUpdate({
          target: [bmwConnections.ownerId, bmwConnections.providerMode],
          set: {
            status: "authorization_pending",
            liveEnabled: true,
            encryptedClientId: input.encryptedClientId,
            encryptedStreamingUsername: input.encryptedStreamingUsername,
            disconnectedAt: null,
            updatedAt: new Date()
          }
        })
        .returning();
      return connection ?? null;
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
    const [attempt] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await tx
        .update(bmwAuthorizationAttempts)
        .set({ status: "cancelled", updatedAt: new Date() })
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
          expiresAt: input.expiresAt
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
        .set({ status, lastPolledAt, updatedAt: lastPolledAt })
        .where(
          and(
            eq(bmwAuthorizationAttempts.ownerId, ownerId),
            eq(bmwAuthorizationAttempts.id, attemptId)
          )
        )
        .returning();
    });
    return attempt ?? null;
  }

  async touchAuthorizationAttempt(ownerId: string, attemptId: string, lastPolledAt = new Date()) {
    const [attempt] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .update(bmwAuthorizationAttempts)
        .set({ lastPolledAt, updatedAt: lastPolledAt })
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

  async storeAuthorizedTokens(input: {
    ownerId: string;
    connectionId: string;
    externalAccountHash: string;
    encryptedAccessToken: string;
    encryptedIdToken: string;
    encryptedRefreshToken: string;
    accessTokenExpiresAt: Date;
    idTokenExpiresAt: Date;
    refreshTokenExpiresAt: Date;
  }): Promise<boolean> {
    const [connection] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwConnections)
        .set({
          status: "mapping_required",
          externalAccountHash: input.externalAccountHash,
          encryptedAccessToken: input.encryptedAccessToken,
          encryptedIdToken: input.encryptedIdToken,
          encryptedRefreshToken: input.encryptedRefreshToken,
          accessTokenExpiresAt: input.accessTokenExpiresAt,
          idTokenExpiresAt: input.idTokenExpiresAt,
          refreshTokenExpiresAt: input.refreshTokenExpiresAt,
          tokenVersion: sql`${bmwConnections.tokenVersion} + 1`,
          consentedAt: new Date(),
          updatedAt: new Date()
        })
        .where(
          and(eq(bmwConnections.ownerId, input.ownerId), eq(bmwConnections.id, input.connectionId))
        )
        .returning({ id: bmwConnections.id });
    });
    return Boolean(connection);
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
    connectionId: string;
    vehicleId: string;
    externalVin: string;
    containerId: string;
  }): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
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
      const [connection] = await tx
        .select({ id: bmwConnections.id })
        .from(bmwConnections)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.providerMode, "personal"),
            eq(bmwConnections.status, "mapping_required")
          )
        )
        .limit(1);
      if (!connection) return false;
      await tx
        .insert(bmwVehicleLinks)
        .values({
          ownerId: input.ownerId,
          vehicleId: input.vehicleId,
          connectionId: input.connectionId,
          externalVin: normalizedVin,
          containerId: input.containerId,
          enabled: true,
          verifiedAt: new Date()
        })
        .onConflictDoUpdate({
          target: [bmwVehicleLinks.ownerId, bmwVehicleLinks.vehicleId],
          set: {
            connectionId: input.connectionId,
            externalVin: normalizedVin,
            containerId: input.containerId,
            enabled: true,
            verifiedAt: new Date(),
            updatedAt: new Date()
          }
        });
      await tx
        .update(bmwConnections)
        .set({ status: "ready", updatedAt: new Date() })
        .where(
          and(eq(bmwConnections.ownerId, input.ownerId), eq(bmwConnections.id, input.connectionId))
        );
      return true;
    });
  }

  async storeTokensAndMapping(input: {
    ownerId: string;
    connectionId: string;
    vehicleId: string;
    externalVin: string;
    externalAccountHash: string;
    encryptedAccessToken: string;
    encryptedIdToken: string;
    encryptedRefreshToken: string;
    accessTokenExpiresAt: Date;
    idTokenExpiresAt: Date;
    refreshTokenExpiresAt: Date;
  }): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const [vehicle] = await tx
        .select({ vin: vehicles.vin })
        .from(vehicles)
        .where(and(eq(vehicles.ownerId, input.ownerId), eq(vehicles.id, input.vehicleId)))
        .for("update")
        .limit(1);
      if (!vehicle || !vehicle.vin || vehicle.vin.toUpperCase() !== input.externalVin.toUpperCase())
        return false;
      const [connection] = await tx
        .update(bmwConnections)
        .set({
          status: "ready",
          externalAccountHash: input.externalAccountHash,
          encryptedAccessToken: input.encryptedAccessToken,
          encryptedIdToken: input.encryptedIdToken,
          encryptedRefreshToken: input.encryptedRefreshToken,
          accessTokenExpiresAt: input.accessTokenExpiresAt,
          idTokenExpiresAt: input.idTokenExpiresAt,
          refreshTokenExpiresAt: input.refreshTokenExpiresAt,
          tokenVersion: sql`${bmwConnections.tokenVersion} + 1`,
          consentedAt: new Date(),
          updatedAt: new Date()
        })
        .where(
          and(eq(bmwConnections.ownerId, input.ownerId), eq(bmwConnections.id, input.connectionId))
        )
        .returning({ id: bmwConnections.id });
      if (!connection) return false;
      await tx
        .insert(bmwVehicleLinks)
        .values({
          ownerId: input.ownerId,
          vehicleId: input.vehicleId,
          connectionId: input.connectionId,
          externalVin: input.externalVin.toUpperCase(),
          enabled: true,
          verifiedAt: new Date()
        })
        .onConflictDoUpdate({
          target: [bmwVehicleLinks.ownerId, bmwVehicleLinks.vehicleId],
          set: {
            connectionId: input.connectionId,
            externalVin: input.externalVin.toUpperCase(),
            enabled: true,
            verifiedAt: new Date(),
            updatedAt: new Date()
          }
        });
      return true;
    });
  }

  async acquireLease(input: {
    ownerId: string;
    connectionId: string;
    workerId: string;
    now: Date;
    durationMs: number;
  }) {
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
            or(
              isNull(bmwConnections.leaseExpiresAt),
              lte(bmwConnections.leaseExpiresAt, input.now),
              eq(bmwConnections.leaseOwner, input.workerId)
            )
          )
        )
        .returning({
          generation: bmwConnections.leaseGeneration,
          expiresAt: bmwConnections.leaseExpiresAt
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
            gt(bmwConnections.leaseExpiresAt, input.now)
          )
        )
        .returning({ id: bmwConnections.id });
    });
    return Boolean(row);
  }

  async releaseLease(input: {
    ownerId: string;
    connectionId: string;
    workerId: string;
    generation: number;
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      return tx
        .update(bmwConnections)
        .set({
          leaseOwner: null,
          leaseExpiresAt: null,
          streamStatus: "stopped",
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

  async rotateTokens(input: {
    ownerId: string;
    connectionId: string;
    expectedTokenVersion: number;
    encryptedAccessToken: string;
    encryptedIdToken: string;
    encryptedRefreshToken?: string;
    accessTokenExpiresAt: Date;
    idTokenExpiresAt: Date;
    refreshTokenExpiresAt?: Date;
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const set: Partial<typeof bmwConnections.$inferInsert> = {
        encryptedAccessToken: input.encryptedAccessToken,
        encryptedIdToken: input.encryptedIdToken,
        accessTokenExpiresAt: input.accessTokenExpiresAt,
        idTokenExpiresAt: input.idTokenExpiresAt,
        tokenVersion: input.expectedTokenVersion + 1,
        updatedAt: new Date()
      };
      if (input.encryptedRefreshToken) set.encryptedRefreshToken = input.encryptedRefreshToken;
      if (input.refreshTokenExpiresAt) set.refreshTokenExpiresAt = input.refreshTokenExpiresAt;
      return tx
        .update(bmwConnections)
        .set(set)
        .where(
          and(
            eq(bmwConnections.ownerId, input.ownerId),
            eq(bmwConnections.id, input.connectionId),
            eq(bmwConnections.tokenVersion, input.expectedTokenVersion)
          )
        )
        .returning({ id: bmwConnections.id });
    });
    return Boolean(row);
  }

  async requireReauthorization(ownerId: string, connectionId: string, errorCode: string) {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .update(bmwConnections)
        .set({
          status: "reauthorization_required",
          streamStatus: "authorization_failed",
          lastErrorCode: errorCode,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: new Date()
        })
        .where(and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.id, connectionId)))
        .returning({ id: bmwConnections.id });
    });
    return Boolean(row);
  }

  async listReadyPersonalStreams() {
    return this.db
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
          eq(bmwConnections.status, "ready")
        )
      );
  }

  async claimNextSync(now = new Date()) {
    const result = await this.db.execute<{
      id: string;
      owner_id: string;
      connection_id: string;
      vehicle_id: string | null;
      kind: "initial_snapshot" | "manual_snapshot" | "reconcile" | "retention";
      attempt_count: number;
    }>(sql`
      with candidate as (
        select id
        from sync_runs
        where status = 'requested'
          and (next_attempt_at is null or next_attempt_at <= ${now})
        order by requested_at, id
        for update skip locked
        limit 1
      )
      update sync_runs
      set status = 'running', started_at = ${now}, attempt_count = attempt_count + 1
      where id in (select id from candidate)
       returning id, owner_id, connection_id, vehicle_id, kind, attempt_count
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
        .where(and(eq(bmwConnections.ownerId, ownerId), eq(bmwConnections.id, connectionId)))
        .limit(1);
    });
    return row ?? null;
  }

  async completeSync(input: {
    ownerId: string;
    runId: string;
    connectionId: string;
    status: "succeeded" | "failed" | "cancelled";
    errorCode?: string;
    completedAt?: Date;
  }): Promise<boolean> {
    const completedAt = input.completedAt ?? new Date();
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const completed = await tx
        .update(syncRuns)
        .set({ status: input.status, errorCode: input.errorCode, completedAt })
        .where(
          and(
            eq(syncRuns.ownerId, input.ownerId),
            eq(syncRuns.id, input.runId),
            eq(syncRuns.connectionId, input.connectionId),
            eq(syncRuns.status, "running")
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
  }): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const retried = await tx
        .update(syncRuns)
        .set({
          status: "requested",
          startedAt: null,
          completedAt: null,
          errorCode: input.errorCode,
          nextAttemptAt: input.nextAttemptAt
        })
        .where(
          and(
            eq(syncRuns.ownerId, input.ownerId),
            eq(syncRuns.id, input.runId),
            eq(syncRuns.connectionId, input.connectionId),
            eq(syncRuns.status, "running")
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
    measurements: readonly NormalizedTelemetryInput[];
    sanitizedRaw?: unknown;
  }): Promise<{ inserted: number; duplicates: number; conflicts: number }> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      const [vehicle] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(and(eq(vehicles.ownerId, input.ownerId), eq(vehicles.id, input.vehicleId)))
        .limit(1);
      if (!vehicle) throw new Error("Vehicle is unavailable in the worker scope.");
      if (input.connectionId && input.leaseGeneration !== undefined) {
        const [lease] = await tx
          .select({ id: bmwConnections.id })
          .from(bmwConnections)
          .where(
            and(
              eq(bmwConnections.ownerId, input.ownerId),
              eq(bmwConnections.id, input.connectionId),
              eq(bmwConnections.leaseGeneration, input.leaseGeneration),
              gt(bmwConnections.leaseExpiresAt, input.receivedAt)
            )
          )
          .limit(1);
        if (!lease) throw new Error("Stale BMW worker lease generation.");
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
      for (const measurement of input.measurements) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`${input.ownerId}:${input.vehicleId}:${measurement.descriptor}`}, 0))`
        );
        const [sameTime] = await tx
          .select({ dedupKey: telemetrySamples.dedupKey })
          .from(telemetrySamples)
          .where(
            and(
              eq(telemetrySamples.ownerId, input.ownerId),
              eq(telemetrySamples.vehicleId, input.vehicleId),
              eq(telemetrySamples.descriptor, measurement.descriptor),
              eq(telemetrySamples.measuredAt, measurement.measuredAt),
              eq(telemetrySamples.availability, "available")
            )
          )
          .orderBy(asc(telemetrySamples.createdAt), asc(telemetrySamples.id))
          .limit(1);
        const conflict =
          measurement.availability === "available" &&
          Boolean(sameTime && sameTime.dedupKey !== measurement.dedupKey);
        const [sample] = await tx
          .insert(telemetrySamples)
          .values({
            ownerId: input.ownerId,
            vehicleId: input.vehicleId,
            connectionId: input.connectionId,
            descriptor: measurement.descriptor,
            measuredAt: measurement.measuredAt,
            providerEnvelopeAt: measurement.providerEnvelopeAt,
            receivedAt: input.receivedAt,
            normalizedValue:
              measurement.normalizedValue === null ? null : String(measurement.normalizedValue),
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
            descriptor: measurement.descriptor,
            state: conflict ? "conflict" : measurement.availability,
            observedAt: measurement.measuredAt,
            lastValidAt:
              !conflict && measurement.availability === "available" ? measurement.measuredAt : null,
            reason: conflict ? "same_timestamp_conflict" : measurement.reason
          })
          .onConflictDoUpdate({
            target: [
              telemetryAvailability.ownerId,
              telemetryAvailability.vehicleId,
              telemetryAvailability.descriptor
            ],
            set: {
              state: conflict ? "conflict" : measurement.availability,
              observedAt: measurement.measuredAt,
              lastValidAt:
                !conflict && measurement.availability === "available"
                  ? measurement.measuredAt
                  : sql`${telemetryAvailability.lastValidAt}`,
              reason: conflict ? "same_timestamp_conflict" : measurement.reason,
              updatedAt: input.receivedAt
            },
            setWhere: sql`excluded.observed_at >= ${telemetryAvailability.observedAt}`
          });

        if (!conflict && measurement.availability === "available") {
          await tx
            .insert(telemetryLatest)
            .values({
              ownerId: input.ownerId,
              vehicleId: input.vehicleId,
              descriptor: measurement.descriptor,
              sampleId: sample.id,
              measuredAt: measurement.measuredAt,
              updatedAt: input.receivedAt
            })
            .onConflictDoUpdate({
              target: [
                telemetryLatest.ownerId,
                telemetryLatest.vehicleId,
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
      if (input.connectionId && inserted > 0) {
        const newest = input.measurements.reduce<Date | null>(
          (latest, measurement) =>
            !latest || measurement.measuredAt > latest ? measurement.measuredAt : latest,
          null
        );
        await tx
          .update(bmwConnections)
          .set({ lastMeasurementAt: newest, updatedAt: input.receivedAt })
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

  async latest(ownerId: string, vehicleId: string): Promise<LatestTelemetryRecord[]> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select({
          descriptor: telemetrySamples.descriptor,
          measuredAt: telemetrySamples.measuredAt,
          receivedAt: telemetrySamples.receivedAt,
          normalizedValue: telemetrySamples.normalizedValue,
          canonicalUnit: telemetrySamples.canonicalUnit,
          source: telemetrySamples.source
        })
        .from(telemetryLatest)
        .innerJoin(telemetrySamples, eq(telemetryLatest.sampleId, telemetrySamples.id))
        .where(and(eq(telemetryLatest.ownerId, ownerId), eq(telemetryLatest.vehicleId, vehicleId)))
        .then((rows) =>
          rows.filter((row): row is LatestTelemetryRecord => row.normalizedValue !== null)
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
      .select({ id: odometerReadings.id })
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
      Boolean(sameTimestamp) ||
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
