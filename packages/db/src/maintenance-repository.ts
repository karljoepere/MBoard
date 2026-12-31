import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type {
  ActionItemCreateInput,
  ActionItemFields,
  ActionItemRecord,
  CreatedResult,
  CustomTypeRecord,
  EventDeletion,
  EventUpdateOptions,
  ExpenseCreateInput,
  ExpenseFields,
  ExpenseRecord,
  MaintenanceCatalogueKey,
  MaintenanceRepositoryPort,
  MaintenanceResult,
  MaintenanceScheduleRecord,
  RecordDeletion,
  ScheduleCreateInput,
  ScheduleUpdateInput,
  ScheduleWorkItem,
  ServiceEventCreateInput,
  ServiceEventFields,
  ServiceEventRecord,
  StoredDeletion,
  WorkItemInput,
  MaintenanceErrorCode
} from "@mboard/domain";
import { expenseLinkError, recordChanged } from "@mboard/domain";

import { attachmentAuditSuffix, detachRecordsInTransaction } from "./attachment-repository";

import type { MBoardDatabase } from "./client";
import {
  actionItems,
  auditRecords,
  expenses,
  maintenanceCustomTypes,
  modifications,
  refuels,
  maintenanceSchedules,
  serviceEventWorkItems,
  serviceEvents,
  tireSets,
  vehicles
} from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];

class ResultAbort<T> extends Error {
  constructor(readonly result: MaintenanceResult<T>) {
    super("Maintenance transaction aborted with a domain result.");
  }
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

const scheduleUniqueIndexes = new Set([
  "maintenance_schedules_active_catalogue_unique",
  "maintenance_schedules_active_custom_unique"
]);

async function ownerContext(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

async function advisoryLock(tx: Transaction, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/** Share-locks the owner's active vehicle so a concurrent archive or identity change serializes. */
async function lockActiveVehicle(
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
  return Boolean(row);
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
  await tx.insert(auditRecords).values({ ...input, actorUserId: input.ownerId });
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

type ScheduleRow = typeof maintenanceSchedules.$inferSelect;

function toScheduleRecord(row: ScheduleRow, customName: string | null): MaintenanceScheduleRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    type:
      row.catalogueKey !== null
        ? { kind: "catalogue", key: row.catalogueKey as MaintenanceCatalogueKey }
        : { kind: "custom", customTypeId: row.customTypeId ?? "", name: customName ?? "Custom" },
    intervalKm: row.intervalKm,
    intervalMonths: row.intervalMonths,
    baselineOn: row.baselineOn,
    baselineKm: row.baselineKm,
    active: row.active,
    notes: row.notes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

type ExpenseRow = typeof expenses.$inferSelect;

export function toExpenseRecord(row: ExpenseRow): ExpenseRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    occurredOn: row.occurredOn,
    occurredOnLatest: row.occurredOnLatest,
    category: row.category,
    amountCents: row.amountCents,
    amountPrecision: row.amountPrecision,
    description: row.description,
    eventId: row.eventId,
    tireSetId: row.tireSetId,
    modificationId: row.modificationId,
    source: row.source,
    sourceReference: row.sourceReference,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/** Safe audit wording for a record's provenance and precision (categories only, no free text). */
function provenanceAuditSuffix(input: {
  source: string;
  ownershipScope?: string;
  approximate?: boolean;
}): string {
  return [
    input.ownershipScope === "previous_owner" ? " Previous-owner record." : "",
    input.source !== "app" ? ` Source: ${input.source.replaceAll("_", " ")}.` : "",
    input.approximate ? " Contains approximate values." : ""
  ].join("");
}

/** M7: true for an expense owned by a refuel (edited and deleted only through the refuel). */
function notRefuelOwned() {
  return sql`not exists (select 1 from ${refuels} where ${refuels.ownerId} = ${expenses.ownerId} and ${refuels.expenseId} = ${expenses.id})`;
}

async function isRefuelOwned(tx: Transaction, ownerId: string, expenseId: string) {
  const [row] = await tx
    .select({ id: refuels.id })
    .from(refuels)
    .where(and(eq(refuels.ownerId, ownerId), eq(refuels.expenseId, expenseId)))
    .limit(1);
  return Boolean(row);
}

type ActionItemRow = typeof actionItems.$inferSelect;

function toActionItemRecord(row: ActionItemRow): ActionItemRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    kind: row.kind,
    title: row.title,
    status: row.status,
    priority: row.priority,
    deadlineOn: row.deadlineOn,
    estimatedCostCents: row.estimatedCostCents,
    notes: row.notes,
    resolvedByEventId: row.resolvedByEventId,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/**
 * Owner-scoped maintenance and history persistence. Each method runs in one transaction with the
 * transaction-local RLS owner context, explicit owner/vehicle predicates and composite keys, so a
 * guessed or foreign identifier behaves exactly like a nonexistent one.
 */
export class MaintenanceRepository implements MaintenanceRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async inTransaction<T>(
    ownerId: string,
    work: (tx: Transaction) => Promise<MaintenanceResult<T>>
  ): Promise<MaintenanceResult<T>> {
    try {
      return await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        const result = await work(tx);
        // Abort (roll back) on a domain failure so no partial write survives.
        if (!result.ok) throw new ResultAbort(result);
        return result;
      });
    } catch (error) {
      if (error instanceof ResultAbort) return error.result as MaintenanceResult<T>;
      const details = databaseErrorDetails(error);
      if (
        details.code === "23505" &&
        details.constraint &&
        scheduleUniqueIndexes.has(details.constraint)
      )
        return { ok: false, error: "duplicate_active_schedule" };
      // An expense on a previous-owner event, or an event with expenses becoming one (M5c).
      if (details.code === "23503" && details.constraint === "expenses_owner_event_scope_fk")
        return { ok: false, error: "previous_owner_costs" };
      // M7: a refuel's expense is deleted only with its refuel (backstop for the service check).
      // RESTRICT reports 23001 on delete; 23503 covers a key change (NO ACTION) on update.
      if (
        (details.code === "23001" || details.code === "23503") &&
        details.constraint === "refuels_owner_expense_fk"
      )
        return { ok: false, error: "refuel_owned" };
      // M6: a tire set of another vehicle or owner (or one deleted meanwhile).
      if (details.code === "23503" && details.constraint === "expenses_owner_tire_set_fk")
        return { ok: false, error: "invalid_tire_set" };
      // M9: a modification of another vehicle or owner (or one deleted meanwhile), a fuel
      // expense with a modification, or both links (backstops for the repository checks).
      if (details.code === "23503" && details.constraint === "expenses_owner_modification_fk")
        return { ok: false, error: "invalid_modification" };
      if (details.code === "23514" && details.constraint === "expenses_modification_not_fuel")
        return { ok: false, error: "invalid_modification" };
      if (details.code === "23514" && details.constraint === "expenses_single_link")
        return { ok: false, error: "expense_link_conflict" };
      if (
        details.code === "23505" &&
        (details.constraint === "service_events_owner_idempotency_unique" ||
          details.constraint === "expenses_owner_idempotency_unique" ||
          details.constraint === "action_items_owner_idempotency_unique")
      )
        return { ok: false, error: "idempotency_conflict" };
      throw error;
    }
  }

  async listCustomTypes(ownerId: string): Promise<CustomTypeRecord[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return tx
        .select({ id: maintenanceCustomTypes.id, name: maintenanceCustomTypes.name })
        .from(maintenanceCustomTypes)
        .where(eq(maintenanceCustomTypes.ownerId, ownerId))
        .orderBy(asc(maintenanceCustomTypes.name));
    });
  }

  // ------------------------------------------------------------------------------------------
  // Schedules

  private async scheduleIn(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    scheduleId: string,
    lock = false
  ): Promise<MaintenanceScheduleRecord | null> {
    const query = tx
      .select({ schedule: maintenanceSchedules, customName: maintenanceCustomTypes.name })
      .from(maintenanceSchedules)
      .leftJoin(
        maintenanceCustomTypes,
        and(
          eq(maintenanceCustomTypes.ownerId, maintenanceSchedules.ownerId),
          eq(maintenanceCustomTypes.id, maintenanceSchedules.customTypeId)
        )
      )
      .where(
        and(
          eq(maintenanceSchedules.ownerId, ownerId),
          eq(maintenanceSchedules.vehicleId, vehicleId),
          eq(maintenanceSchedules.id, scheduleId)
        )
      )
      .limit(1);
    const [row] = lock ? await query.for("update", { of: maintenanceSchedules }) : await query;
    return row ? toScheduleRecord(row.schedule, row.customName) : null;
  }

  async listSchedules(ownerId: string, vehicleId: string): Promise<MaintenanceScheduleRecord[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const rows = await tx
        .select({ schedule: maintenanceSchedules, customName: maintenanceCustomTypes.name })
        .from(maintenanceSchedules)
        .leftJoin(
          maintenanceCustomTypes,
          and(
            eq(maintenanceCustomTypes.ownerId, maintenanceSchedules.ownerId),
            eq(maintenanceCustomTypes.id, maintenanceSchedules.customTypeId)
          )
        )
        .where(
          and(
            eq(maintenanceSchedules.ownerId, ownerId),
            eq(maintenanceSchedules.vehicleId, vehicleId)
          )
        )
        .orderBy(asc(maintenanceSchedules.createdAt), asc(maintenanceSchedules.id));
      return rows.map((row) => toScheduleRecord(row.schedule, row.customName));
    });
  }

  async listScheduleWorkItems(ownerId: string, vehicleId: string): Promise<ScheduleWorkItem[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return tx
        .select({
          scheduleId: serviceEventWorkItems.scheduleId,
          performed: serviceEventWorkItems.performed,
          eventId: serviceEvents.id,
          occurredOn: serviceEvents.occurredOn,
          occurredOnLatest: serviceEvents.occurredOnLatest,
          odometerKm: serviceEvents.odometerKm,
          odometerPrecision: serviceEvents.odometerPrecision
        })
        .from(serviceEventWorkItems)
        .innerJoin(
          serviceEvents,
          and(
            eq(serviceEvents.ownerId, serviceEventWorkItems.ownerId),
            eq(serviceEvents.vehicleId, serviceEventWorkItems.vehicleId),
            eq(serviceEvents.id, serviceEventWorkItems.eventId)
          )
        )
        .where(
          and(
            eq(serviceEventWorkItems.ownerId, ownerId),
            eq(serviceEventWorkItems.vehicleId, vehicleId),
            isNotNull(serviceEventWorkItems.scheduleId)
          )
        );
    });
  }

  private async activeDuplicate(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    type: { catalogueKey: string | null; customTypeId: string | null },
    excludeId: string | null
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: maintenanceSchedules.id })
      .from(maintenanceSchedules)
      .where(
        and(
          eq(maintenanceSchedules.ownerId, ownerId),
          eq(maintenanceSchedules.vehicleId, vehicleId),
          eq(maintenanceSchedules.active, true),
          type.catalogueKey !== null
            ? eq(maintenanceSchedules.catalogueKey, type.catalogueKey)
            : eq(maintenanceSchedules.customTypeId, type.customTypeId ?? ""),
          excludeId ? ne(maintenanceSchedules.id, excludeId) : undefined
        )
      )
      .limit(1);
    return Boolean(row);
  }

  async createSchedule(
    ownerId: string,
    vehicleId: string,
    input: ScheduleCreateInput
  ): Promise<MaintenanceResult<MaintenanceScheduleRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      await advisoryLock(tx, `${ownerId}:${vehicleId}:maintenance-schedules`);
      let catalogueKey: string | null = null;
      let customTypeId: string | null = null;
      if (input.type.kind === "catalogue") catalogueKey = input.type.key;
      else if (input.type.kind === "custom") {
        const [owned] = await tx
          .select({ id: maintenanceCustomTypes.id })
          .from(maintenanceCustomTypes)
          .where(
            and(
              eq(maintenanceCustomTypes.ownerId, ownerId),
              eq(maintenanceCustomTypes.id, input.type.customTypeId)
            )
          )
          .limit(1);
        if (!owned) return { ok: false, error: "invalid_custom_type" };
        customTypeId = owned.id;
      } else {
        const name = input.type.name.trim();
        await advisoryLock(tx, `${ownerId}:maintenance-custom-types`);
        const [existing] = await tx
          .select({ id: maintenanceCustomTypes.id })
          .from(maintenanceCustomTypes)
          .where(
            and(
              eq(maintenanceCustomTypes.ownerId, ownerId),
              sql`lower(${maintenanceCustomTypes.name}) = lower(${name})`
            )
          )
          .limit(1);
        if (existing) customTypeId = existing.id;
        else {
          const [created] = await tx
            .insert(maintenanceCustomTypes)
            .values({ ownerId, name })
            .returning({ id: maintenanceCustomTypes.id });
          if (!created) throw new Error("Custom type insert did not return a row.");
          customTypeId = created.id;
          await audit(tx, {
            ownerId,
            vehicleId,
            action: "maintenance_custom_type.created",
            entityType: "maintenance_custom_type",
            entityId: created.id,
            safeSummary: "Owner created a custom maintenance type."
          });
        }
      }
      if (await this.activeDuplicate(tx, ownerId, vehicleId, { catalogueKey, customTypeId }, null))
        return { ok: false, error: "duplicate_active_schedule" };
      const [row] = await tx
        .insert(maintenanceSchedules)
        .values({
          ownerId,
          vehicleId,
          catalogueKey,
          customTypeId,
          intervalKm: input.intervalKm,
          intervalMonths: input.intervalMonths,
          notes: input.notes,
          baselineOn: input.baselineOn,
          baselineKm: input.baselineKm
        })
        .returning({ id: maintenanceSchedules.id });
      if (!row) throw new Error("Schedule insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "maintenance_schedule.created",
        entityType: "maintenance_schedule",
        entityId: row.id,
        safeSummary:
          input.baselineOn !== null || input.baselineKm !== null
            ? "Owner created a maintenance schedule with a manual baseline."
            : "Owner created a maintenance schedule."
      });
      const record = await this.scheduleIn(tx, ownerId, vehicleId, row.id);
      if (!record) throw new Error("Created schedule could not be read back.");
      return { ok: true, value: record };
    });
  }

  async updateSchedule(
    ownerId: string,
    vehicleId: string,
    scheduleId: string,
    input: ScheduleUpdateInput,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<MaintenanceScheduleRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      await advisoryLock(tx, `${ownerId}:${vehicleId}:maintenance-schedules`);
      const existing = await this.scheduleIn(tx, ownerId, vehicleId, scheduleId, true);
      if (!existing) return { ok: false, error: "not_found" };
      if (recordChanged(existing, expectedUpdatedAt)) return { ok: false, error: "record_changed" };
      const type =
        existing.type.kind === "catalogue"
          ? { catalogueKey: existing.type.key, customTypeId: null }
          : { catalogueKey: null, customTypeId: existing.type.customTypeId };
      if (
        input.active &&
        !existing.active &&
        (await this.activeDuplicate(tx, ownerId, vehicleId, type, scheduleId))
      )
        return { ok: false, error: "duplicate_active_schedule" };
      await tx
        .update(maintenanceSchedules)
        .set({
          intervalKm: input.intervalKm,
          intervalMonths: input.intervalMonths,
          notes: input.notes,
          active: input.active,
          baselineOn: input.baselineOn,
          baselineKm: input.baselineKm,
          updatedAt: new Date()
        })
        .where(
          and(
            eq(maintenanceSchedules.ownerId, ownerId),
            eq(maintenanceSchedules.vehicleId, vehicleId),
            eq(maintenanceSchedules.id, scheduleId)
          )
        );
      const changes = [
        existing.intervalKm !== input.intervalKm || existing.intervalMonths !== input.intervalMonths
          ? "intervals"
          : null,
        existing.baselineOn !== input.baselineOn || existing.baselineKm !== input.baselineKm
          ? input.baselineOn === null && input.baselineKm === null
            ? "baseline cleared"
            : "baseline set"
          : null,
        existing.active !== input.active ? (input.active ? "reactivated" : "deactivated") : null,
        existing.notes !== input.notes ? "notes" : null
      ].filter((change): change is string => change !== null);
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "maintenance_schedule.updated",
        entityType: "maintenance_schedule",
        entityId: scheduleId,
        safeSummary: `Owner updated a maintenance schedule (${changes.length ? changes.join(", ") : "no changes"}).`
      });
      const record = await this.scheduleIn(tx, ownerId, vehicleId, scheduleId);
      if (!record) throw new Error("Updated schedule could not be read back.");
      return { ok: true, value: record };
    });
  }

  private async schedulesBelong(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    workItems: readonly WorkItemInput[]
  ): Promise<boolean> {
    const ids = [
      ...new Set(workItems.flatMap((item) => (item.scheduleId ? [item.scheduleId] : [])))
    ];
    if (ids.length === 0) return true;
    const rows = await tx
      .select({ id: maintenanceSchedules.id })
      .from(maintenanceSchedules)
      .where(
        and(
          eq(maintenanceSchedules.ownerId, ownerId),
          eq(maintenanceSchedules.vehicleId, vehicleId),
          inArray(maintenanceSchedules.id, ids)
        )
      );
    return rows.length === ids.length;
  }

  // ------------------------------------------------------------------------------------------
  // Service events

  private async eventsIn(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    eventId: string | null
  ): Promise<ServiceEventRecord[]> {
    const eventRows = await tx
      .select()
      .from(serviceEvents)
      .where(
        and(
          eq(serviceEvents.ownerId, ownerId),
          eq(serviceEvents.vehicleId, vehicleId),
          eventId ? eq(serviceEvents.id, eventId) : undefined
        )
      )
      .orderBy(
        desc(serviceEvents.occurredOn),
        desc(serviceEvents.createdAt),
        desc(serviceEvents.id)
      );
    if (eventRows.length === 0) return [];
    const ids = eventRows.map((row) => row.id);
    const [workRows, expenseRows] = await Promise.all([
      tx
        .select()
        .from(serviceEventWorkItems)
        .where(
          and(
            eq(serviceEventWorkItems.ownerId, ownerId),
            eq(serviceEventWorkItems.vehicleId, vehicleId),
            inArray(serviceEventWorkItems.eventId, ids)
          )
        )
        .orderBy(asc(serviceEventWorkItems.position)),
      tx
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            inArray(expenses.eventId, ids)
          )
        )
        .orderBy(asc(expenses.occurredOn), asc(expenses.createdAt))
    ]);
    return eventRows.map((row) => ({
      id: row.id,
      ownerId: row.ownerId,
      vehicleId: row.vehicleId,
      ownershipScope: row.ownershipScope,
      occurredOn: row.occurredOn,
      occurredOnLatest: row.occurredOnLatest,
      odometerKm: row.odometerKm,
      odometerPrecision: row.odometerPrecision,
      performer: row.performer,
      notes: row.notes,
      coverage: row.coverage,
      source: row.source,
      sourceReference: row.sourceReference,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      workItems: workRows
        .filter((item) => item.eventId === row.id)
        .map((item) => ({
          id: item.id,
          position: item.position,
          description: item.description,
          scheduleId: item.scheduleId,
          performed: item.performed
        })),
      expenses: expenseRows.filter((expense) => expense.eventId === row.id).map(toExpenseRecord)
    }));
  }

  async listEvents(ownerId: string, vehicleId: string): Promise<ServiceEventRecord[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return this.eventsIn(tx, ownerId, vehicleId, null);
    });
  }

  async findEvent(
    ownerId: string,
    vehicleId: string,
    eventId: string
  ): Promise<ServiceEventRecord | null> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const [event] = await this.eventsIn(tx, ownerId, vehicleId, eventId);
      return event ?? null;
    });
  }

  async findEventByIdempotencyKey(
    ownerId: string,
    idempotencyKey: string
  ): Promise<ServiceEventRecord | null> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const [row] = await tx
        .select({ id: serviceEvents.id, vehicleId: serviceEvents.vehicleId })
        .from(serviceEvents)
        .where(
          and(eq(serviceEvents.ownerId, ownerId), eq(serviceEvents.idempotencyKey, idempotencyKey))
        )
        .limit(1);
      if (!row) return null;
      const [event] = await this.eventsIn(tx, ownerId, row.vehicleId, row.id);
      return event ?? null;
    });
  }

  async findExpenseByIdempotencyKey(
    ownerId: string,
    idempotencyKey: string
  ): Promise<ExpenseRecord | null> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const [row] = await tx
        .select()
        .from(expenses)
        .where(and(eq(expenses.ownerId, ownerId), eq(expenses.idempotencyKey, idempotencyKey)))
        .limit(1);
      return row ? toExpenseRecord(row) : null;
    });
  }

  private async insertWorkItems(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    eventId: string,
    workItems: readonly WorkItemInput[]
  ): Promise<void> {
    if (workItems.length === 0) return;
    await tx.insert(serviceEventWorkItems).values(
      workItems.map((item, position) => ({
        ownerId,
        vehicleId,
        eventId,
        position,
        description: item.description,
        scheduleId: item.scheduleId,
        performed: item.performed
      }))
    );
  }

  private async lockEvent(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    eventId: string
  ): Promise<{ updatedAt: Date; occurredOn: string; occurredOnLatest: string | null } | null> {
    const [row] = await tx
      .select({
        updatedAt: serviceEvents.updatedAt,
        occurredOn: serviceEvents.occurredOn,
        occurredOnLatest: serviceEvents.occurredOnLatest
      })
      .from(serviceEvents)
      .where(
        and(
          eq(serviceEvents.ownerId, ownerId),
          eq(serviceEvents.vehicleId, vehicleId),
          eq(serviceEvents.id, eventId)
        )
      )
      .for("update")
      .limit(1);
    return row ?? null;
  }

  async createEvent(
    ownerId: string,
    vehicleId: string,
    input: ServiceEventCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ServiceEventRecord>>> {
    return this.inTransaction<CreatedResult<ServiceEventRecord>>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select({ id: serviceEvents.id, vehicleId: serviceEvents.vehicleId })
        .from(serviceEvents)
        .where(
          and(
            eq(serviceEvents.ownerId, ownerId),
            eq(serviceEvents.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      if (replay) {
        if (replay.vehicleId !== vehicleId) return { ok: false, error: "idempotency_conflict" };
        const [event] = await this.eventsIn(tx, ownerId, vehicleId, replay.id);
        if (!event) throw new Error("Replayed event could not be read back.");
        return { ok: true, value: { record: event, created: false } };
      }
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      if (!(await this.schedulesBelong(tx, ownerId, vehicleId, input.workItems)))
        return { ok: false, error: "invalid_schedule" };
      if (input.expense && input.ownershipScope === "previous_owner")
        return { ok: false, error: "previous_owner_costs" };
      const [event] = await tx
        .insert(serviceEvents)
        .values({
          ownerId,
          vehicleId,
          ownershipScope: input.ownershipScope,
          occurredOn: input.occurredOn,
          occurredOnLatest: input.occurredOnLatest,
          odometerKm: input.odometerKm,
          odometerPrecision: input.odometerPrecision,
          performer: input.performer,
          notes: input.notes,
          coverage: input.coverage,
          source: input.source,
          sourceReference: input.sourceReference,
          idempotencyKey: input.idempotencyKey
        })
        .returning({ id: serviceEvents.id });
      if (!event) throw new Error("Service event insert did not return a row.");
      await this.insertWorkItems(tx, ownerId, vehicleId, event.id, input.workItems);
      if (input.expense) {
        const [expense] = await tx
          .insert(expenses)
          .values({
            ownerId,
            vehicleId,
            occurredOn: input.occurredOn,
            occurredOnLatest: input.occurredOnLatest,
            category: input.expense.category,
            amountCents: input.expense.amountCents,
            amountPrecision: input.expense.amountPrecision,
            description: input.expense.description,
            eventId: event.id,
            source: input.source,
            sourceReference: input.sourceReference,
            idempotencyKey: input.idempotencyKey
          })
          .returning({ id: expenses.id });
        if (!expense) throw new Error("Expense insert did not return a row.");
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "expense.created",
          entityType: "expense",
          entityId: expense.id,
          safeSummary: `${
            input.expense.amountCents === null
              ? "Owner recorded an expense with an unknown amount for a service event."
              : "Owner recorded an expense for a service event."
          }${provenanceAuditSuffix({
            source: input.source,
            approximate:
              input.expense.amountPrecision === "approximate" || input.occurredOnLatest !== null
          })}`
        });
      }
      const linked = input.workItems.filter((item) => item.performed && item.scheduleId).length;
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "service_event.created",
        entityType: "service_event",
        entityId: event.id,
        safeSummary: `Owner recorded a service event with ${plural(input.workItems.length, "work item")} (${linked} performed against schedules).${provenanceAuditSuffix(
          {
            source: input.source,
            ownershipScope: input.ownershipScope,
            approximate:
              input.occurredOnLatest !== null || input.odometerPrecision === "approximate"
          }
        )}`
      });
      const [record] = await this.eventsIn(tx, ownerId, vehicleId, event.id);
      if (!record) throw new Error("Created event could not be read back.");
      return { ok: true, value: { record, created: true } };
    });
  }

  async updateEvent(
    ownerId: string,
    vehicleId: string,
    eventId: string,
    input: ServiceEventFields,
    options: EventUpdateOptions = {}
  ): Promise<MaintenanceResult<ServiceEventRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      // An expense edit locks its expense and then the event, so the expenses come first here too.
      const linked = options.moveExpenseDates
        ? await tx
            .select({
              id: expenses.id,
              occurredOn: expenses.occurredOn,
              occurredOnLatest: expenses.occurredOnLatest
            })
            .from(expenses)
            .where(
              and(
                eq(expenses.ownerId, ownerId),
                eq(expenses.vehicleId, vehicleId),
                eq(expenses.eventId, eventId)
              )
            )
            .orderBy(asc(expenses.id))
            .for("update")
        : [];
      const existing = await this.lockEvent(tx, ownerId, vehicleId, eventId);
      if (!existing) return { ok: false, error: "not_found" };
      if (recordChanged(existing, options.expectedUpdatedAt))
        return { ok: false, error: "record_changed" };
      if (!(await this.schedulesBelong(tx, ownerId, vehicleId, input.workItems)))
        return { ok: false, error: "invalid_schedule" };
      if (input.ownershipScope === "previous_owner") {
        // Expenses lock their event row through the scope FK; the event row is locked above.
        const [expense] = await tx
          .select({ id: expenses.id })
          .from(expenses)
          .where(
            and(
              eq(expenses.ownerId, ownerId),
              eq(expenses.vehicleId, vehicleId),
              eq(expenses.eventId, eventId)
            )
          )
          .limit(1);
        if (expense) return { ok: false, error: "previous_owner_costs" };
      }
      await tx
        .update(serviceEvents)
        .set({
          ownershipScope: input.ownershipScope,
          occurredOn: input.occurredOn,
          occurredOnLatest: input.occurredOnLatest,
          odometerKm: input.odometerKm,
          odometerPrecision: input.odometerPrecision,
          performer: input.performer,
          notes: input.notes,
          coverage: input.coverage,
          updatedAt: new Date()
        })
        .where(
          and(
            eq(serviceEvents.ownerId, ownerId),
            eq(serviceEvents.vehicleId, vehicleId),
            eq(serviceEvents.id, eventId)
          )
        );
      await tx
        .delete(serviceEventWorkItems)
        .where(
          and(
            eq(serviceEventWorkItems.ownerId, ownerId),
            eq(serviceEventWorkItems.vehicleId, vehicleId),
            eq(serviceEventWorkItems.eventId, eventId)
          )
        );
      await this.insertWorkItems(tx, ownerId, vehicleId, eventId, input.workItems);
      // Only the expenses that had the event's date: one paid on another day keeps its own.
      const moved = linked.filter(
        (expense) =>
          expense.occurredOn === existing.occurredOn &&
          expense.occurredOnLatest === existing.occurredOnLatest
      );
      if (moved.length > 0)
        await tx
          .update(expenses)
          .set({
            occurredOn: input.occurredOn,
            occurredOnLatest: input.occurredOnLatest,
            updatedAt: new Date()
          })
          .where(
            and(
              eq(expenses.ownerId, ownerId),
              eq(expenses.vehicleId, vehicleId),
              inArray(
                expenses.id,
                moved.map(({ id }) => id)
              )
            )
          );
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "service_event.updated",
        entityType: "service_event",
        entityId: eventId,
        safeSummary: `Owner edited a service event (${plural(input.workItems.length, "work item")}${moved.length > 0 ? `; ${plural(moved.length, "linked expense")} moved to its date` : ""}).${provenanceAuditSuffix(
          { source: "app", ownershipScope: input.ownershipScope }
        )}`
      });
      const [record] = await this.eventsIn(tx, ownerId, vehicleId, eventId);
      if (!record) throw new Error("Updated event could not be read back.");
      return { ok: true, value: record };
    });
  }

  /**
   * Deletes an event and its work items. Linked expenses are deleted with it only after explicit
   * confirmation; resolved action items are unlinked, never deleted. Attachment links of the
   * event and of the deleted expenses are removed; files left without any link are deleted only
   * with `confirmAttachmentDeletion` (their storage keys are returned for post-commit removal).
   */
  async deleteEvent(
    ownerId: string,
    vehicleId: string,
    eventId: string,
    confirmLinkedExpenseDeletion: boolean,
    confirmAttachmentDeletion = false
  ): Promise<MaintenanceResult<StoredDeletion<EventDeletion>>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      if (!(await this.lockEvent(tx, ownerId, vehicleId, eventId)))
        return { ok: false, error: "not_found" };
      const linkedExpenses = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.eventId, eventId)
          )
        )
        .for("update");
      if (linkedExpenses.length > 0 && !confirmLinkedExpenseDeletion)
        return { ok: false, error: "linked_expenses_confirmation_required" };
      const detached = await detachRecordsInTransaction(
        tx,
        ownerId,
        vehicleId,
        [
          { kind: "service_event", id: eventId },
          ...linkedExpenses.map((expense) => ({ kind: "expense" as const, id: expense.id }))
        ],
        confirmAttachmentDeletion
      );
      if (!detached.ok) return { ok: false, error: "attachment_deletion_confirmation_required" };
      if (linkedExpenses.length > 0)
        await tx
          .delete(expenses)
          .where(
            and(
              eq(expenses.ownerId, ownerId),
              eq(expenses.vehicleId, vehicleId),
              eq(expenses.eventId, eventId)
            )
          );
      const unlinked = await tx
        .update(actionItems)
        .set({ resolvedByEventId: null, updatedAt: new Date() })
        .where(
          and(
            eq(actionItems.ownerId, ownerId),
            eq(actionItems.vehicleId, vehicleId),
            eq(actionItems.resolvedByEventId, eventId)
          )
        )
        .returning({ id: actionItems.id });
      const removedWork = await tx
        .delete(serviceEventWorkItems)
        .where(
          and(
            eq(serviceEventWorkItems.ownerId, ownerId),
            eq(serviceEventWorkItems.vehicleId, vehicleId),
            eq(serviceEventWorkItems.eventId, eventId)
          )
        )
        .returning({ id: serviceEventWorkItems.id });
      await tx
        .delete(serviceEvents)
        .where(
          and(
            eq(serviceEvents.ownerId, ownerId),
            eq(serviceEvents.vehicleId, vehicleId),
            eq(serviceEvents.id, eventId)
          )
        );
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "service_event.deleted",
        entityType: "service_event",
        entityId: eventId,
        safeSummary: `Owner deleted a service event with ${plural(removedWork.length, "work item")} and ${plural(linkedExpenses.length, "linked expense")}; ${plural(unlinked.length, "resolved action item")} unlinked.${attachmentAuditSuffix(detached)}`
      });
      return {
        ok: true,
        value: {
          deletedExpenses: linkedExpenses.length,
          unlinkedActionItems: unlinked.length,
          deletedAttachments: detached.removedStorageKeys.length,
          removedStorageKeys: detached.removedStorageKeys
        }
      };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Expenses

  /** Error for linking an expense to this event: missing, or a previous owner's work. */
  private async expenseEventError(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    eventId: string | null
  ): Promise<"invalid_event" | "previous_owner_costs" | null> {
    if (eventId === null) return null;
    const [row] = await tx
      .select({ scope: serviceEvents.ownershipScope })
      .from(serviceEvents)
      .where(
        and(
          eq(serviceEvents.ownerId, ownerId),
          eq(serviceEvents.vehicleId, vehicleId),
          eq(serviceEvents.id, eventId)
        )
      )
      .for("share")
      .limit(1);
    if (!row) return "invalid_event";
    return row.scope === "previous_owner" ? "previous_owner_costs" : null;
  }

  /** M6: the tire set must be this vehicle's; share-locked so a concurrent delete waits. */
  private async tireSetBelongs(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    tireSetId: string | null
  ): Promise<boolean> {
    if (tireSetId === null) return true;
    const [row] = await tx
      .select({ id: tireSets.id })
      .from(tireSets)
      .where(
        and(
          eq(tireSets.ownerId, ownerId),
          eq(tireSets.vehicleId, vehicleId),
          eq(tireSets.id, tireSetId)
        )
      )
      .for("share")
      .limit(1);
    return Boolean(row);
  }

  /** M9: the modification must be this vehicle's; share-locked so a concurrent delete waits. */
  private async modificationBelongs(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    modificationId: string | null
  ): Promise<boolean> {
    if (modificationId === null) return true;
    const [row] = await tx
      .select({ id: modifications.id })
      .from(modifications)
      .where(
        and(
          eq(modifications.ownerId, ownerId),
          eq(modifications.vehicleId, vehicleId),
          eq(modifications.id, modificationId)
        )
      )
      .for("share")
      .limit(1);
    return Boolean(row);
  }

  /** M6/M9 links: one of tire set or modification, never a modification on fuel, same vehicle. */
  private async expenseLinksError(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    input: Pick<ExpenseFields, "category" | "tireSetId" | "modificationId">
  ): Promise<MaintenanceErrorCode | null> {
    const linkError = expenseLinkError(input);
    if (linkError) return linkError;
    if (!(await this.tireSetBelongs(tx, ownerId, vehicleId, input.tireSetId)))
      return "invalid_tire_set";
    if (!(await this.modificationBelongs(tx, ownerId, vehicleId, input.modificationId)))
      return "invalid_modification";
    return null;
  }

  private async eventBelongs(
    tx: Transaction,
    ownerId: string,
    vehicleId: string,
    eventId: string | null
  ): Promise<boolean> {
    if (eventId === null) return true;
    const [row] = await tx
      .select({ id: serviceEvents.id })
      .from(serviceEvents)
      .where(
        and(
          eq(serviceEvents.ownerId, ownerId),
          eq(serviceEvents.vehicleId, vehicleId),
          eq(serviceEvents.id, eventId)
        )
      )
      .for("share")
      .limit(1);
    return Boolean(row);
  }

  async listExpenses(ownerId: string, vehicleId: string): Promise<ExpenseRecord[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const rows = await tx
        .select()
        .from(expenses)
        .where(
          and(eq(expenses.ownerId, ownerId), eq(expenses.vehicleId, vehicleId), notRefuelOwned())
        )
        .orderBy(desc(expenses.occurredOn), desc(expenses.createdAt));
      return rows.map(toExpenseRecord);
    });
  }

  async createExpense(
    ownerId: string,
    vehicleId: string,
    input: ExpenseCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ExpenseRecord>>> {
    return this.inTransaction<CreatedResult<ExpenseRecord>>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select()
        .from(expenses)
        .where(
          and(eq(expenses.ownerId, ownerId), eq(expenses.idempotencyKey, input.idempotencyKey))
        )
        .limit(1);
      if (replay) {
        if (replay.vehicleId !== vehicleId) return { ok: false, error: "idempotency_conflict" };
        return { ok: true, value: { record: toExpenseRecord(replay), created: false } };
      }
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      const eventError = await this.expenseEventError(tx, ownerId, vehicleId, input.eventId);
      if (eventError) return { ok: false, error: eventError };
      const linkError = await this.expenseLinksError(tx, ownerId, vehicleId, input);
      if (linkError) return { ok: false, error: linkError };
      const [row] = await tx
        .insert(expenses)
        .values({
          ownerId,
          vehicleId,
          occurredOn: input.occurredOn,
          occurredOnLatest: input.occurredOnLatest,
          category: input.category,
          amountCents: input.amountCents,
          amountPrecision: input.amountPrecision,
          description: input.description,
          eventId: input.eventId,
          tireSetId: input.tireSetId,
          modificationId: input.modificationId,
          source: input.source,
          sourceReference: input.sourceReference,
          idempotencyKey: input.idempotencyKey
        })
        .returning();
      if (!row) throw new Error("Expense insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "expense.created",
        entityType: "expense",
        entityId: row.id,
        safeSummary: `Owner recorded ${input.eventId ? "an event-linked" : "a standalone"} expense${input.amountCents === null ? " with an unknown amount" : ""}.${provenanceAuditSuffix(
          {
            source: input.source,
            approximate: input.amountPrecision === "approximate" || input.occurredOnLatest !== null
          }
        )}`
      });
      return { ok: true, value: { record: toExpenseRecord(row), created: true } };
    });
  }

  async updateExpense(
    ownerId: string,
    vehicleId: string,
    expenseId: string,
    input: ExpenseFields,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<ExpenseRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      const [existing] = await tx
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.id, expenseId)
          )
        )
        .for("update")
        .limit(1);
      if (!existing) return { ok: false, error: "not_found" };
      if (recordChanged(existing, expectedUpdatedAt)) return { ok: false, error: "record_changed" };
      if (await isRefuelOwned(tx, ownerId, expenseId)) return { ok: false, error: "refuel_owned" };
      const eventError = await this.expenseEventError(tx, ownerId, vehicleId, input.eventId);
      if (eventError) return { ok: false, error: eventError };
      // After the refuel check, so a refuel's expense keeps answering 409 refuel_owned.
      const linkError = await this.expenseLinksError(tx, ownerId, vehicleId, input);
      if (linkError) return { ok: false, error: linkError };
      const [row] = await tx
        .update(expenses)
        .set({ ...input, updatedAt: new Date() })
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.id, expenseId)
          )
        )
        .returning();
      if (!row) throw new Error("Expense update did not return a row.");
      const changes = [
        existing.amountCents !== input.amountCents ? "amount" : null,
        existing.amountPrecision !== input.amountPrecision ? "amount precision" : null,
        existing.occurredOnLatest !== input.occurredOnLatest ? "date range" : null,
        existing.category !== input.category ? "category" : null,
        existing.occurredOn !== input.occurredOn ? "date" : null,
        existing.eventId !== input.eventId
          ? input.eventId
            ? "linked to an event"
            : "unlinked"
          : null,
        existing.description !== input.description ? "description" : null,
        existing.tireSetId !== input.tireSetId
          ? input.tireSetId
            ? "linked to a tire set"
            : "tire set unlinked"
          : null,
        existing.modificationId !== input.modificationId
          ? input.modificationId
            ? "linked to a modification"
            : "modification unlinked"
          : null
      ].filter((change): change is string => change !== null);
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "expense.updated",
        entityType: "expense",
        entityId: expenseId,
        safeSummary: `Owner edited an expense (${changes.length ? changes.join(", ") : "no changes"}).`
      });
      return { ok: true, value: toExpenseRecord(row) };
    });
  }

  /** Deletes an expense; files attached only to it are deleted with `confirmAttachmentDeletion`. */
  async deleteExpense(
    ownerId: string,
    vehicleId: string,
    expenseId: string,
    confirmAttachmentDeletion = false
  ): Promise<MaintenanceResult<StoredDeletion<RecordDeletion>>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      const [existing] = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.id, expenseId)
          )
        )
        .for("update")
        .limit(1);
      if (!existing) return { ok: false, error: "not_found" };
      if (await isRefuelOwned(tx, ownerId, expenseId)) return { ok: false, error: "refuel_owned" };
      const detached = await detachRecordsInTransaction(
        tx,
        ownerId,
        vehicleId,
        [{ kind: "expense", id: expenseId }],
        confirmAttachmentDeletion
      );
      if (!detached.ok) return { ok: false, error: "attachment_deletion_confirmation_required" };
      const deleted = await tx
        .delete(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.id, expenseId)
          )
        )
        .returning({ id: expenses.id, eventId: expenses.eventId });
      if (!deleted[0]) return { ok: false, error: "not_found" };
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "expense.deleted",
        entityType: "expense",
        entityId: expenseId,
        safeSummary: `Owner deleted ${deleted[0].eventId ? "an event-linked" : "a standalone"} expense.${attachmentAuditSuffix(detached)}`
      });
      return {
        ok: true,
        value: {
          deletedAttachments: detached.removedStorageKeys.length,
          removedStorageKeys: detached.removedStorageKeys
        }
      };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Action items

  async listActionItems(ownerId: string, vehicleId: string): Promise<ActionItemRecord[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const rows = await tx
        .select()
        .from(actionItems)
        .where(and(eq(actionItems.ownerId, ownerId), eq(actionItems.vehicleId, vehicleId)))
        .orderBy(desc(actionItems.createdAt), desc(actionItems.id));
      return rows.map(toActionItemRecord);
    });
  }

  async createActionItem(
    ownerId: string,
    vehicleId: string,
    input: ActionItemCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ActionItemRecord>>> {
    return this.inTransaction<CreatedResult<ActionItemRecord>>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select()
        .from(actionItems)
        .where(
          and(
            eq(actionItems.ownerId, ownerId),
            eq(actionItems.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      if (replay) {
        if (replay.vehicleId !== vehicleId) return { ok: false, error: "idempotency_conflict" };
        return { ok: true, value: { record: toActionItemRecord(replay), created: false } };
      }
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      if (input.resolvedByEventId !== null && input.status !== "completed")
        return { ok: false, error: "invalid_event" };
      if (!(await this.eventBelongs(tx, ownerId, vehicleId, input.resolvedByEventId)))
        return { ok: false, error: "invalid_event" };
      const now = new Date();
      const [row] = await tx
        .insert(actionItems)
        .values({
          ownerId,
          vehicleId,
          kind: input.kind,
          title: input.title,
          status: input.status,
          priority: input.priority,
          deadlineOn: input.deadlineOn,
          estimatedCostCents: input.estimatedCostCents,
          notes: input.notes,
          resolvedByEventId: input.resolvedByEventId,
          idempotencyKey: input.idempotencyKey,
          completedAt: input.status === "completed" ? now : null
        })
        .returning();
      if (!row) throw new Error("Action item insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "action_item.created",
        entityType: "action_item",
        entityId: row.id,
        safeSummary: `Owner created ${input.kind === "issue" ? "an issue" : "a task"} action item.`
      });
      return { ok: true, value: { record: toActionItemRecord(row), created: true } };
    });
  }

  async updateActionItem(
    ownerId: string,
    vehicleId: string,
    itemId: string,
    input: ActionItemFields,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<ActionItemRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      const [existing] = await tx
        .select()
        .from(actionItems)
        .where(
          and(
            eq(actionItems.ownerId, ownerId),
            eq(actionItems.vehicleId, vehicleId),
            eq(actionItems.id, itemId)
          )
        )
        .for("update")
        .limit(1);
      if (!existing) return { ok: false, error: "not_found" };
      if (recordChanged(existing, expectedUpdatedAt)) return { ok: false, error: "record_changed" };
      if (input.resolvedByEventId !== null && input.status !== "completed")
        return { ok: false, error: "invalid_event" };
      if (!(await this.eventBelongs(tx, ownerId, vehicleId, input.resolvedByEventId)))
        return { ok: false, error: "invalid_event" };
      const now = new Date();
      const [row] = await tx
        .update(actionItems)
        .set({
          ...input,
          completedAt: input.status === "completed" ? (existing.completedAt ?? now) : null,
          updatedAt: now
        })
        .where(
          and(
            eq(actionItems.ownerId, ownerId),
            eq(actionItems.vehicleId, vehicleId),
            eq(actionItems.id, itemId)
          )
        )
        .returning();
      if (!row) throw new Error("Action item update did not return a row.");
      const summary =
        input.status === "completed" && existing.status !== "completed"
          ? input.resolvedByEventId
            ? "Owner completed an action item and linked a resolving event."
            : "Owner completed an action item."
          : existing.status === "completed" && input.status !== "completed"
            ? "Owner reopened an action item."
            : "Owner edited an action item.";
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "action_item.updated",
        entityType: "action_item",
        entityId: itemId,
        safeSummary: summary
      });
      return { ok: true, value: toActionItemRecord(row) };
    });
  }

  /** Deletes an action item; files attached only to it are deleted with confirmation. */
  async deleteActionItem(
    ownerId: string,
    vehicleId: string,
    itemId: string,
    confirmAttachmentDeletion = false
  ): Promise<MaintenanceResult<StoredDeletion<RecordDeletion>>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      const [existing] = await tx
        .select({ id: actionItems.id })
        .from(actionItems)
        .where(
          and(
            eq(actionItems.ownerId, ownerId),
            eq(actionItems.vehicleId, vehicleId),
            eq(actionItems.id, itemId)
          )
        )
        .for("update")
        .limit(1);
      if (!existing) return { ok: false, error: "not_found" };
      const detached = await detachRecordsInTransaction(
        tx,
        ownerId,
        vehicleId,
        [{ kind: "action_item", id: itemId }],
        confirmAttachmentDeletion
      );
      if (!detached.ok) return { ok: false, error: "attachment_deletion_confirmation_required" };
      const deleted = await tx
        .delete(actionItems)
        .where(
          and(
            eq(actionItems.ownerId, ownerId),
            eq(actionItems.vehicleId, vehicleId),
            eq(actionItems.id, itemId)
          )
        )
        .returning({ id: actionItems.id });
      if (!deleted[0]) return { ok: false, error: "not_found" };
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "action_item.deleted",
        entityType: "action_item",
        entityId: itemId,
        safeSummary: `Owner deleted an action item.${attachmentAuditSuffix(detached)}`
      });
      return {
        ok: true,
        value: {
          deletedAttachments: detached.removedStorageKeys.length,
          removedStorageKeys: detached.removedStorageKeys
        }
      };
    });
  }
}
