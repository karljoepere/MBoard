import { and, asc, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import type {
  ArchivedVehicleSummary,
  VehicleDeletionErrorCode,
  VehicleDeletionRepositoryPort,
  VehicleDeletionResult
} from "@mboard/domain";

import migrationJournal from "../migrations/meta/_journal.json";
import { accessStatus, everAdmitted, type AccessStatus } from "./access-repository";
import { lockOwnerAttachments } from "./attachment-repository";
import type { MBoardDatabase } from "./client";
import { lockFactory } from "./factory-repository";
import { lockOwnerGallery } from "./gallery-repository";
import {
  attachments,
  auditRecords,
  bmwAuthorizationAttempts,
  bmwVehicleLinks,
  expenses,
  factoryAttachments,
  galleryPhotos,
  modifications,
  odometerReadings,
  refuels,
  serviceEvents,
  sessions,
  syncRuns,
  telemetryAvailability,
  telemetryLatest,
  telemetrySamples,
  tireSets,
  users,
  vehicles
} from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];

async function ownerContext(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

async function advisoryLock(tx: Transaction, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

function databaseErrorCode(error: unknown): string | undefined {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
    if (typeof current === "object" && "code" in current && typeof current.code === "string")
      return current.code;
    current = typeof current === "object" && "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

/** The refusals `delete_archived_vehicle` raises itself (the last line of defence). */
const FUNCTION_REFUSALS: Record<string, VehicleDeletionErrorCode> = {
  MB404: "not_found",
  MB409: "vehicle_not_archived",
  MB423: "vehicle_bmw_linked"
};

class DeletionRefused extends Error {
  constructor(readonly code: VehicleDeletionErrorCode) {
    super("The vehicle deletion was refused.");
  }
}

/** Milestone 11a: archived vehicles and their permanent deletion (ADR-024). */
export class VehicleDeletionRepository implements VehicleDeletionRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  async archivedVehicles(ownerId: string): Promise<ArchivedVehicleSummary[]> {
    return this.db.transaction(
      async (tx) => {
        await ownerContext(tx, ownerId);
        const rows = await tx
          .select({
            id: vehicles.id,
            model: vehicles.model,
            vin: vehicles.vin,
            archivedAt: vehicles.archivedAt
          })
          .from(vehicles)
          .where(and(eq(vehicles.ownerId, ownerId), isNotNull(vehicles.archivedAt)))
          .orderBy(desc(vehicles.archivedAt), asc(vehicles.id));
        const summaries: ArchivedVehicleSummary[] = [];
        for (const row of rows) {
          if (!row.archivedAt) continue;
          const count = async (
            table:
              | typeof serviceEvents
              | typeof refuels
              | typeof tireSets
              | typeof modifications
              | typeof attachments
              | typeof galleryPhotos
              | typeof odometerReadings
              | typeof bmwVehicleLinks
              | typeof telemetryLatest
              | typeof telemetrySamples
              | typeof telemetryAvailability
              | typeof syncRuns
          ): Promise<number> => {
            const [result] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(table)
              .where(and(eq(table.ownerId, ownerId), eq(table.vehicleId, row.id)));
            return result?.count ?? 0;
          };
          const [money] = await tx
            .select({
              count: sql<number>`count(*)::int`,
              total: sql<string>`coalesce(sum(${expenses.amountCents}), 0)::text`,
              unknown: sql<number>`(count(*) filter (where ${expenses.amountCents} is null))::int`
            })
            .from(expenses)
            .where(and(eq(expenses.ownerId, ownerId), eq(expenses.vehicleId, row.id)));
          const [image] = await tx
            .select({
              attachmentId: factoryAttachments.attachmentId,
              source: factoryAttachments.imageSource
            })
            .from(factoryAttachments)
            .where(
              and(
                eq(factoryAttachments.ownerId, ownerId),
                eq(factoryAttachments.vehicleId, row.id),
                eq(factoryAttachments.role, "vehicle_image")
              )
            )
            .limit(1);
          const [attempt] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(bmwAuthorizationAttempts)
            .where(
              and(
                eq(bmwAuthorizationAttempts.ownerId, ownerId),
                eq(bmwAuthorizationAttempts.intendedVehicleId, row.id)
              )
            );
          // Raw telemetry is not readable by the web role; the database function checks it too.
          const bmwRows =
            (attempt?.count ?? 0) +
            (await count(bmwVehicleLinks)) +
            (await count(telemetryLatest)) +
            (await count(telemetrySamples)) +
            (await count(telemetryAvailability)) +
            (await count(syncRuns));
          summaries.push({
            id: row.id,
            model: row.model,
            vin: row.vin,
            archivedAt: row.archivedAt,
            image: image
              ? {
                  attachmentId: image.attachmentId,
                  source: image.source === "owner" ? "owner" : "cardata_archive"
                }
              : null,
            bmwLinked: bmwRows > 0,
            counts: {
              serviceEvents: await count(serviceEvents),
              expenses: money?.count ?? 0,
              expenseTotalCents: Number(money?.total ?? 0),
              expensesWithUnknownAmount: money?.unknown ?? 0,
              refuels: await count(refuels),
              tireSets: await count(tireSets),
              modifications: await count(modifications),
              documents: await count(attachments),
              galleryPhotos: await count(galleryPhotos),
              odometerReadings: await count(odometerReadings)
            }
          });
        }
        return summaries;
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  /**
   * Lock order (never deadlocks with an archive, upload, import or gallery write): the owner, the
   * vehicle's identity, the vehicle row, then the factory, attachment and gallery locks.
   */
  async deleteArchived(
    ownerId: string,
    vehicleId: string,
    confirm: (model: string) => boolean
  ): Promise<VehicleDeletionResult<{ storageKeys: string[] }>> {
    try {
      const storageKeys = await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        await advisoryLock(tx, ownerId);
        await advisoryLock(tx, `${ownerId}:${vehicleId}:identity`);
        const [vehicle] = await tx
          .select({ model: vehicles.model, archivedAt: vehicles.archivedAt })
          .from(vehicles)
          .where(and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId)))
          .for("update")
          .limit(1);
        if (!vehicle) throw new DeletionRefused("not_found");
        if (!vehicle.archivedAt) throw new DeletionRefused("vehicle_not_archived");
        if (!confirm(vehicle.model)) throw new DeletionRefused("confirmation_mismatch");
        await lockFactory(tx, ownerId, vehicleId);
        await lockOwnerAttachments(tx, ownerId);
        await lockOwnerGallery(tx, ownerId);
        const result = await tx.execute<{
          outcome: { storageKeys: string[]; deleted: Record<string, number> };
        }>(sql`select public.delete_archived_vehicle(${vehicleId}::uuid) as outcome`);
        const outcome = result.rows[0]?.outcome;
        if (!outcome) throw new Error("The vehicle deletion returned no outcome.");
        // Counts only: never the model, VIN, names or any free text.
        await tx.insert(auditRecords).values({
          ownerId,
          actorUserId: ownerId,
          vehicleId,
          action: "vehicle.deleted",
          entityType: "vehicle",
          entityId: vehicleId,
          safeSummary: `Owner permanently deleted an archived vehicle (${Object.entries(
            outcome.deleted
          )
            .map(([name, count]) => `${name}: ${count}`)
            .sort()
            .join(", ")}; files: ${outcome.storageKeys.length}).`
        });
        return outcome.storageKeys;
      });
      return { ok: true, value: { storageKeys } };
    } catch (error) {
      if (error instanceof DeletionRefused) return { ok: false, error: error.code };
      const refusal = FUNCTION_REFUSALS[databaseErrorCode(error) ?? ""];
      if (refusal) return { ok: false, error: refusal };
      throw error;
    }
  }
}

export type AdministrationUser = {
  id: string;
  email: string;
  role: "member" | "administrator";
  access: AccessStatus;
  joinedAt: Date;
  /** The newest session that has not expired; `null` when there is none. */
  lastSignInAt: Date | null;
  documentBytes: number;
  galleryBytes: number;
};

/** The tag of the migration with this journal timestamp, or `null` for an unknown one. */
export function migrationTag(appliedAt: number | null): string | null {
  return migrationJournal.entries.find(({ when }) => when === appliedAt)?.tag ?? null;
}

export async function latestMigrationTag(
  executor: Pick<MBoardDatabase, "execute">
): Promise<string | null> {
  const result = await executor.execute<{ latest: string | null }>(
    sql`select public.latest_applied_migration()::text as latest`
  );
  const latest = result.rows[0]?.latest ?? null;
  return migrationTag(latest === null ? null : Number(latest));
}

/**
 * Milestone 11a: operational metadata for administrators (accounts and storage sums). Callers
 * MUST have verified an administrator; nothing here reads a vehicle, record or file name.
 */
export class AdministrationRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async users(now = new Date()): Promise<AdministrationUser[]> {
    return this.db.transaction(async (tx) => {
      const accounts = await tx
        .select({
          id: users.id,
          email: users.email,
          role: users.role,
          admitted: users.applicationAccessEnabled,
          everAdmitted,
          joinedAt: users.createdAt,
          lastSignInAt: sql<string | null>`max(${sessions.createdAt})`
        })
        .from(users)
        .leftJoin(sessions, and(eq(sessions.userId, users.id), gt(sessions.expiresAt, now)))
        .groupBy(users.id)
        .orderBy(asc(users.createdAt), asc(users.id));
      const usage = await tx.execute<{
        owner_id: string;
        document_bytes: string;
        gallery_bytes: string;
      }>(
        sql`select owner_id, document_bytes::text, gallery_bytes::text from public.storage_usage_by_owner()`
      );
      const byOwner = new Map(usage.rows.map((row) => [row.owner_id, row]));
      return accounts.map(({ admitted, everAdmitted: known, ...account }) => ({
        ...account,
        access: accessStatus({ admitted, everAdmitted: known }),
        lastSignInAt: account.lastSignInAt === null ? null : new Date(account.lastSignInAt),
        documentBytes: Number(byOwner.get(account.id)?.document_bytes ?? 0),
        galleryBytes: Number(byOwner.get(account.id)?.gallery_bytes ?? 0)
      }));
    });
  }

  /** The newest applied migration's name; a failure means the database is not reachable. */
  latestMigration(): Promise<string | null> {
    return latestMigrationTag(this.db);
  }
}

/** Milestone 11a: account events that happen outside a repository transaction. */
export class AccountAuditRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async record(ownerId: string, action: string, summary: string): Promise<void> {
    await this.db.insert(auditRecords).values({
      ownerId,
      actorUserId: ownerId,
      action,
      entityType: "user",
      entityId: ownerId,
      safeSummary: summary
    });
  }
}
