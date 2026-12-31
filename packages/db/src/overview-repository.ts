import { and, eq, inArray, max, sql } from "drizzle-orm";
import type {
  OverviewLinkRecord,
  OverviewReadPort,
  OverviewReadSnapshot,
  OverviewTelemetryRecord,
  OverviewTelemetryValue,
  ProviderMode
} from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import {
  bmwConnections,
  bmwVehicleLinks,
  telemetryAvailability,
  telemetryLatest,
  telemetrySamples
} from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];

/** A vehicle's BMW link and its connection, enabled or not; the owner context must be set. */
export async function readBmwLink(
  tx: Transaction,
  ownerId: string,
  vehicleId: string
): Promise<OverviewLinkRecord | null> {
  const [row] = await tx
    .select({
      providerMode: bmwVehicleLinks.providerMode,
      linkEnabled: bmwVehicleLinks.enabled,
      linkUpdatedAt: bmwVehicleLinks.updatedAt,
      connectionStatus: bmwConnections.status,
      streamStatus: bmwConnections.streamStatus,
      // The worker streams the connection's first link only (one car per connection, ADR-030).
      streamed: sql<boolean>`not exists (
        select 1 from bmw_vehicle_links as earlier
        where earlier.owner_id = ${bmwVehicleLinks.ownerId}
          and earlier.connection_id = ${bmwVehicleLinks.connectionId}
          and earlier.enabled
          and (earlier.created_at, earlier.id) < (${bmwVehicleLinks.createdAt}, ${bmwVehicleLinks.id})
      )`,
      leaseActive: sql<boolean>`coalesce(${bmwConnections.leaseExpiresAt} > now(), false)`,
      disconnectedAt: bmwConnections.disconnectedAt
    })
    .from(bmwVehicleLinks)
    .innerJoin(
      bmwConnections,
      and(
        eq(bmwConnections.ownerId, bmwVehicleLinks.ownerId),
        eq(bmwConnections.id, bmwVehicleLinks.connectionId),
        eq(bmwConnections.providerMode, bmwVehicleLinks.providerMode)
      )
    )
    .where(and(eq(bmwVehicleLinks.ownerId, ownerId), eq(bmwVehicleLinks.vehicleId, vehicleId)))
    .limit(1);
  if (!row) return null;
  // New data through either path (M12b follow-up): the REST time alone never moves with the
  // stream. Only the link's provider mode counts, so mock data never dates a personal link.
  const [received] = await tx
    .select({ at: max(telemetryLatest.updatedAt) })
    .from(telemetryLatest)
    .where(
      and(
        eq(telemetryLatest.ownerId, ownerId),
        eq(telemetryLatest.vehicleId, vehicleId),
        eq(telemetryLatest.providerMode, row.providerMode)
      )
    );
  const historicalSince =
    row.connectionStatus === "disconnected"
      ? (row.disconnectedAt ?? row.linkUpdatedAt)
      : row.linkEnabled
        ? null
        : row.linkUpdatedAt;
  return {
    providerMode: row.providerMode,
    linkEnabled: row.linkEnabled,
    connectionStatus: row.connectionStatus,
    streamStatus: row.streamStatus,
    leaseActive: row.leaseActive === true,
    streamed: row.streamed === true,
    lastDataReceivedAt: received?.at ?? null,
    historicalSince
  };
}

/**
 * Owner-scoped Overview reads. Every query sets the transaction-local RLS owner context and also
 * filters by owner explicitly; the retained link row (enabled or not) selects one provider-mode
 * telemetry partition, so mock and personal measurements are never mixed.
 */
export class OverviewReadRepository implements OverviewReadPort {
  constructor(private readonly db: MBoardDatabase) {}

  async link(ownerId: string, vehicleId: string): Promise<OverviewLinkRecord | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return readBmwLink(tx, ownerId, vehicleId);
    });
  }

  async read(
    ownerId: string,
    vehicleId: string,
    descriptors: readonly string[]
  ): Promise<OverviewReadSnapshot> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      const link = await readBmwLink(tx, ownerId, vehicleId);
      if (!link) return { link: null, telemetry: [] };
      return {
        link,
        telemetry: await this.telemetryIn(tx, ownerId, vehicleId, link.providerMode, descriptors)
      };
    });
  }

  /** Reads one explicit provider-mode partition; used by the read model and partition tests. */
  async telemetry(
    ownerId: string,
    vehicleId: string,
    providerMode: ProviderMode,
    descriptors: readonly string[]
  ): Promise<OverviewTelemetryRecord[]> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return this.telemetryIn(tx, ownerId, vehicleId, providerMode, descriptors);
    });
  }

  private async telemetryIn(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    providerMode: ProviderMode,
    descriptors: readonly string[]
  ): Promise<OverviewTelemetryRecord[]> {
    if (descriptors.length === 0) return [];
    const wanted = [...descriptors];
    const latestRows = await tx
      .select({
        descriptor: telemetryLatest.descriptor,
        measuredAt: telemetryLatest.measuredAt,
        normalizedValue: telemetrySamples.normalizedValue,
        normalizedStatusCode: telemetrySamples.normalizedStatusCode,
        canonicalUnit: telemetrySamples.canonicalUnit,
        source: telemetrySamples.source,
        disputed: sql<boolean>`exists (
          select 1 from telemetry_samples as disputed_sample
          where disputed_sample.owner_id = ${telemetryLatest.ownerId}
            and disputed_sample.vehicle_id = ${telemetryLatest.vehicleId}
            and disputed_sample.provider_mode = ${telemetryLatest.providerMode}
            and disputed_sample.descriptor = ${telemetryLatest.descriptor}
            and disputed_sample.measured_at = ${telemetryLatest.measuredAt}
            and disputed_sample.availability = 'conflict'
        )`
      })
      .from(telemetryLatest)
      .innerJoin(
        telemetrySamples,
        and(
          eq(telemetrySamples.id, telemetryLatest.sampleId),
          eq(telemetrySamples.ownerId, telemetryLatest.ownerId),
          eq(telemetrySamples.vehicleId, telemetryLatest.vehicleId),
          eq(telemetrySamples.providerMode, telemetryLatest.providerMode),
          eq(telemetrySamples.availability, "available")
        )
      )
      .where(
        and(
          eq(telemetryLatest.ownerId, ownerId),
          eq(telemetryLatest.vehicleId, vehicleId),
          eq(telemetryLatest.providerMode, providerMode),
          inArray(telemetryLatest.descriptor, wanted)
        )
      );
    const availabilityRows = await tx
      .select({
        descriptor: telemetryAvailability.descriptor,
        state: telemetryAvailability.state,
        observedAt: telemetryAvailability.observedAt,
        sourceMeasuredAt: telemetryAvailability.sourceMeasuredAt
      })
      .from(telemetryAvailability)
      .where(
        and(
          eq(telemetryAvailability.ownerId, ownerId),
          eq(telemetryAvailability.vehicleId, vehicleId),
          eq(telemetryAvailability.providerMode, providerMode),
          inArray(telemetryAvailability.descriptor, wanted)
        )
      );
    const records = new Map<string, OverviewTelemetryRecord>();
    const recordFor = (descriptor: string) => {
      const existing = records.get(descriptor);
      if (existing) return existing;
      const created: OverviewTelemetryRecord = { descriptor, latest: null, availability: null };
      records.set(descriptor, created);
      return created;
    };
    for (const row of latestRows) {
      const value: OverviewTelemetryValue =
        row.normalizedValue !== null
          ? { kind: "numeric", value: Number(row.normalizedValue) }
          : row.normalizedStatusCode !== null
            ? { kind: "status", code: row.normalizedStatusCode }
            : { kind: "structured" };
      recordFor(row.descriptor).latest = {
        value,
        canonicalUnit: row.canonicalUnit,
        measuredAt: row.measuredAt,
        source: row.source,
        disputed: row.disputed === true
      };
    }
    for (const row of availabilityRows) {
      recordFor(row.descriptor).availability = {
        state: row.state,
        observedAt: row.observedAt,
        sourceMeasuredAt: row.sourceMeasuredAt
      };
    }
    return [...records.values()];
  }
}
