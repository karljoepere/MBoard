import { and, asc, count, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import {
  earliestDay,
  periodPlacementError,
  switchWheels,
  tireSetName,
  type ChangeWheelsInput,
  type ExpenseRecord,
  type FittingCostInput,
  type PastPeriodInput,
  type PeriodBoundary,
  type PeriodCandidate,
  type PeriodFields,
  type SwapPoint,
  type SwitchInput,
  type SwitchOutcome,
  type TireCreated,
  type TireErrorCode,
  recordChanged,
  type TireErrorDetail,
  type TireRepositoryPort,
  type TireResult,
  type TireSetCreateInput,
  type TireSetCreateOutcome,
  type TireSetRecord,
  type TireSetArchiveOptions,
  type TireSetArchiveOutcome,
  type TireSetUnarchiveOutcome,
  type TireSetUpdateInput,
  type TireUsagePeriodRecord,
  type WheelSetCreateInput,
  type WheelSetFields,
  type WheelSetRecord
} from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import { toExpenseRecord } from "./maintenance-repository";
import {
  auditRecords,
  expenses,
  tireSetAttachments,
  tireSets,
  tireUsagePeriods,
  vehicles,
  wheelSets
} from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];
type Failure = { ok: false; error: TireErrorCode; detail?: TireErrorDetail };

class ResultAbort extends Error {
  constructor(readonly result: Failure) {
    super("Tire transaction aborted with a domain result.");
  }
}

function fail(error: TireErrorCode, detail?: TireErrorDetail): Failure {
  return detail ? { ok: false, error, detail } : { ok: false, error };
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

const IDEMPOTENCY_CONSTRAINTS = new Set([
  "wheel_sets_owner_idempotency_unique",
  "tire_sets_owner_idempotency_unique",
  "tire_usage_periods_owner_idempotency_unique",
  "expenses_owner_idempotency_unique"
]);

async function ownerContext(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

async function advisoryLock(tx: Transaction, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * Share-locks the owner's active vehicle (a concurrent archive serializes) and takes the vehicle's
 * tire lock, which serializes every wheel, tire-set and usage-period mutation of the vehicle so the
 * overlap, chronology and "one set on the car" rules are checked against a stable state.
 */
async function lockVehicleTires(
  tx: Transaction,
  ownerId: string,
  vehicleId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ id: vehicles.id })
    .from(vehicles)
    .where(
      and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId), isNull(vehicles.archivedAt))
    )
    .for("share")
    .limit(1);
  if (!row) return false;
  await advisoryLock(tx, `${ownerId}:${vehicleId}:tires`);
  return true;
}

async function audit(
  tx: Transaction,
  input: {
    ownerId: string;
    vehicleId: string;
    action: string;
    entityType: string;
    entityId: string;
    safeSummary: string;
  }
): Promise<void> {
  // Safe summaries only: categories and counts, never brand, model, notes or other free text.
  await tx.insert(auditRecords).values({ ...input, actorUserId: input.ownerId });
}

function decimalOrNull(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function decimalText(value: number | null): string | null {
  return value === null ? null : value.toFixed(1);
}

type WheelRow = typeof wheelSets.$inferSelect;
type TireRow = typeof tireSets.$inferSelect;
type PeriodRow = typeof tireUsagePeriods.$inferSelect;

function toWheelSet(row: WheelRow): WheelSetRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    brand: row.brand,
    model: row.model,
    front: {
      diameterIn: decimalOrNull(row.frontDiameterIn),
      widthIn: decimalOrNull(row.frontWidthIn),
      offsetMm: row.frontOffsetMm
    },
    rear: {
      diameterIn: decimalOrNull(row.rearDiameterIn),
      widthIn: decimalOrNull(row.rearWidthIn),
      offsetMm: row.rearOffsetMm
    },
    frontSpacerMm: row.frontSpacerMm,
    rearSpacerMm: row.rearSpacerMm,
    notes: row.notes,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function wheelValues(input: WheelSetFields) {
  return {
    brand: input.brand,
    model: input.model,
    frontDiameterIn: decimalText(input.front.diameterIn),
    frontWidthIn: decimalText(input.front.widthIn),
    frontOffsetMm: input.front.offsetMm,
    rearDiameterIn: decimalText(input.rear.diameterIn),
    rearWidthIn: decimalText(input.rear.widthIn),
    rearOffsetMm: input.rear.offsetMm,
    frontSpacerMm: input.frontSpacerMm,
    rearSpacerMm: input.rearSpacerMm,
    notes: input.notes
  };
}

function toTireSet(row: TireRow): TireSetRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    brand: row.brand,
    model: row.model,
    type: row.type,
    front: {
      widthMm: row.frontWidthMm,
      aspectRatio: row.frontAspectRatio,
      rimDiameterIn: Number(row.frontRimIn),
      marking: row.frontMarking
    },
    rear: {
      widthMm: row.rearWidthMm,
      aspectRatio: row.rearAspectRatio,
      rimDiameterIn: Number(row.rearRimIn),
      marking: row.rearMarking
    },
    wheelSetId: row.wheelSetId,
    distanceBefore: { kind: row.distanceBeforeKind, km: row.distanceBeforeKm },
    notes: row.notes,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function tireValues(input: TireSetUpdateInput) {
  return {
    brand: input.brand,
    model: input.model,
    type: input.type,
    frontWidthMm: input.front.widthMm,
    frontAspectRatio: input.front.aspectRatio,
    frontRimIn: input.front.rimDiameterIn.toFixed(1),
    frontMarking: input.front.marking,
    rearWidthMm: input.rear.widthMm,
    rearAspectRatio: input.rear.aspectRatio,
    rearRimIn: input.rear.rimDiameterIn.toFixed(1),
    rearMarking: input.rear.marking,
    wheelSetId: input.wheelSetId,
    distanceBeforeKind: input.distanceBefore.kind,
    distanceBeforeKm: input.distanceBefore.km,
    notes: input.notes
  };
}

function toPeriod(row: PeriodRow): TireUsagePeriodRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    tireSetId: row.tireSetId,
    wheelSetId: row.wheelSetId,
    start: {
      on: row.startOn,
      precision: row.startPrecision,
      km: row.startKm,
      kmPrecision: row.startKmPrecision
    },
    end:
      row.endOn === null || row.endPrecision === null
        ? null
        : {
            on: row.endOn,
            precision: row.endPrecision,
            km: row.endKm,
            kmPrecision: row.endKmPrecision
          },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function startValues(boundary: PeriodBoundary) {
  return {
    startOn: boundary.on,
    startPrecision: boundary.precision,
    startKm: boundary.km,
    startKmPrecision: boundary.kmPrecision
  };
}

function endValues(boundary: PeriodBoundary | null) {
  return {
    endOn: boundary?.on ?? null,
    endPrecision: boundary?.precision ?? null,
    endKm: boundary?.km ?? null,
    endKmPrecision: boundary?.kmPrecision ?? null
  };
}

function swapBoundary(point: SwapPoint): PeriodBoundary {
  return { on: point.date, precision: "exact", km: point.km, kmPrecision: point.kmPrecision };
}

function approximate(point: { kmPrecision: string | null }): string {
  return point.kmPrecision === "approximate" ? " Approximate odometer." : "";
}

type SwapCore = {
  point: SwapPoint;
  expectedOpenPeriodId: string | null;
  idempotencyKey: string;
  today: string;
};

/**
 * Owner-scoped persistence for wheels, tire sets and usage periods. Each method runs in one
 * transaction with the transaction-local RLS owner context and explicit owner/vehicle predicates;
 * composite keys keep every reference inside the same owner and vehicle, so a guessed or foreign
 * identifier behaves exactly like a nonexistent one.
 */
export class TireRepository implements TireRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async inTransaction<T>(
    ownerId: string,
    work: (tx: Transaction) => Promise<TireResult<T>>
  ): Promise<TireResult<T>> {
    try {
      return await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        const result = await work(tx);
        // Abort (roll back) on a domain failure so no partial write survives.
        if (!result.ok) throw new ResultAbort(result);
        return result;
      });
    } catch (error) {
      if (error instanceof ResultAbort) return error.result;
      const details = databaseErrorDetails(error);
      if (
        details.code === "23505" &&
        details.constraint &&
        IDEMPOTENCY_CONSTRAINTS.has(details.constraint)
      )
        return fail("idempotency_conflict");
      // Backstops for the rules checked under the tire lock.
      if (
        details.code === "23505" &&
        details.constraint === "tire_usage_periods_one_open_per_vehicle"
      )
        return fail("stale_tire_state");
      if (details.code === "23505" && details.constraint === "tire_sets_current_wheels_unique")
        return fail("wheels_in_use");
      if (details.code === "23503" && details.constraint === "expenses_owner_tire_set_fk")
        return fail("tire_set_in_use");
      throw error;
    }
  }

  private async read<T>(ownerId: string, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return work(tx);
    });
  }

  // ------------------------------------------------------------------------------------------
  // Reads

  private async wheelSetsIn(tx: Transaction, ownerId: string, vehicleId: string) {
    const rows = await tx
      .select()
      .from(wheelSets)
      .where(and(eq(wheelSets.ownerId, ownerId), eq(wheelSets.vehicleId, vehicleId)))
      .orderBy(asc(wheelSets.createdAt), asc(wheelSets.id));
    return rows.map(toWheelSet);
  }

  private async tireSetsIn(tx: Transaction, ownerId: string, vehicleId: string) {
    const rows = await tx
      .select()
      .from(tireSets)
      .where(and(eq(tireSets.ownerId, ownerId), eq(tireSets.vehicleId, vehicleId)))
      .orderBy(asc(tireSets.createdAt), asc(tireSets.id));
    return rows.map(toTireSet);
  }

  private async periodsIn(tx: Transaction, ownerId: string, vehicleId: string) {
    const rows = await tx
      .select()
      .from(tireUsagePeriods)
      .where(and(eq(tireUsagePeriods.ownerId, ownerId), eq(tireUsagePeriods.vehicleId, vehicleId)))
      .orderBy(
        asc(tireUsagePeriods.startOn),
        asc(tireUsagePeriods.createdAt),
        asc(tireUsagePeriods.id)
      );
    return rows.map(toPeriod);
  }

  private async wheelSetIn(tx: Transaction, ownerId: string, vehicleId: string, id: string) {
    const [row] = await tx
      .select()
      .from(wheelSets)
      .where(
        and(
          eq(wheelSets.ownerId, ownerId),
          eq(wheelSets.vehicleId, vehicleId),
          eq(wheelSets.id, id)
        )
      )
      .limit(1);
    return row ? toWheelSet(row) : null;
  }

  private async tireSetIn(tx: Transaction, ownerId: string, vehicleId: string, id: string) {
    const [row] = await tx
      .select()
      .from(tireSets)
      .where(
        and(eq(tireSets.ownerId, ownerId), eq(tireSets.vehicleId, vehicleId), eq(tireSets.id, id))
      )
      .limit(1);
    return row ? toTireSet(row) : null;
  }

  listWheelSets(ownerId: string, vehicleId: string): Promise<WheelSetRecord[]> {
    return this.read(ownerId, (tx) => this.wheelSetsIn(tx, ownerId, vehicleId));
  }

  listTireSets(ownerId: string, vehicleId: string): Promise<TireSetRecord[]> {
    return this.read(ownerId, (tx) => this.tireSetsIn(tx, ownerId, vehicleId));
  }

  listPeriods(ownerId: string, vehicleId: string): Promise<TireUsagePeriodRecord[]> {
    return this.read(ownerId, (tx) => this.periodsIn(tx, ownerId, vehicleId));
  }

  listTireSetExpenses(ownerId: string, vehicleId: string): Promise<ExpenseRecord[]> {
    return this.read(ownerId, async (tx) => {
      const rows = await tx
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            isNotNull(expenses.tireSetId)
          )
        )
        .orderBy(desc(expenses.occurredOn), desc(expenses.createdAt));
      return rows.map(toExpenseRecord);
    });
  }

  tireSetAttachmentCounts(ownerId: string, vehicleId: string): Promise<Record<string, number>> {
    return this.read(ownerId, async (tx) => {
      const rows = await tx
        .select({ tireSetId: tireSetAttachments.tireSetId, files: count() })
        .from(tireSetAttachments)
        .where(
          and(eq(tireSetAttachments.ownerId, ownerId), eq(tireSetAttachments.vehicleId, vehicleId))
        )
        .groupBy(tireSetAttachments.tireSetId);
      return Object.fromEntries(rows.map((row) => [row.tireSetId, Number(row.files)]));
    });
  }

  // ------------------------------------------------------------------------------------------
  // Wheel sets

  async createWheelSet(
    ownerId: string,
    vehicleId: string,
    input: WheelSetCreateInput
  ): Promise<TireResult<TireCreated<WheelSetRecord>>> {
    return this.inTransaction<TireCreated<WheelSetRecord>>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select()
        .from(wheelSets)
        .where(
          and(eq(wheelSets.ownerId, ownerId), eq(wheelSets.idempotencyKey, input.idempotencyKey))
        )
        .limit(1);
      if (replay)
        return replay.vehicleId === vehicleId
          ? { ok: true, value: { record: toWheelSet(replay), created: false } }
          : fail("idempotency_conflict");
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      const [row] = await tx
        .insert(wheelSets)
        .values({ ownerId, vehicleId, ...wheelValues(input), idempotencyKey: input.idempotencyKey })
        .returning();
      if (!row) throw new Error("Wheel set insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "wheel_set.created",
        entityType: "wheel_set",
        entityId: row.id,
        safeSummary: "Owner added a wheel set."
      });
      return { ok: true, value: { record: toWheelSet(row), created: true } };
    });
  }

  async updateWheelSet(
    ownerId: string,
    vehicleId: string,
    wheelSetId: string,
    input: WheelSetFields,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<WheelSetRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      // Every tire edit of the vehicle waits at the lock above, so this read is the stored version.
      const existing = await this.wheelSetIn(tx, ownerId, vehicleId, wheelSetId);
      if (!existing) return fail("not_found");
      if (recordChanged(existing, expectedUpdatedAt)) return fail("record_changed");
      const [row] = await tx
        .update(wheelSets)
        .set({ ...wheelValues(input), updatedAt: new Date() })
        .where(
          and(
            eq(wheelSets.ownerId, ownerId),
            eq(wheelSets.vehicleId, vehicleId),
            eq(wheelSets.id, wheelSetId)
          )
        )
        .returning();
      if (!row) return fail("not_found");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "wheel_set.updated",
        entityType: "wheel_set",
        entityId: wheelSetId,
        safeSummary: "Owner edited a wheel set."
      });
      return { ok: true, value: toWheelSet(row) };
    });
  }

  async setWheelSetArchived(
    ownerId: string,
    vehicleId: string,
    wheelSetId: string,
    archived: boolean
  ): Promise<TireResult<WheelSetRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      const existing = await this.wheelSetIn(tx, ownerId, vehicleId, wheelSetId);
      if (!existing) return fail("not_found");
      if (archived) {
        // Wheels that a non-archived tire set is mounted on cannot be archived.
        const [user] = await tx
          .select({ id: tireSets.id, brand: tireSets.brand, model: tireSets.model })
          .from(tireSets)
          .where(
            and(
              eq(tireSets.ownerId, ownerId),
              eq(tireSets.vehicleId, vehicleId),
              eq(tireSets.wheelSetId, wheelSetId),
              isNull(tireSets.archivedAt)
            )
          )
          .limit(1);
        if (user)
          return fail("wheel_set_in_use", {
            otherTireSet: { id: user.id, name: tireSetName(user) }
          });
      }
      if ((existing.archivedAt !== null) === archived) return { ok: true, value: existing };
      const [row] = await tx
        .update(wheelSets)
        .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
        .where(
          and(
            eq(wheelSets.ownerId, ownerId),
            eq(wheelSets.vehicleId, vehicleId),
            eq(wheelSets.id, wheelSetId)
          )
        )
        .returning();
      if (!row) throw new Error("Wheel set update did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: archived ? "wheel_set.archived" : "wheel_set.unarchived",
        entityType: "wheel_set",
        entityId: wheelSetId,
        safeSummary: archived
          ? "Owner archived a wheel set."
          : "Owner restored an archived wheel set."
      });
      return { ok: true, value: toWheelSet(row) };
    });
  }

  async deleteWheelSet(
    ownerId: string,
    vehicleId: string,
    wheelSetId: string
  ): Promise<TireResult<true>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      if (!(await this.wheelSetIn(tx, ownerId, vehicleId, wheelSetId))) return fail("not_found");
      const [setUse] = await tx
        .select({ id: tireSets.id })
        .from(tireSets)
        .where(
          and(
            eq(tireSets.ownerId, ownerId),
            eq(tireSets.vehicleId, vehicleId),
            eq(tireSets.wheelSetId, wheelSetId)
          )
        )
        .limit(1);
      const [periodUse] = await tx
        .select({ id: tireUsagePeriods.id })
        .from(tireUsagePeriods)
        .where(
          and(
            eq(tireUsagePeriods.ownerId, ownerId),
            eq(tireUsagePeriods.vehicleId, vehicleId),
            eq(tireUsagePeriods.wheelSetId, wheelSetId)
          )
        )
        .limit(1);
      if (setUse || periodUse) return fail("wheel_set_in_use");
      await tx
        .delete(wheelSets)
        .where(
          and(
            eq(wheelSets.ownerId, ownerId),
            eq(wheelSets.vehicleId, vehicleId),
            eq(wheelSets.id, wheelSetId)
          )
        );
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "wheel_set.deleted",
        entityType: "wheel_set",
        entityId: wheelSetId,
        safeSummary: "Owner deleted an unused wheel set."
      });
      return { ok: true, value: true };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Tire sets

  /**
   * Makes `wheelSetId` assignable to `tireSetId` (null for a new set): the wheels must be this
   * vehicle's and not archived, and another non-archived set may hold them only when it is not on
   * the car and the owner confirmed moving them (that set becomes "Not mounted on wheels").
   */
  private async freeWheels(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    tireSetId: string | null,
    wheelSetId: string,
    detachFromOtherSet: boolean
  ): Promise<Failure | null> {
    const wheels = await this.wheelSetIn(tx, ownerId, vehicleId, wheelSetId);
    if (!wheels || wheels.archivedAt !== null) return fail("invalid_wheel_set");
    const [other] = await tx
      .select()
      .from(tireSets)
      .where(
        and(
          eq(tireSets.ownerId, ownerId),
          eq(tireSets.vehicleId, vehicleId),
          eq(tireSets.wheelSetId, wheelSetId),
          isNull(tireSets.archivedAt),
          tireSetId ? ne(tireSets.id, tireSetId) : undefined
        )
      )
      .limit(1);
    if (!other) return null;
    const detail = { otherTireSet: { id: other.id, name: tireSetName(other) } };
    const [open] = await tx
      .select({ id: tireUsagePeriods.id })
      .from(tireUsagePeriods)
      .where(
        and(
          eq(tireUsagePeriods.ownerId, ownerId),
          eq(tireUsagePeriods.vehicleId, vehicleId),
          eq(tireUsagePeriods.tireSetId, other.id),
          isNull(tireUsagePeriods.endOn)
        )
      )
      .limit(1);
    if (open) return fail("wheels_on_car", detail);
    if (!detachFromOtherSet) return fail("wheels_in_use", detail);
    await tx
      .update(tireSets)
      .set({ wheelSetId: null, updatedAt: new Date() })
      .where(
        and(
          eq(tireSets.ownerId, ownerId),
          eq(tireSets.vehicleId, vehicleId),
          eq(tireSets.id, other.id)
        )
      );
    await audit(tx, {
      ownerId,
      vehicleId,
      action: "tire_set.wheels_released",
      entityType: "tire_set",
      entityId: other.id,
      safeSummary:
        "Owner moved this set's wheels to another tire set; it is now not mounted on wheels."
    });
    return null;
  }

  async createTireSet(
    ownerId: string,
    vehicleId: string,
    input: TireSetCreateInput & { today: string }
  ): Promise<TireResult<TireSetCreateOutcome>> {
    return this.inTransaction<TireSetCreateOutcome>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select()
        .from(tireSets)
        .where(
          and(eq(tireSets.ownerId, ownerId), eq(tireSets.idempotencyKey, input.idempotencyKey))
        )
        .limit(1);
      if (replay) {
        if (replay.vehicleId !== vehicleId) return fail("idempotency_conflict");
        const [mounted] = await tx
          .select({ id: tireUsagePeriods.id })
          .from(tireUsagePeriods)
          .where(
            and(
              eq(tireUsagePeriods.ownerId, ownerId),
              eq(tireUsagePeriods.idempotencyKey, input.idempotencyKey)
            )
          )
          .limit(1);
        return {
          ok: true,
          value: { record: toTireSet(replay), created: false, mountedPeriodId: mounted?.id ?? null }
        };
      }
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      // New tires on the wheels that are on the car (M12i): the switch below hands them over.
      const fitOntoCarWheels =
        input.mount !== null &&
        input.detachWheelsFromOtherSet &&
        input.wheelSetId !== null &&
        (await this.openPeriodOf(tx, ownerId, vehicleId))?.wheelSetId === input.wheelSetId;
      if (input.wheelSetId && !fitOntoCarWheels) {
        const blocked = await this.freeWheels(
          tx,
          ownerId,
          vehicleId,
          null,
          input.wheelSetId,
          input.detachWheelsFromOtherSet
        );
        if (blocked) return blocked;
      }
      const [row] = await tx
        .insert(tireSets)
        .values({
          ownerId,
          vehicleId,
          ...tireValues(fitOntoCarWheels ? { ...input, wheelSetId: null } : input),
          idempotencyKey: input.idempotencyKey
        })
        .returning();
      if (!row) throw new Error("Tire set insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "tire_set.created",
        entityType: "tire_set",
        entityId: row.id,
        safeSummary: `Owner added a ${row.type.replaceAll("_", " ")} tire set (distance before tracking: ${row.distanceBeforeKind}).`
      });
      let mountedPeriodId: string | null = null;
      if (input.mount) {
        const switched = await this.performSwitch(tx, ownerId, vehicleId, {
          kind: "switch",
          targetTireSetId: row.id,
          fitOntoCarWheels,
          fittingCost: null,
          point: input.mount,
          expectedOpenPeriodId: input.mount.expectedOpenPeriodId,
          idempotencyKey: input.idempotencyKey,
          today: input.today
        });
        if (!switched.ok) return switched;
        mountedPeriodId = switched.value.openedPeriod.id;
      }
      const [record] = await tx
        .select()
        .from(tireSets)
        .where(and(eq(tireSets.ownerId, ownerId), eq(tireSets.id, row.id)))
        .limit(1);
      if (!record) throw new Error("Created tire set could not be read back.");
      return { ok: true, value: { record: toTireSet(record), created: true, mountedPeriodId } };
    });
  }

  private async openPeriodOf(
    tx: Transaction,
    ownerId: string,
    vehicleId: string
  ): Promise<TireUsagePeriodRecord | null> {
    const [row] = await tx
      .select()
      .from(tireUsagePeriods)
      .where(
        and(
          eq(tireUsagePeriods.ownerId, ownerId),
          eq(tireUsagePeriods.vehicleId, vehicleId),
          isNull(tireUsagePeriods.endOn)
        )
      )
      .limit(1);
    return row ? toPeriod(row) : null;
  }

  async updateTireSet(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    input: TireSetUpdateInput,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<TireSetRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      const existing = await this.tireSetIn(tx, ownerId, vehicleId, tireSetId);
      if (!existing) return fail("not_found");
      if (recordChanged(existing, expectedUpdatedAt)) return fail("record_changed");
      const wheelsChanged = existing.wheelSetId !== input.wheelSetId;
      if (wheelsChanged) {
        const open = await this.openPeriodOf(tx, ownerId, vehicleId);
        // The wheels of the set on the car change only through "Change wheels" (a new period).
        if (open?.tireSetId === tireSetId) return fail("use_change_wheels");
        if (input.wheelSetId !== null) {
          if (existing.archivedAt !== null) return fail("tire_set_archived");
          const blocked = await this.freeWheels(
            tx,
            ownerId,
            vehicleId,
            tireSetId,
            input.wheelSetId,
            input.detachWheelsFromOtherSet
          );
          if (blocked) return blocked;
        }
      }
      const [row] = await tx
        .update(tireSets)
        .set({ ...tireValues(input), updatedAt: new Date() })
        .where(
          and(
            eq(tireSets.ownerId, ownerId),
            eq(tireSets.vehicleId, vehicleId),
            eq(tireSets.id, tireSetId)
          )
        )
        .returning();
      if (!row) throw new Error("Tire set update did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "tire_set.updated",
        entityType: "tire_set",
        entityId: tireSetId,
        safeSummary: `Owner edited a tire set${wheelsChanged ? " (wheels changed)" : ""}.`
      });
      return { ok: true, value: toTireSet(row) };
    });
  }

  async archiveTireSet(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    options: TireSetArchiveOptions
  ): Promise<TireResult<TireSetArchiveOutcome>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      const existing = await this.tireSetIn(tx, ownerId, vehicleId, tireSetId);
      if (!existing) return fail("not_found");
      const open = await this.openPeriodOf(tx, ownerId, vehicleId);
      if (open?.tireSetId === tireSetId) return fail("tire_set_on_car");
      let record = existing;
      if (existing.archivedAt === null) {
        const [row] = await tx
          .update(tireSets)
          .set({ archivedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(tireSets.ownerId, ownerId),
              eq(tireSets.vehicleId, vehicleId),
              eq(tireSets.id, tireSetId)
            )
          )
          .returning();
        if (!row) throw new Error("Tire set archive did not return a row.");
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "tire_set.archived",
          entityType: "tire_set",
          entityId: tireSetId,
          safeSummary: "Owner archived a tire set."
        });
        record = toTireSet(row);
      }
      // M6 follow-up: optionally archive the set's current wheels in the same transaction. The
      // wheels must not be on the car or another non-archived set's wheels (a failure here rolls
      // the set's archive back too, so both or neither happen).
      let wheelsArchived = false;
      if (options.alsoArchiveWheels && existing.wheelSetId) {
        const wheels = await this.wheelSetIn(tx, ownerId, vehicleId, existing.wheelSetId);
        if (!wheels) return fail("invalid_wheel_set");
        if (open?.wheelSetId === wheels.id) return fail("wheel_set_in_use");
        const [user] = await tx
          .select({ id: tireSets.id, brand: tireSets.brand, model: tireSets.model })
          .from(tireSets)
          .where(
            and(
              eq(tireSets.ownerId, ownerId),
              eq(tireSets.vehicleId, vehicleId),
              eq(tireSets.wheelSetId, wheels.id),
              isNull(tireSets.archivedAt)
            )
          )
          .limit(1);
        if (user)
          return fail("wheel_set_in_use", {
            otherTireSet: { id: user.id, name: tireSetName(user) }
          });
        if (wheels.archivedAt === null) {
          const [row] = await tx
            .update(wheelSets)
            .set({ archivedAt: new Date(), updatedAt: new Date() })
            .where(
              and(
                eq(wheelSets.ownerId, ownerId),
                eq(wheelSets.vehicleId, vehicleId),
                eq(wheelSets.id, wheels.id)
              )
            )
            .returning({ id: wheelSets.id });
          if (!row) throw new Error("Wheel set archive did not return a row.");
          await audit(tx, {
            ownerId,
            vehicleId,
            action: "wheel_set.archived",
            entityType: "wheel_set",
            entityId: wheels.id,
            safeSummary: "Owner archived a wheel set with its tire set."
          });
          wheelsArchived = true;
        }
      }
      return { ok: true, value: { record, wheelsArchived } };
    });
  }

  async unarchiveTireSet(
    ownerId: string,
    vehicleId: string,
    tireSetId: string
  ): Promise<TireResult<TireSetUnarchiveOutcome>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      const existing = await this.tireSetIn(tx, ownerId, vehicleId, tireSetId);
      if (!existing) return fail("not_found");
      if (existing.archivedAt === null)
        return { ok: true, value: { record: existing, wheelsCleared: false } };
      // Its former wheels may meanwhile be archived or another set's current wheels: the restored
      // set is then not mounted on wheels (the response says so).
      let wheelsCleared = false;
      if (existing.wheelSetId) {
        const wheels = await this.wheelSetIn(tx, ownerId, vehicleId, existing.wheelSetId);
        const [other] = await tx
          .select({ id: tireSets.id })
          .from(tireSets)
          .where(
            and(
              eq(tireSets.ownerId, ownerId),
              eq(tireSets.vehicleId, vehicleId),
              eq(tireSets.wheelSetId, existing.wheelSetId),
              isNull(tireSets.archivedAt),
              ne(tireSets.id, tireSetId)
            )
          )
          .limit(1);
        wheelsCleared = !wheels || wheels.archivedAt !== null || Boolean(other);
      }
      const [row] = await tx
        .update(tireSets)
        .set({
          archivedAt: null,
          ...(wheelsCleared ? { wheelSetId: null } : {}),
          updatedAt: new Date()
        })
        .where(
          and(
            eq(tireSets.ownerId, ownerId),
            eq(tireSets.vehicleId, vehicleId),
            eq(tireSets.id, tireSetId)
          )
        )
        .returning();
      if (!row) throw new Error("Tire set unarchive did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "tire_set.unarchived",
        entityType: "tire_set",
        entityId: tireSetId,
        safeSummary: `Owner restored an archived tire set${wheelsCleared ? "; its former wheels were no longer available" : ""}.`
      });
      return { ok: true, value: { record: toTireSet(row), wheelsCleared } };
    });
  }

  async deleteTireSet(
    ownerId: string,
    vehicleId: string,
    tireSetId: string
  ): Promise<TireResult<true>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      if (!(await this.tireSetIn(tx, ownerId, vehicleId, tireSetId))) return fail("not_found");
      // Lock the set row so a concurrent expense link or attachment waits for this decision.
      await tx
        .select({ id: tireSets.id })
        .from(tireSets)
        .where(and(eq(tireSets.ownerId, ownerId), eq(tireSets.id, tireSetId)))
        .for("update");
      const [period] = await tx
        .select({ id: tireUsagePeriods.id })
        .from(tireUsagePeriods)
        .where(
          and(
            eq(tireUsagePeriods.ownerId, ownerId),
            eq(tireUsagePeriods.vehicleId, vehicleId),
            eq(tireUsagePeriods.tireSetId, tireSetId)
          )
        )
        .limit(1);
      const [expense] = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.tireSetId, tireSetId)
          )
        )
        .limit(1);
      const [file] = await tx
        .select({ id: tireSetAttachments.attachmentId })
        .from(tireSetAttachments)
        .where(
          and(
            eq(tireSetAttachments.ownerId, ownerId),
            eq(tireSetAttachments.vehicleId, vehicleId),
            eq(tireSetAttachments.tireSetId, tireSetId)
          )
        )
        .limit(1);
      if (period || expense || file) return fail("tire_set_in_use");
      await tx
        .delete(tireSets)
        .where(
          and(
            eq(tireSets.ownerId, ownerId),
            eq(tireSets.vehicleId, vehicleId),
            eq(tireSets.id, tireSetId)
          )
        );
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "tire_set.deleted",
        entityType: "tire_set",
        entityId: tireSetId,
        safeSummary: "Owner deleted an unused tire set."
      });
      return { ok: true, value: true };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Switch and change wheels

  /** The replay of a swap request: the period it opened and the fitting expense, if any. */
  private async swapReplay(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    idempotencyKey: string
  ): Promise<TireResult<SwitchOutcome> | null> {
    const [period] = await tx
      .select()
      .from(tireUsagePeriods)
      .where(
        and(
          eq(tireUsagePeriods.ownerId, ownerId),
          eq(tireUsagePeriods.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);
    if (!period) return null;
    if (period.vehicleId !== vehicleId) return fail("idempotency_conflict");
    const [expense] = await tx
      .select()
      .from(expenses)
      .where(and(eq(expenses.ownerId, ownerId), eq(expenses.idempotencyKey, idempotencyKey)))
      .limit(1);
    return {
      ok: true,
      value: {
        closedPeriodId: null,
        openedPeriod: toPeriod(period),
        expense: expense ? toExpenseRecord(expense) : null,
        created: false
      }
    };
  }

  /**
   * One swap in the caller's transaction (the vehicle's tire lock is held): checks that the state
   * the client saw is still current, closes the open period at the swap point and opens a new one.
   * A switch mounts another set on its current wheels (optionally recording the fitting cost), or a
   * set without wheels on the ones that are on the car, which the set taken off gives up (M12i); a
   * wheel change keeps the set on the car and moves it to other wheels, so its distance continues.
   */
  private async performSwitch(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    input: SwapCore &
      (
        | {
            kind: "switch";
            targetTireSetId: string;
            fitOntoCarWheels: boolean;
            fittingCost: FittingCostInput | null;
          }
        | {
            kind: "change_wheels";
            tireSetId: string;
            wheelSetId: string;
            detachWheelsFromOtherSet: boolean;
          }
      )
  ): Promise<TireResult<SwitchOutcome>> {
    const periods = await this.periodsIn(tx, ownerId, vehicleId);
    const open = periods.find((period) => period.end === null) ?? null;
    if ((open?.id ?? null) !== input.expectedOpenPeriodId) return fail("stale_tire_state");

    const targetId = input.kind === "switch" ? input.targetTireSetId : input.tireSetId;
    const target = await this.tireSetIn(tx, ownerId, vehicleId, targetId);
    if (!target) return fail("not_found");
    let wheelSetId: string;
    const fitted = input.kind === "switch" && input.fitOntoCarWheels;
    if (input.kind === "switch") {
      if (target.archivedAt !== null) return fail("tire_set_archived");
      if (open?.tireSetId === target.id) return fail("already_on_car");
      const chosen = switchWheels(target, open);
      if (!chosen || (chosen.carWheels && !fitted)) return fail("not_mounted_on_wheels");
      // The set got wheels of its own since the review.
      if (fitted && !chosen.carWheels) return fail("stale_tire_state");
      const wheels = await this.wheelSetIn(tx, ownerId, vehicleId, chosen.wheelSetId);
      if (!wheels || wheels.archivedAt !== null) return fail("invalid_wheel_set");
      wheelSetId = chosen.wheelSetId;
    } else {
      if (!open || open.tireSetId !== target.id) return fail("not_on_car");
      if (open.wheelSetId === input.wheelSetId) return fail("same_wheels");
      const blocked = await this.freeWheels(
        tx,
        ownerId,
        vehicleId,
        target.id,
        input.wheelSetId,
        input.detachWheelsFromOtherSet
      );
      if (blocked) return blocked;
      wheelSetId = input.wheelSetId;
    }

    const start = swapBoundary(input.point);
    let closed: PeriodCandidate | null = null;
    if (open) {
      if (input.point.date < earliestDay(open.start.on, open.start.precision))
        return fail("date_before_open_start");
      if (input.point.km !== null && open.start.km !== null && input.point.km < open.start.km)
        return fail("km_below_open_start");
      closed = { start: open.start, end: start };
    }
    const others: PeriodCandidate[] = periods.filter((period) => period.id !== open?.id);
    if (closed) {
      const closedError = periodPlacementError(closed, others, input.today);
      if (closedError) return fail(closedError);
    }
    const openedError = periodPlacementError(
      { start, end: null },
      closed ? [...others, closed] : others,
      input.today
    );
    if (openedError) return fail(openedError);

    if (open)
      await tx
        .update(tireUsagePeriods)
        .set({ ...endValues(start), updatedAt: new Date() })
        .where(and(eq(tireUsagePeriods.ownerId, ownerId), eq(tireUsagePeriods.id, open.id)));
    if (fitted) {
      // Its period is closed, so the set taken off gives up the wheels before the other gets them.
      const blocked = await this.freeWheels(tx, ownerId, vehicleId, target.id, wheelSetId, true);
      if (blocked) return blocked;
    }
    if (input.kind === "change_wheels" || fitted)
      await tx
        .update(tireSets)
        .set({ wheelSetId, updatedAt: new Date() })
        .where(
          and(
            eq(tireSets.ownerId, ownerId),
            eq(tireSets.vehicleId, vehicleId),
            eq(tireSets.id, target.id)
          )
        );
    const [opened] = await tx
      .insert(tireUsagePeriods)
      .values({
        ownerId,
        vehicleId,
        tireSetId: target.id,
        wheelSetId,
        ...startValues(start),
        idempotencyKey: input.idempotencyKey
      })
      .returning();
    if (!opened) throw new Error("Usage period insert did not return a row.");

    let expense: ExpenseRecord | null = null;
    if (input.kind === "switch" && input.fittingCost) {
      const [row] = await tx
        .insert(expenses)
        .values({
          ownerId,
          vehicleId,
          occurredOn: input.point.date,
          category: "wheels_tires",
          amountCents: input.fittingCost.amountCents,
          amountPrecision: input.fittingCost.amountPrecision,
          description: input.fittingCost.performer,
          tireSetId: target.id,
          idempotencyKey: input.idempotencyKey
        })
        .returning();
      if (!row) throw new Error("Fitting expense insert did not return a row.");
      expense = toExpenseRecord(row);
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "expense.created",
        entityType: "expense",
        entityId: row.id,
        safeSummary: `Owner recorded a tire fitting expense with a tire switch${input.fittingCost.amountCents === null ? " (unknown amount)" : ""}.`
      });
    }
    await audit(tx, {
      ownerId,
      vehicleId,
      action: input.kind === "switch" ? "tire_set.switched" : "tire_set.wheels_changed",
      entityType: "tire_usage_period",
      entityId: opened.id,
      safeSummary:
        input.kind === "switch"
          ? `Owner ${open ? "switched tire sets" : "mounted a tire set (first mount)"}${fitted ? " on the same wheels" : ""}${input.point.km === null ? " with an unknown odometer" : ""}.${approximate(input.point)}`
          : `Owner moved the mounted tire set to other wheels.${approximate(input.point)}`
    });
    return {
      ok: true,
      value: {
        closedPeriodId: open?.id ?? null,
        openedPeriod: toPeriod(opened),
        expense,
        created: true
      }
    };
  }

  async switchTires(
    ownerId: string,
    vehicleId: string,
    input: SwitchInput & { today: string }
  ): Promise<TireResult<SwitchOutcome>> {
    return this.inTransaction(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const replay = await this.swapReplay(tx, ownerId, vehicleId, input.idempotencyKey);
      if (replay) return replay;
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      return this.performSwitch(tx, ownerId, vehicleId, {
        kind: "switch",
        targetTireSetId: input.targetTireSetId,
        fitOntoCarWheels: input.fitOntoCarWheels ?? false,
        fittingCost: input.fittingCost,
        point: input,
        expectedOpenPeriodId: input.expectedOpenPeriodId,
        idempotencyKey: input.idempotencyKey,
        today: input.today
      });
    });
  }

  async changeWheels(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    input: ChangeWheelsInput & { today: string }
  ): Promise<TireResult<SwitchOutcome>> {
    return this.inTransaction(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const replay = await this.swapReplay(tx, ownerId, vehicleId, input.idempotencyKey);
      if (replay) return replay;
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      return this.performSwitch(tx, ownerId, vehicleId, {
        kind: "change_wheels",
        tireSetId,
        wheelSetId: input.wheelSetId,
        detachWheelsFromOtherSet: input.detachWheelsFromOtherSet,
        point: input,
        expectedOpenPeriodId: input.expectedOpenPeriodId,
        idempotencyKey: input.idempotencyKey,
        today: input.today
      });
    });
  }

  // ------------------------------------------------------------------------------------------
  // Usage periods

  async createPastPeriod(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    input: PastPeriodInput & { today: string }
  ): Promise<TireResult<TireCreated<TireUsagePeriodRecord>>> {
    return this.inTransaction<TireCreated<TireUsagePeriodRecord>>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select()
        .from(tireUsagePeriods)
        .where(
          and(
            eq(tireUsagePeriods.ownerId, ownerId),
            eq(tireUsagePeriods.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      if (replay)
        return replay.vehicleId === vehicleId
          ? { ok: true, value: { record: toPeriod(replay), created: false } }
          : fail("idempotency_conflict");
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      if (!(await this.tireSetIn(tx, ownerId, vehicleId, tireSetId))) return fail("not_found");
      if (!(await this.wheelSetIn(tx, ownerId, vehicleId, input.wheelSetId)))
        return fail("invalid_wheel_set");
      const periods = await this.periodsIn(tx, ownerId, vehicleId);
      const error = periodPlacementError(input, periods, input.today);
      if (error) return fail(error);
      const [row] = await tx
        .insert(tireUsagePeriods)
        .values({
          ownerId,
          vehicleId,
          tireSetId,
          wheelSetId: input.wheelSetId,
          ...startValues(input.start),
          ...endValues(input.end),
          idempotencyKey: input.idempotencyKey
        })
        .returning();
      if (!row) throw new Error("Usage period insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "tire_usage_period.created",
        entityType: "tire_usage_period",
        entityId: row.id,
        safeSummary: `Owner added a past tire usage period${input.start.precision === "month" || input.end.precision === "month" ? " with month-precision dates" : ""}.`
      });
      return { ok: true, value: { record: toPeriod(row), created: true } };
    });
  }

  async updatePeriod(
    ownerId: string,
    vehicleId: string,
    periodId: string,
    input: PeriodFields & { today: string },
    expectedUpdatedAt?: Date
  ): Promise<TireResult<TireUsagePeriodRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      const periods = await this.periodsIn(tx, ownerId, vehicleId);
      const existing = periods.find((period) => period.id === periodId);
      if (!existing) return fail("not_found");
      if (recordChanged(existing, expectedUpdatedAt)) return fail("record_changed");
      // A switch closes the open period; an edit never opens or closes one.
      if ((existing.end === null) !== (input.end === null)) return fail("period_end_change");
      if (existing.end === null && existing.wheelSetId !== input.wheelSetId)
        return fail("use_change_wheels");
      if (!(await this.wheelSetIn(tx, ownerId, vehicleId, input.wheelSetId)))
        return fail("invalid_wheel_set");
      const error = periodPlacementError(
        input,
        periods.filter((period) => period.id !== periodId),
        input.today
      );
      if (error) return fail(error);
      const [row] = await tx
        .update(tireUsagePeriods)
        .set({
          wheelSetId: input.wheelSetId,
          ...startValues(input.start),
          ...endValues(input.end),
          updatedAt: new Date()
        })
        .where(
          and(
            eq(tireUsagePeriods.ownerId, ownerId),
            eq(tireUsagePeriods.vehicleId, vehicleId),
            eq(tireUsagePeriods.id, periodId)
          )
        )
        .returning();
      if (!row) throw new Error("Usage period update did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "tire_usage_period.updated",
        entityType: "tire_usage_period",
        entityId: periodId,
        safeSummary: `Owner corrected a ${existing.end === null ? "current" : "past"} tire usage period.`
      });
      return { ok: true, value: toPeriod(row) };
    });
  }

  async deletePeriod(
    ownerId: string,
    vehicleId: string,
    periodId: string
  ): Promise<TireResult<true>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockVehicleTires(tx, ownerId, vehicleId))) return fail("not_found");
      const deleted = await tx
        .delete(tireUsagePeriods)
        .where(
          and(
            eq(tireUsagePeriods.ownerId, ownerId),
            eq(tireUsagePeriods.vehicleId, vehicleId),
            eq(tireUsagePeriods.id, periodId)
          )
        )
        .returning({ id: tireUsagePeriods.id, endOn: tireUsagePeriods.endOn });
      if (!deleted[0]) return fail("not_found");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "tire_usage_period.deleted",
        entityType: "tire_usage_period",
        entityId: periodId,
        safeSummary: `Owner deleted a ${deleted[0].endOn === null ? "current" : "past"} tire usage period.`
      });
      return { ok: true, value: true };
    });
  }
}
