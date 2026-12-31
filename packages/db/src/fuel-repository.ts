import { randomUUID } from "node:crypto";

import { and, asc, count, desc, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import {
  bmwDataState,
  gradeAllowed,
  localCalendarDate,
  recordChanged,
  refuelExpenseDescription,
  refuelGradeOptions,
  stationLocationKey,
  type FuelErrorCode,
  type FuelRepositoryPort,
  type FuelResult,
  type FuelStationRecord,
  type FuelStationUsage,
  type OverviewLinkRecord,
  type RefuelCreateInput,
  type RefuelCreated,
  type RefuelFields,
  type RefuelOdometerOutcome,
  type RefuelStationInput,
  type RefuelWithStation,
  type StationRenameInput
} from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import { readBmwLink } from "./overview-repository";
import { lockOdometer, recordManualReading } from "./repositories";
import { auditRecords, expenses, fuelStations, refuels, vehicles } from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];
type Failure = { ok: false; error: FuelErrorCode };

class ResultAbort extends Error {
  constructor(readonly result: Failure) {
    super("Fuel transaction aborted with a domain result.");
  }
}

function fail(error: FuelErrorCode): Failure {
  return { ok: false, error };
}

function databaseErrorDetails(error: unknown): { code?: string; constraint?: string } {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
    if (typeof current === "object" && "code" in current && typeof current.code === "string")
      return {
        code: current.code,
        ...("constraint" in current && typeof current.constraint === "string"
          ? { constraint: current.constraint }
          : {})
      };
    current = typeof current === "object" && "cause" in current ? current.cause : undefined;
  }
  return {};
}

async function ownerContext(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

async function advisoryLock(tx: Transaction, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

async function audit(
  tx: Transaction,
  input: {
    ownerId: string;
    vehicleId: string | null;
    action: string;
    entityType: string;
    entityId: string;
    safeSummary: string;
  }
): Promise<void> {
  // Safe summaries only: chains, grades and counts, never station locations or amounts.
  await tx.insert(auditRecords).values({ ...input, actorUserId: input.ownerId });
}

type StationRow = typeof fuelStations.$inferSelect;
type RefuelRow = typeof refuels.$inferSelect;

function toStation(row: StationRow): FuelStationRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    chain: row.chain,
    location: row.location,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function toRefuel(row: RefuelRow, station: StationRow): RefuelWithStation {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    stationId: row.stationId,
    refuelledAt: row.refuelledAt,
    grade: row.grade,
    litres: Number(row.litres),
    totalCents: row.totalCents,
    expenseId: row.expenseId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    station: toStation(station)
  };
}

function odometerOutcome({
  reading,
  created
}: Awaited<ReturnType<typeof recordManualReading>>): RefuelOdometerOutcome {
  if (reading.reviewStatus === "rejected") return "rejected";
  if (!created) return "duplicate";
  return reading.reviewStatus === "needs_review" ? "needs_review" : "recorded";
}

/** The locking key of a station name, shared by implicit creation and renaming. */
function stationLockKey(ownerId: string, chain: string, location: string): string {
  return `${ownerId}:fuel-station:${chain}:${stationLocationKey(location)}`;
}

/**
 * Owner-scoped refuel and station persistence. Each method runs in one transaction with the
 * transaction-local RLS owner context and explicit owner (and vehicle) predicates, so a guessed or
 * foreign identifier behaves exactly like a nonexistent one. A refuel and its `fuel` expense are
 * always written together.
 */
export class FuelRepository implements FuelRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async inTransaction<T>(
    ownerId: string,
    work: (tx: Transaction) => Promise<FuelResult<T>>
  ): Promise<FuelResult<T>> {
    try {
      return await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        const result = await work(tx);
        // Roll back on a domain failure so no partial write survives.
        if (!result.ok) throw new ResultAbort(result);
        return result;
      });
    } catch (error) {
      if (error instanceof ResultAbort) return error.result;
      const details = databaseErrorDetails(error);
      if (details.code === "23505" && details.constraint === "refuels_owner_idempotency_unique")
        return fail("idempotency_conflict");
      if (
        details.code === "23505" &&
        details.constraint === "fuel_stations_owner_chain_location_unique"
      )
        return fail("station_exists");
      if (details.code === "23503" && details.constraint === "refuels_owner_station_fk")
        return fail("invalid_station");
      throw error;
    }
  }

  /** Share-locks the owner's active vehicle and checks the grade against its fuel type. */
  private async lockVehicleForGrade(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    grade: RefuelFields["grade"]
  ): Promise<Failure | null> {
    const [vehicle] = await tx
      .select({ fuelType: vehicles.fuelType, preferredFuelGrade: vehicles.preferredFuelGrade })
      .from(vehicles)
      .where(
        and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId), isNull(vehicles.archivedAt))
      )
      .for("share")
      .limit(1);
    if (!vehicle) return fail("not_found");
    const options = refuelGradeOptions(vehicle.fuelType, vehicle.preferredFuelGrade);
    if (!options.supported) return fail("refuels_unsupported");
    return gradeAllowed(options, grade) ? null : fail("invalid_grade");
  }

  /** The owner's existing station, or the station with this chain and location (created once). */
  private async resolveStation(
    tx: Transaction,
    ownerId: string,
    input: RefuelStationInput
  ): Promise<StationRow | Failure> {
    if (input.kind === "existing") {
      const [row] = await tx
        .select()
        .from(fuelStations)
        .where(and(eq(fuelStations.ownerId, ownerId), eq(fuelStations.id, input.stationId)))
        .for("share")
        .limit(1);
      return row ?? fail("invalid_station");
    }
    await advisoryLock(tx, stationLockKey(ownerId, input.chain, input.location));
    const [found] = await tx
      .select()
      .from(fuelStations)
      .where(
        and(
          eq(fuelStations.ownerId, ownerId),
          eq(fuelStations.chain, input.chain),
          sql`lower(${fuelStations.location}) = lower(${input.location})`
        )
      )
      .for("share")
      .limit(1);
    if (found) return found;
    const [created] = await tx
      .insert(fuelStations)
      .values({ ownerId, chain: input.chain, location: input.location })
      .returning();
    if (!created) throw new Error("Fuel station insert did not return a row.");
    await audit(tx, {
      ownerId,
      vehicleId: null,
      action: "fuel_station.created",
      entityType: "fuel_station",
      entityId: created.id,
      safeSummary: `Owner added a ${input.chain.replaceAll("_", " ")} fuel station.`
    });
    return created;
  }

  private async refuelWithStation(
    tx: Transaction,
    ownerId: string,
    where: SQL
  ): Promise<RefuelWithStation | null> {
    const [row] = await tx
      .select({ refuel: refuels, station: fuelStations })
      .from(refuels)
      .innerJoin(
        fuelStations,
        and(eq(fuelStations.ownerId, refuels.ownerId), eq(fuelStations.id, refuels.stationId))
      )
      .where(and(eq(refuels.ownerId, ownerId), where))
      .limit(1);
    return row ? toRefuel(row.refuel, row.station) : null;
  }

  async bmwLink(ownerId: string, vehicleId: string): Promise<OverviewLinkRecord | null> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return readBmwLink(tx, ownerId, vehicleId);
    });
  }

  async listStations(ownerId: string): Promise<FuelStationUsage[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const rows = await tx
        .select({
          station: fuelStations,
          refuelCount: count(refuels.id),
          lastRefuelledAt: sql<Date | null>`max(${refuels.refuelledAt})`.mapWith(
            refuels.refuelledAt
          )
        })
        .from(fuelStations)
        .leftJoin(
          refuels,
          and(eq(refuels.ownerId, fuelStations.ownerId), eq(refuels.stationId, fuelStations.id))
        )
        .where(eq(fuelStations.ownerId, ownerId))
        .groupBy(fuelStations.id)
        .orderBy(asc(fuelStations.chain), asc(sql`lower(${fuelStations.location})`));
      return rows.map((row) => ({
        station: toStation(row.station),
        refuelCount: row.refuelCount,
        lastRefuelledAt: row.lastRefuelledAt ?? null
      }));
    });
  }

  async listRefuels(ownerId: string, vehicleId: string): Promise<RefuelWithStation[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const rows = await tx
        .select({ refuel: refuels, station: fuelStations })
        .from(refuels)
        .innerJoin(
          fuelStations,
          and(eq(fuelStations.ownerId, refuels.ownerId), eq(fuelStations.id, refuels.stationId))
        )
        .where(and(eq(refuels.ownerId, ownerId), eq(refuels.vehicleId, vehicleId)))
        .orderBy(desc(refuels.refuelledAt), desc(refuels.id));
      return rows.map((row) => toRefuel(row.refuel, row.station));
    });
  }

  /**
   * One transaction for the refuel, its expense and the odometer reading (M12i). The locks are
   * taken in the order of `recordManualReading`: idempotency key, odometer (only with a reading),
   * vehicle, station.
   */
  async createRefuel(
    ownerId: string,
    vehicleId: string,
    input: RefuelCreateInput
  ): Promise<FuelResult<RefuelCreated<RefuelWithStation>>> {
    return this.inTransaction<RefuelCreated<RefuelWithStation>>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select({ id: refuels.id, vehicleId: refuels.vehicleId })
        .from(refuels)
        .where(and(eq(refuels.ownerId, ownerId), eq(refuels.idempotencyKey, input.idempotencyKey)))
        .limit(1);
      if (replay) {
        if (replay.vehicleId !== vehicleId) return fail("idempotency_conflict");
        const record = await this.refuelWithStation(tx, ownerId, eq(refuels.id, replay.id));
        if (!record) throw new Error("Replayed refuel disappeared inside its transaction.");
        return { ok: true, value: { record, created: false, odometer: null } };
      }
      const { odometer } = input;
      if (odometer) await lockOdometer(tx, { ownerId, vehicleId });
      const gradeFailure = await this.lockVehicleForGrade(tx, ownerId, vehicleId, input.grade);
      if (gradeFailure) return gradeFailure;
      // The car may have been connected while the form was open.
      if (odometer && bmwDataState(await readBmwLink(tx, ownerId, vehicleId)).receivesData)
        return fail("odometer_from_bmw");
      const station = await this.resolveStation(tx, ownerId, input.station);
      if ("ok" in station) return station;
      const [expense] = await tx
        .insert(expenses)
        .values({
          ownerId,
          vehicleId,
          occurredOn: localCalendarDate(input.refuelledAt),
          category: "fuel",
          amountCents: input.totalCents,
          amountPrecision: "exact",
          description: refuelExpenseDescription(station, input.grade, input.litres),
          source: "app",
          // The expense's own key; replays are recognised by the refuel's key.
          idempotencyKey: randomUUID()
        })
        .returning({ id: expenses.id });
      if (!expense) throw new Error("Refuel expense insert did not return a row.");
      const [row] = await tx
        .insert(refuels)
        .values({
          ownerId,
          vehicleId,
          stationId: station.id,
          refuelledAt: input.refuelledAt,
          grade: input.grade,
          litres: input.litres.toFixed(2),
          totalCents: input.totalCents,
          expenseId: expense.id,
          idempotencyKey: input.idempotencyKey
        })
        .returning();
      if (!row) throw new Error("Refuel insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "refuel.created",
        entityType: "refuel",
        entityId: row.id,
        safeSummary: `Owner recorded a ${input.grade === "diesel" ? "diesel" : input.grade} refuel at a ${station.chain.replaceAll("_", " ")} station with its fuel expense.`
      });
      const reading = odometer
        ? await recordManualReading(tx, {
            ownerId,
            vehicleId,
            km: odometer.km,
            measuredAt: input.refuelledAt,
            confirmJump: odometer.confirmJump
          })
        : null;
      return {
        ok: true,
        value: {
          record: toRefuel(row, station),
          created: true,
          odometer: reading ? odometerOutcome(reading) : null
        }
      };
    });
  }

  async updateRefuel(
    ownerId: string,
    vehicleId: string,
    refuelId: string,
    input: RefuelFields,
    expectedUpdatedAt?: Date
  ): Promise<FuelResult<RefuelWithStation>> {
    return this.inTransaction(ownerId, async (tx) => {
      const gradeFailure = await this.lockVehicleForGrade(tx, ownerId, vehicleId, input.grade);
      if (gradeFailure) return gradeFailure;
      const thisRefuel = and(
        eq(refuels.ownerId, ownerId),
        eq(refuels.vehicleId, vehicleId),
        eq(refuels.id, refuelId)
      );
      const [found] = await tx.select({ id: refuels.id }).from(refuels).where(thisRefuel).limit(1);
      if (!found) return fail("not_found");
      // The station before the refuel, as a rename locks them (M12h): the other order deadlocks.
      const station = await this.resolveStation(tx, ownerId, input.station);
      if ("ok" in station) return station;
      const [existing] = await tx.select().from(refuels).where(thisRefuel).for("update").limit(1);
      if (!existing) return fail("not_found");
      if (recordChanged(existing, expectedUpdatedAt)) return fail("record_changed");
      const now = new Date();
      const [row] = await tx
        .update(refuels)
        .set({
          stationId: station.id,
          refuelledAt: input.refuelledAt,
          grade: input.grade,
          litres: input.litres.toFixed(2),
          totalCents: input.totalCents,
          updatedAt: now
        })
        .where(and(eq(refuels.ownerId, ownerId), eq(refuels.id, refuelId)))
        .returning();
      if (!row) throw new Error("Refuel update did not return a row.");
      const synced = await tx
        .update(expenses)
        .set({
          amountCents: input.totalCents,
          occurredOn: localCalendarDate(input.refuelledAt),
          description: refuelExpenseDescription(station, input.grade, input.litres),
          updatedAt: now
        })
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.id, existing.expenseId)
          )
        )
        .returning({ id: expenses.id });
      if (synced.length !== 1) throw new Error("Refuel expense is missing.");
      const changes = [
        existing.stationId !== station.id ? "station" : null,
        existing.refuelledAt.getTime() !== input.refuelledAt.getTime() ? "time" : null,
        existing.grade !== input.grade ? "grade" : null,
        Number(existing.litres) !== input.litres ? "litres" : null,
        existing.totalCents !== input.totalCents ? "total" : null
      ].filter((change): change is string => change !== null);
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "refuel.updated",
        entityType: "refuel",
        entityId: refuelId,
        safeSummary: `Owner edited a refuel and its fuel expense (${changes.length ? changes.join(", ") : "no changes"}).`
      });
      return { ok: true, value: toRefuel(row, station) };
    });
  }

  async deleteRefuel(
    ownerId: string,
    vehicleId: string,
    refuelId: string
  ): Promise<FuelResult<true>> {
    return this.inTransaction(ownerId, async (tx) => {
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
        .for("share")
        .limit(1);
      if (!vehicle) return fail("not_found");
      const [deleted] = await tx
        .delete(refuels)
        .where(
          and(
            eq(refuels.ownerId, ownerId),
            eq(refuels.vehicleId, vehicleId),
            eq(refuels.id, refuelId)
          )
        )
        .returning({ expenseId: refuels.expenseId });
      if (!deleted) return fail("not_found");
      const removed = await tx
        .delete(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.id, deleted.expenseId)
          )
        )
        .returning({ id: expenses.id });
      if (removed.length !== 1) throw new Error("Refuel expense is missing.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "refuel.deleted",
        entityType: "refuel",
        entityId: refuelId,
        safeSummary: "Owner deleted a refuel and its fuel expense."
      });
      return { ok: true, value: true };
    });
  }

  async renameStation(
    ownerId: string,
    stationId: string,
    input: StationRenameInput
  ): Promise<FuelResult<FuelStationRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      await advisoryLock(tx, stationLockKey(ownerId, input.chain, input.location));
      const [existing] = await tx
        .select()
        .from(fuelStations)
        .where(and(eq(fuelStations.ownerId, ownerId), eq(fuelStations.id, stationId)))
        .for("update")
        .limit(1);
      if (!existing) return fail("not_found");
      const [collision] = await tx
        .select({ id: fuelStations.id })
        .from(fuelStations)
        .where(
          and(
            eq(fuelStations.ownerId, ownerId),
            eq(fuelStations.chain, input.chain),
            sql`lower(${fuelStations.location}) = lower(${input.location})`,
            ne(fuelStations.id, stationId)
          )
        )
        .limit(1);
      if (collision) return fail("station_exists");
      const now = new Date();
      const [row] = await tx
        .update(fuelStations)
        .set({ chain: input.chain, location: input.location, updatedAt: now })
        .where(and(eq(fuelStations.ownerId, ownerId), eq(fuelStations.id, stationId)))
        .returning();
      if (!row) throw new Error("Fuel station update did not return a row.");
      // The rename applies everywhere: every refuel's expense description follows it.
      const affected = await tx
        .update(refuels)
        .set({ updatedAt: now })
        .where(and(eq(refuels.ownerId, ownerId), eq(refuels.stationId, stationId)))
        .returning({
          vehicleId: refuels.vehicleId,
          expenseId: refuels.expenseId,
          grade: refuels.grade,
          litres: refuels.litres
        });
      for (const refuel of affected)
        await tx
          .update(expenses)
          .set({
            description: refuelExpenseDescription(row, refuel.grade, Number(refuel.litres)),
            updatedAt: now
          })
          .where(
            and(
              eq(expenses.ownerId, ownerId),
              eq(expenses.vehicleId, refuel.vehicleId),
              eq(expenses.id, refuel.expenseId)
            )
          );
      await audit(tx, {
        ownerId,
        vehicleId: null,
        action: "fuel_station.renamed",
        entityType: "fuel_station",
        entityId: stationId,
        safeSummary: `Owner renamed a fuel station${existing.chain !== input.chain ? " and changed its chain" : ""}; ${affected.length} refuel expense description${affected.length === 1 ? "" : "s"} updated.`
      });
      return { ok: true, value: toStation(row) };
    });
  }
}
