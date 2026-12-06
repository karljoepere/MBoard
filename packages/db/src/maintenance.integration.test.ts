import { randomUUID } from "node:crypto";

import {
  MaintenanceService,
  VinPolicyError,
  type ApplicationPrincipal,
  type ServiceEventCreateInput,
  type VehicleWrite
} from "@mboard/domain";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { MaintenanceRepository } from "./maintenance-repository";
import { GarageRepository, OdometerRepository } from "./repositories";
import {
  actionItems,
  auditRecords,
  bmwConnections,
  bmwVehicleLinks,
  expenses,
  maintenanceSchedules,
  serviceEventWorkItems,
  serviceEvents,
  users
} from "./schema";

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("Maintenance integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Maintenance integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Maintenance integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Maintenance integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());
const garage = new GarageRepository(runtime.db);
const odometer = new OdometerRepository(runtime.db);
const repository = new MaintenanceRepository(runtime.db);
// A fixed synthetic clock keeps calendar status deterministic.
const service = new MaintenanceService(
  garage,
  odometer,
  repository,
  () => new Date("2026-06-15T09:00:00Z")
);

const ownerA = randomUUID();
const ownerB = randomUUID();
const vinOwner = randomUUID();
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});

const vehicleWrite = (model: string, vin: string | null = null): VehicleWrite => ({
  registrationNumber: null,
  vin,
  model,
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: null,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
});

const eventInput = (overrides: Partial<ServiceEventCreateInput> = {}): ServiceEventCreateInput => ({
  ownershipScope: "owner",
  occurredOn: "2026-05-02",
  occurredOnLatest: null,
  odometerKm: 41_200,
  odometerPrecision: "exact",
  coverage: "none",
  source: "app",
  sourceReference: null,
  performer: "Synthetic Workshop",
  notes: "Synthetic private note that must never reach the audit log",
  workItems: [],
  idempotencyKey: randomUUID(),
  expense: null,
  ...overrides
});

let vehicleA = "";
let secondVehicleA = "";
let vehicleB = "";

beforeAll(async () => {
  await administrative.db.insert(users).values(
    [ownerA, ownerB, vinOwner].map((id, index) => ({
      id,
      email: `maintenance-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Maintenance Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = (await garage.create(ownerA, vehicleWrite("Synthetic A"))).id;
  secondVehicleA = (await garage.create(ownerA, vehicleWrite("Synthetic A2"))).id;
  vehicleB = (await garage.create(ownerB, vehicleWrite("Synthetic B"))).id;
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

async function createSchedule(
  ownerId: string,
  vehicleId: string,
  km: number | null,
  months: number | null
) {
  const result = await repository.createSchedule(ownerId, vehicleId, {
    type: { kind: "new_custom", name: `Synthetic type ${randomUUID().slice(0, 6)}` },
    intervalKm: km,
    intervalMonths: months,
    notes: null,
    baselineOn: null,
    baselineKm: null
  });
  if (!result.ok) throw new Error(`Schedule fixture failed: ${result.error}`);
  return result.value;
}

describe("maintenance schedules", () => {
  it("creates catalogue and custom schedules with one active schedule per vehicle and type", async () => {
    const first = await service.createSchedule(principal(ownerA), vehicleA, {
      type: { kind: "catalogue", key: "brake_fluid" },
      intervalKm: null,
      intervalMonths: 20,
      notes: null,
      baselineOn: "2025-03-10",
      baselineKm: null
    });
    expect(first).toMatchObject({
      ok: true,
      value: { type: { kind: "catalogue", key: "brake_fluid" } }
    });
    expect(
      await service.createSchedule(principal(ownerA), vehicleA, {
        type: { kind: "catalogue", key: "brake_fluid" },
        intervalKm: 10_000,
        intervalMonths: null,
        notes: null,
        baselineOn: null,
        baselineKm: null
      })
    ).toEqual({ ok: false, error: "duplicate_active_schedule" });
    // The same type on another vehicle is independent.
    expect(
      (
        await service.createSchedule(principal(ownerA), secondVehicleA, {
          type: { kind: "catalogue", key: "brake_fluid" },
          intervalKm: null,
          intervalMonths: 20,
          notes: null,
          baselineOn: null,
          baselineKm: null
        })
      ).ok
    ).toBe(true);

    if (!first.ok) throw new Error("unreachable");
    const deactivated = await service.updateSchedule(principal(ownerA), vehicleA, first.value.id, {
      intervalKm: null,
      intervalMonths: 20,
      notes: null,
      active: false,
      baselineOn: null,
      baselineKm: null
    });
    expect(deactivated).toMatchObject({ ok: true, value: { active: false, baselineOn: null } });
    const replacement = await service.createSchedule(principal(ownerA), vehicleA, {
      type: { kind: "catalogue", key: "brake_fluid" },
      intervalKm: null,
      intervalMonths: 18,
      notes: null,
      baselineOn: null,
      baselineKm: null
    });
    expect(replacement.ok).toBe(true);
    expect(
      await service.updateSchedule(principal(ownerA), vehicleA, first.value.id, {
        intervalKm: null,
        intervalMonths: 20,
        notes: null,
        active: true,
        baselineOn: null,
        baselineKm: null
      })
    ).toEqual({ ok: false, error: "duplicate_active_schedule" });

    const customOne = await service.createSchedule(principal(ownerA), vehicleA, {
      type: { kind: "new_custom", name: "Synthetic Intake Clean" },
      intervalKm: 12_000,
      intervalMonths: null,
      notes: null,
      baselineOn: null,
      baselineKm: null
    });
    expect(customOne).toMatchObject({
      ok: true,
      value: { type: { kind: "custom", name: "Synthetic Intake Clean" } }
    });
    // A case-insensitive duplicate name reuses the owner's custom type, so it is a duplicate.
    expect(
      await service.createSchedule(principal(ownerA), vehicleA, {
        type: { kind: "new_custom", name: "synthetic intake clean" },
        intervalKm: 12_000,
        intervalMonths: null,
        notes: null,
        baselineOn: null,
        baselineKm: null
      })
    ).toEqual({ ok: false, error: "duplicate_active_schedule" });
    const types = await service.types(principal(ownerA));
    expect(
      types.filter((type) => type.name.toLowerCase() === "synthetic intake clean")
    ).toHaveLength(1);
    expect(await service.types(principal(ownerB))).toEqual([]);
  });

  it("rejects a future baseline and keeps a manual baseline distinct from events", async () => {
    expect(
      await service.createSchedule(principal(ownerA), vehicleA, {
        type: { kind: "catalogue", key: "air_filter" },
        intervalKm: 15_000,
        intervalMonths: null,
        notes: null,
        baselineOn: "2026-06-16",
        baselineKm: null
      })
    ).toEqual({ ok: false, error: "future_date" });
    const created = await service.createSchedule(principal(ownerA), vehicleA, {
      type: { kind: "catalogue", key: "air_filter" },
      intervalKm: 15_000,
      intervalMonths: null,
      notes: null,
      baselineOn: null,
      baselineKm: 30_000
    });
    expect(created.ok).toBe(true);
    await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicleA,
      km: 44_600,
      measuredAt: new Date("2026-06-01T08:00:00Z")
    });
    const view = await service.view(principal(ownerA), vehicleA);
    const air = view?.active.find(
      (item) => item.schedule.type.kind === "catalogue" && item.schedule.type.key === "air_filter"
    );
    expect(air?.evaluation).toMatchObject({
      status: "approaching",
      lastPerformed: { source: "baseline", km: 30_000 },
      distance: { nextDueKm: 45_000, remainingKm: 400 }
    });
    expect(
      (
        await administrative.db
          .select()
          .from(serviceEvents)
          .where(eq(serviceEvents.vehicleId, vehicleA))
      ).length
    ).toBe(0);
  });
});

describe("service events", () => {
  it("creates an event, work items and one expense in a single transaction and replays idempotently", async () => {
    const oil = await createSchedule(ownerA, vehicleA, 8_000, 12);
    const plugs = await createSchedule(ownerA, vehicleA, 50_000, null);
    const input = eventInput({
      workItems: [
        { description: "Synthetic oil and filter", scheduleId: oil.id, performed: true },
        { description: "Synthetic plug inspection", scheduleId: plugs.id, performed: false },
        { description: "Synthetic wiper blades", scheduleId: null, performed: true }
      ],
      expense: {
        category: "maintenance",
        amountCents: 18_950,
        amountPrecision: "exact",
        description: "Synthetic invoice"
      }
    });
    const created = await service.createEvent(principal(ownerA), vehicleA, input);
    expect(created).toMatchObject({ ok: true, value: { created: true } });
    if (!created.ok) throw new Error("unreachable");
    const event = created.value.record;
    expect(event.workItems.map((item) => item.position)).toEqual([0, 1, 2]);
    expect(event.expenses).toHaveLength(1);
    expect(event.expenses[0]).toMatchObject({
      amountCents: 18_950,
      eventId: event.id,
      occurredOn: "2026-05-02"
    });

    const replay = await service.createEvent(principal(ownerA), vehicleA, input);
    expect(replay).toMatchObject({ ok: true, value: { created: false, record: { id: event.id } } });
    const concurrentKey = randomUUID();
    const concurrent = await Promise.all(
      [0, 1, 2].map(() =>
        service.createEvent(
          principal(ownerA),
          vehicleA,
          eventInput({ idempotencyKey: concurrentKey })
        )
      )
    );
    expect(concurrent.filter((result) => result.ok && result.value.created)).toHaveLength(1);
    const keyed = await administrative.db
      .select({ id: serviceEvents.id })
      .from(serviceEvents)
      .where(eq(serviceEvents.idempotencyKey, concurrentKey));
    expect(keyed).toHaveLength(1);
    expect(
      await administrative.db.select().from(expenses).where(eq(expenses.eventId, event.id))
    ).toHaveLength(1);
    // The same key reused for another vehicle is a conflict, not a silent replay.
    expect(await service.createEvent(principal(ownerA), secondVehicleA, input)).toEqual({
      ok: false,
      error: "idempotency_conflict"
    });

    // The event odometer is stored on the event only, never in odometer history.
    const history = await odometer.history(ownerA, vehicleA);
    expect(history.some((reading) => reading.km === 41_200)).toBe(false);

    // Only the performed, linked work item resets its schedule.
    const view = await service.view(principal(ownerA), vehicleA);
    const oilView = view?.active.find((item) => item.schedule.id === oil.id);
    const plugsView = view?.active.find((item) => item.schedule.id === plugs.id);
    expect(oilView?.evaluation.lastPerformed).toMatchObject({ source: "event", eventId: event.id });
    expect(plugsView?.evaluation.status).toBe("unknown");

    const audits = await administrative.db
      .select()
      .from(auditRecords)
      .where(and(eq(auditRecords.ownerId, ownerA), eq(auditRecords.entityId, event.id)));
    expect(audits.map((row) => row.action)).toEqual(["service_event.created"]);
    for (const row of await administrative.db
      .select()
      .from(auditRecords)
      .where(eq(auditRecords.ownerId, ownerA)))
      expect(row.safeSummary ?? "").not.toMatch(/Synthetic (private|Workshop|invoice|oil)/);
  });

  it("rolls back the event and work items when the expense insert fails", async () => {
    const key = randomUUID();
    await expect(
      repository.createEvent(ownerA, vehicleA, {
        ...eventInput({ idempotencyKey: key }),
        workItems: [{ description: "Synthetic rollback item", scheduleId: null, performed: true }],
        expense: {
          category: "maintenance",
          amountCents: -1,
          amountPrecision: "exact",
          description: null
        }
      })
    ).rejects.toThrow();
    expect(
      await administrative.db
        .select()
        .from(serviceEvents)
        .where(eq(serviceEvents.idempotencyKey, key))
    ).toHaveLength(0);
    expect(
      await administrative.db
        .select()
        .from(serviceEventWorkItems)
        .where(eq(serviceEventWorkItems.description, "Synthetic rollback item"))
    ).toHaveLength(0);
  });

  it("edits and deletes with confirmation, unlinks resolved items and recalculates status", async () => {
    const schedule = await createSchedule(ownerA, secondVehicleA, 6_000, null);
    await service.updateSchedule(principal(ownerA), secondVehicleA, schedule.id, {
      intervalKm: 6_000,
      intervalMonths: null,
      notes: null,
      active: true,
      baselineOn: null,
      baselineKm: 10_000
    });
    const older = await service.createEvent(
      principal(ownerA),
      secondVehicleA,
      eventInput({
        occurredOn: "2026-01-05",
        odometerKm: 16_000,
        workItems: [
          { description: "Synthetic service 1", scheduleId: schedule.id, performed: true }
        ]
      })
    );
    const newest = await service.createEvent(
      principal(ownerA),
      secondVehicleA,
      eventInput({
        occurredOn: "2026-04-05",
        odometerKm: 22_000,
        workItems: [
          { description: "Synthetic service 2", scheduleId: schedule.id, performed: true }
        ],
        expense: {
          category: "repairs",
          amountCents: null,
          amountPrecision: "exact",
          description: null
        }
      })
    );
    if (!older.ok || !newest.ok) throw new Error("event fixtures failed");
    const newestId = newest.value.record.id;
    const lastFor = async () =>
      (await service.view(principal(ownerA), secondVehicleA))?.active.find(
        (item) => item.schedule.id === schedule.id
      )?.evaluation.lastPerformed;
    expect(await lastFor()).toMatchObject({ eventId: newestId, km: 22_000 });

    const item = await service.createActionItem(principal(ownerA), secondVehicleA, {
      kind: "issue",
      title: "Synthetic squeak",
      status: "completed",
      priority: "high",
      deadlineOn: null,
      estimatedCostCents: 5_000,
      notes: null,
      resolvedByEventId: newestId,
      idempotencyKey: randomUUID()
    });
    expect(item).toMatchObject({ ok: true, value: { record: { resolvedByEventId: newestId } } });

    const edited = await service.updateEvent(principal(ownerA), secondVehicleA, newestId, {
      ownershipScope: "owner",
      occurredOn: "2026-04-06",
      occurredOnLatest: null,
      odometerKm: 22_100,
      odometerPrecision: "exact",
      performer: null,
      notes: null,
      coverage: "none",
      workItems: [
        { description: "Synthetic service 2 corrected", scheduleId: schedule.id, performed: true },
        { description: "Synthetic extra", scheduleId: null, performed: true }
      ]
    });
    expect(edited).toMatchObject({
      ok: true,
      value: { occurredOn: "2026-04-06", workItems: [{ position: 0 }, { position: 1 }] }
    });
    expect(await lastFor()).toMatchObject({ eventId: newestId, km: 22_100 });

    expect(await service.deleteEvent(principal(ownerA), secondVehicleA, newestId, false)).toEqual({
      ok: false,
      error: "linked_expenses_confirmation_required"
    });
    expect(
      await administrative.db.select().from(serviceEvents).where(eq(serviceEvents.id, newestId))
    ).toHaveLength(1);
    expect(await service.deleteEvent(principal(ownerA), secondVehicleA, newestId, true)).toEqual({
      ok: true,
      value: { deletedExpenses: 1, unlinkedActionItems: 1, deletedAttachments: 0 }
    });
    expect(
      await administrative.db.select().from(expenses).where(eq(expenses.eventId, newestId))
    ).toHaveLength(0);
    expect(
      await administrative.db
        .select()
        .from(serviceEventWorkItems)
        .where(eq(serviceEventWorkItems.eventId, newestId))
    ).toHaveLength(0);
    const [unlinked] = await administrative.db
      .select()
      .from(actionItems)
      .where(eq(actionItems.title, "Synthetic squeak"));
    expect(unlinked).toMatchObject({ resolvedByEventId: null, status: "completed" });
    expect(await lastFor()).toMatchObject({ eventId: older.value.record.id, km: 16_000 });

    expect(
      await service.deleteEvent(principal(ownerA), secondVehicleA, older.value.record.id, false)
    ).toMatchObject({
      ok: true
    });
    expect(await lastFor()).toMatchObject({ source: "baseline", km: 10_000 });

    const actions = (
      await administrative.db
        .select({ action: auditRecords.action, summary: auditRecords.safeSummary })
        .from(auditRecords)
        .where(eq(auditRecords.entityId, newestId))
    ).map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "service_event.created",
        "service_event.updated",
        "service_event.deleted"
      ])
    );
  });
});

describe("expenses and action items", () => {
  it("records standalone expenses with unknown amounts, edits and deletes them with audit", async () => {
    const created = await service.createExpense(principal(ownerA), vehicleA, {
      occurredOn: "2026-03-01",
      occurredOnLatest: null,
      category: "insurance",
      amountCents: null,
      amountPrecision: "exact",
      description: "Synthetic insurer",
      eventId: null,
      tireSetId: null,
      modificationId: null,
      source: "app",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    expect(created).toMatchObject({
      ok: true,
      value: { created: true, record: { amountCents: null } }
    });
    if (!created.ok) throw new Error("unreachable");
    const id = created.value.record.id;
    expect(
      await service.updateExpense(principal(ownerA), vehicleA, id, {
        occurredOn: "2026-03-01",
        occurredOnLatest: null,
        category: "insurance",
        amountCents: 0,
        amountPrecision: "exact",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: null
      })
    ).toMatchObject({ ok: true, value: { amountCents: 0 } });
    const history = await service.history(principal(ownerA), vehicleA, {
      type: "expenses",
      category: "insurance",
      from: null,
      to: null
    });
    expect(history?.costs).toEqual({
      recordedCents: 0,
      knownCount: 1,
      approximateCount: 0,
      unknownCount: 0
    });
    expect(await service.deleteExpense(principal(ownerA), vehicleA, id)).toEqual({
      ok: true,
      value: { deletedAttachments: 0 }
    });
    expect(await service.deleteExpense(principal(ownerA), vehicleA, id)).toEqual({
      ok: false,
      error: "not_found"
    });
    const actions = (
      await administrative.db.select().from(auditRecords).where(eq(auditRecords.entityId, id))
    ).map((row) => row.action);
    expect(actions.sort()).toEqual(["expense.created", "expense.deleted", "expense.updated"]);
  });

  it("enforces completion and resolution rules for action items", async () => {
    const created = await service.createActionItem(principal(ownerA), vehicleA, {
      kind: "task",
      title: "Synthetic task",
      status: "open",
      priority: "low",
      deadlineOn: "2026-12-01",
      estimatedCostCents: null,
      notes: null,
      resolvedByEventId: null,
      idempotencyKey: randomUUID()
    });
    if (!created.ok) throw new Error("fixture failed");
    const id = created.value.record.id;
    expect(created.value.record.completedAt).toBeNull();
    const event = await service.createEvent(principal(ownerA), vehicleA, eventInput());
    if (!event.ok) throw new Error("fixture failed");
    const base = {
      kind: "task" as const,
      title: "Synthetic task",
      priority: "low" as const,
      deadlineOn: null,
      estimatedCostCents: null,
      notes: null
    };
    expect(
      await service.updateActionItem(principal(ownerA), vehicleA, id, {
        ...base,
        status: "open",
        resolvedByEventId: event.value.record.id
      })
    ).toEqual({ ok: false, error: "invalid_event" });
    const closed = await service.updateActionItem(principal(ownerA), vehicleA, id, {
      ...base,
      status: "completed",
      resolvedByEventId: event.value.record.id
    });
    expect(closed).toMatchObject({ ok: true, value: { status: "completed" } });
    if (!closed.ok) throw new Error("unreachable");
    expect(closed.value.completedAt).toBeInstanceOf(Date);
    const reopened = await service.updateActionItem(principal(ownerA), vehicleA, id, {
      ...base,
      status: "in_progress",
      resolvedByEventId: null
    });
    expect(reopened).toMatchObject({ ok: true, value: { completedAt: null } });
    expect(await service.deleteActionItem(principal(ownerA), vehicleA, id)).toEqual({
      ok: true,
      value: { deletedAttachments: 0 }
    });
  });
});

describe("tenant isolation for maintenance and history", () => {
  it("treats foreign and guessed identifiers exactly like nonexistent ones", async () => {
    const schedule = await createSchedule(ownerA, vehicleA, 5_000, null);
    const event = await service.createEvent(
      principal(ownerA),
      vehicleA,
      eventInput({
        expense: {
          category: "maintenance",
          amountCents: 1_234,
          amountPrecision: "exact",
          description: null
        }
      })
    );
    if (!event.ok) throw new Error("fixture failed");
    const eventId = event.value.record.id;
    const expenseId = event.value.record.expenses[0]?.id ?? "";
    const item = await service.createActionItem(principal(ownerA), vehicleA, {
      kind: "issue",
      title: "Synthetic private issue",
      status: "open",
      priority: "medium",
      deadlineOn: null,
      estimatedCostCents: null,
      notes: null,
      resolvedByEventId: null,
      idempotencyKey: randomUUID()
    });
    if (!item.ok) throw new Error("fixture failed");
    const attacker = principal(ownerB);

    // Through the attacker's own vehicle path with the victim's child IDs.
    expect(await service.event(attacker, vehicleB, eventId)).toBeNull();
    expect(
      await service.updateEvent(attacker, vehicleB, eventId, {
        ownershipScope: "owner",
        occurredOn: "2026-01-01",
        occurredOnLatest: null,
        odometerKm: null,
        odometerPrecision: null,
        performer: null,
        notes: null,
        coverage: "none",
        workItems: []
      })
    ).toEqual({ ok: false, error: "not_found" });
    expect(await service.deleteEvent(attacker, vehicleB, eventId, true)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.deleteExpense(attacker, vehicleB, expenseId)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.deleteActionItem(attacker, vehicleB, item.value.record.id)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(
      await service.updateSchedule(attacker, vehicleB, schedule.id, {
        intervalKm: 1,
        intervalMonths: null,
        notes: null,
        active: true,
        baselineOn: null,
        baselineKm: null
      })
    ).toEqual({ ok: false, error: "not_found" });

    // Through the victim's vehicle ID directly.
    expect(await service.view(attacker, vehicleA)).toBeNull();
    expect(await service.history(attacker, vehicleA)).toBeNull();
    expect(await service.events(attacker, vehicleA)).toEqual([]);
    expect(await service.expenses(attacker, vehicleA)).toEqual([]);
    expect(await service.actionItems(attacker, vehicleA)).toEqual([]);
    expect(await service.createEvent(attacker, vehicleA, eventInput())).toEqual({
      ok: false,
      error: "not_found"
    });

    // Repository level, bypassing the service: owner B's context still sees nothing of A.
    expect(await repository.findEvent(ownerB, vehicleA, eventId)).toBeNull();
    expect(await repository.listSchedules(ownerB, vehicleA)).toEqual([]);
    expect(await repository.deleteExpense(ownerB, vehicleA, expenseId)).toEqual({
      ok: false,
      error: "not_found"
    });

    // Forged composite references: the victim's schedule or event under the attacker's vehicle.
    expect(
      await repository.createEvent(
        ownerB,
        vehicleB,
        eventInput({
          workItems: [{ description: "Forged", scheduleId: schedule.id, performed: true }]
        })
      )
    ).toEqual({ ok: false, error: "invalid_schedule" });
    expect(
      await repository.createExpense(ownerB, vehicleB, {
        occurredOn: "2026-01-01",
        occurredOnLatest: null,
        category: "other",
        amountCents: 1,
        amountPrecision: "exact",
        description: null,
        eventId,
        tireSetId: null,
        modificationId: null,
        source: "app",
        sourceReference: null,
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "invalid_event" });
    // The same owner's other vehicle cannot borrow this vehicle's schedule or event either.
    expect(
      await repository.createEvent(
        ownerA,
        secondVehicleA,
        eventInput({
          workItems: [{ description: "Cross-vehicle", scheduleId: schedule.id, performed: true }]
        })
      )
    ).toEqual({ ok: false, error: "invalid_schedule" });
    expect(
      await repository.createActionItem(ownerA, secondVehicleA, {
        kind: "task",
        title: "Cross-vehicle",
        status: "completed",
        priority: "low",
        deadlineOn: null,
        estimatedCostCents: null,
        notes: null,
        resolvedByEventId: eventId,
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "invalid_event" });
  });

  it("enforces forced RLS and composite foreign keys at the database boundary", async () => {
    const schedule = await createSchedule(ownerA, vehicleA, 3_000, null);
    for (const table of [
      "maintenance_custom_types",
      "maintenance_schedules",
      "service_events",
      "service_event_work_items",
      "expenses",
      "action_items"
    ]) {
      const leaked = await runtime.db.execute(
        sql`select count(*)::int as count from ${sql.identifier(table)}`
      );
      expect(leaked.rows[0], table).toEqual({ count: 0 });
    }
    // Owner B's context cannot write a row for owner A.
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerB}, true)`);
        await tx.insert(serviceEvents).values({
          ownerId: ownerA,
          vehicleId: vehicleA,
          occurredOn: "2026-01-01",
          idempotencyKey: randomUUID()
        });
      })
    ).rejects.toThrow();
    // Owner B's own row cannot reference A's vehicle or schedule through a composite key.
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerB}, true)`);
        await tx.insert(maintenanceSchedules).values({
          ownerId: ownerB,
          vehicleId: vehicleA,
          catalogueKey: "other",
          intervalKm: 1
        });
      })
    ).rejects.toThrow();
    const [eventB] = await runtime.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerB}, true)`);
      return tx
        .insert(serviceEvents)
        .values({
          ownerId: ownerB,
          vehicleId: vehicleB,
          occurredOn: "2026-01-01",
          idempotencyKey: randomUUID()
        })
        .returning({ id: serviceEvents.id });
    });
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerB}, true)`);
        await tx.insert(serviceEventWorkItems).values({
          ownerId: ownerB,
          vehicleId: vehicleB,
          eventId: eventB?.id ?? "",
          position: 0,
          description: "Forged schedule link",
          scheduleId: schedule.id
        });
      })
    ).rejects.toThrow();
    // A raw event delete cannot silently cascade money rows.
    const [eventWithExpense] = await runtime.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerB}, true)`);
      await tx.insert(expenses).values({
        ownerId: ownerB,
        vehicleId: vehicleB,
        occurredOn: "2026-01-01",
        category: "other",
        amountCents: 100,
        eventId: eventB?.id ?? "",
        idempotencyKey: randomUUID()
      });
      return [eventB];
    });
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerB}, true)`);
        await tx.delete(serviceEvents).where(eq(serviceEvents.id, eventWithExpense?.id ?? ""));
      })
    ).rejects.toThrow();
    // Constraints reject negative amounts and blank titles.
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerB}, true)`);
        await tx.insert(actionItems).values({
          ownerId: ownerB,
          vehicleId: vehicleB,
          kind: "task",
          title: "   ",
          idempotencyKey: randomUUID()
        });
      })
    ).rejects.toThrow();
  });

  it("grants the web runtime only the needed privileges and the worker none", async () => {
    const tables = [
      "maintenance_custom_types",
      "maintenance_schedules",
      "service_events",
      "service_event_work_items",
      "expenses",
      "action_items"
    ];
    const privileges = async (db: typeof runtime.db) =>
      Object.fromEntries(
        await Promise.all(
          tables.map(async (table) => {
            const result = await db.execute<{
              s: boolean;
              i: boolean;
              u: boolean;
              d: boolean;
            }>(sql`select
              has_table_privilege(current_user, ${table}, 'SELECT') as s,
              has_table_privilege(current_user, ${table}, 'INSERT') as i,
              has_table_privilege(current_user, ${table}, 'UPDATE') as u,
              has_table_privilege(current_user, ${table}, 'DELETE') as d`);
            const row = result.rows[0];
            return [
              table,
              `${row?.s ? "S" : "-"}${row?.i ? "I" : "-"}${row?.u ? "U" : "-"}${row?.d ? "D" : "-"}`
            ];
          })
        )
      );
    expect(await privileges(runtime.db)).toEqual({
      maintenance_custom_types: "SI--",
      maintenance_schedules: "SIU-",
      service_events: "SIUD",
      service_event_work_items: "SI-D",
      expenses: "SIUD",
      action_items: "SIUD"
    });
    expect(await privileges(worker.db)).toEqual(
      Object.fromEntries(tables.map((table) => [table, "----"]))
    );
  });
});

describe("vehicle identity integrity", () => {
  it("locks a BMW-verified VIN, including with a disabled personal link, but not for mock links", async () => {
    const verifiedVin = "WBAVXNLK000000001";
    const vehicle = await garage.create(vinOwner, vehicleWrite("Synthetic VIN car", verifiedVin));
    const connectionId = randomUUID();
    await administrative.db.insert(bmwConnections).values({
      id: connectionId,
      ownerId: vinOwner,
      providerMode: "personal",
      status: "disconnected",
      liveEnabled: false,
      personalOwnerHash: `synthetic-vin-${connectionId.slice(0, 8)}`
    });
    await administrative.db.insert(bmwVehicleLinks).values({
      ownerId: vinOwner,
      vehicleId: vehicle.id,
      providerMode: "personal",
      connectionId,
      externalVin: verifiedVin,
      enabled: false,
      verifiedAt: new Date("2026-11-27T00:00:00Z")
    });
    const attempt = (vin: string | null, confirmVinCorrection?: boolean) =>
      garage.update(
        vinOwner,
        vehicle.id,
        { ...vehicleWrite("Synthetic VIN car"), vin },
        confirmVinCorrection === undefined ? {} : { confirmVinCorrection }
      );
    await expect(attempt("WBAVXNLK000000002", true)).rejects.toMatchObject({
      name: "VinPolicyError",
      decision: "locked"
    });
    await expect(attempt(null, true)).rejects.toBeInstanceOf(VinPolicyError);
    // Unchanged VIN and other identity edits remain possible.
    expect((await attempt(verifiedVin.toLowerCase()))?.vin).toBe(verifiedVin);
    const [stored] = await administrative.db
      .select({ vin: sql<string>`vin` })
      .from(sql`vehicles`)
      .where(sql`id = ${vehicle.id}`);
    expect(stored?.vin).toBe(verifiedVin);

    // A mock link never locks; setting a missing VIN needs no confirmation.
    const mockVehicle = await garage.create(vinOwner, vehicleWrite("Synthetic mock VIN car"));
    const mockConnection = randomUUID();
    await administrative.db.insert(bmwConnections).values({
      id: mockConnection,
      ownerId: vinOwner,
      providerMode: "mock",
      status: "ready"
    });
    await administrative.db.insert(bmwVehicleLinks).values({
      ownerId: vinOwner,
      vehicleId: mockVehicle.id,
      providerMode: "mock",
      connectionId: mockConnection,
      externalVin: "WBAMXCK0000000001",
      enabled: true,
      verifiedAt: new Date("2026-11-27T00:00:00Z")
    });
    const write = (vin: string | null) => ({ ...vehicleWrite("Synthetic mock VIN car"), vin });
    expect((await garage.update(vinOwner, mockVehicle.id, write("WBAMXCK0000000002")))?.vin).toBe(
      "WBAMXCK0000000002"
    );
    await expect(
      garage.update(vinOwner, mockVehicle.id, write("WBAMXCK0000000003"))
    ).rejects.toMatchObject({
      decision: "confirmation_required"
    });
    expect(
      (
        await garage.update(vinOwner, mockVehicle.id, write("WBAMXCK0000000003"), {
          confirmVinCorrection: true
        })
      )?.vin
    ).toBe("WBAMXCK0000000003");
    const corrections = await administrative.db
      .select()
      .from(auditRecords)
      .where(
        and(
          eq(auditRecords.entityId, mockVehicle.id),
          eq(auditRecords.action, "vehicle.vin_corrected")
        )
      );
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.safeSummary).not.toContain("WBAMXCK");

    // The read-side lock status uses the same rule as the update check: any personal link row,
    // enabled or disabled, locks; a mock link and an unlinked vehicle do not.
    const enabledVin = "WBAVXNLK000000003";
    const enabledVehicle = await garage.create(
      vinOwner,
      vehicleWrite("Synthetic enabled VIN car", enabledVin)
    );
    await administrative.db.insert(bmwVehicleLinks).values({
      ownerId: vinOwner,
      vehicleId: enabledVehicle.id,
      providerMode: "personal",
      connectionId,
      externalVin: enabledVin,
      enabled: true,
      verifiedAt: new Date("2026-11-27T00:00:00Z")
    });
    const unlinked = await garage.create(vinOwner, vehicleWrite("Synthetic unlinked VIN car"));
    const locked = await garage.vinLockedVehicleIds(vinOwner);
    expect([...locked].sort()).toEqual([vehicle.id, enabledVehicle.id].sort());
    expect(locked).not.toContain(mockVehicle.id);
    expect(locked).not.toContain(unlinked.id);
    for (const id of locked)
      await expect(
        garage.update(vinOwner, id, { ...vehicleWrite("Synthetic locked"), vin: null })
      ).rejects.toMatchObject({ decision: "locked" });
    // Another owner never sees the lock status of this owner's vehicles.
    expect(await garage.vinLockedVehicleIds(ownerB)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Milestone 5c: provenance, precision, coverage and previous-owner work

/** The PostgreSQL error code (and constraint) of a rejected statement, walking `cause`. */
async function databaseRejection(
  work: Promise<unknown>
): Promise<{ code?: string; constraint?: string }> {
  try {
    await work;
  } catch (error) {
    for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
      if (typeof current === "object" && current !== null && "code" in current)
        return {
          code: String((current as { code: unknown }).code),
          constraint:
            "constraint" in current ? String((current as { constraint: unknown }).constraint) : ""
        };
      current =
        typeof current === "object" && current !== null && "cause" in current
          ? current.cause
          : undefined;
    }
    return { code: "unknown" };
  }
  return {};
}

function asOwner<T>(
  ownerId: string,
  work: (tx: Parameters<Parameters<typeof runtime.db.transaction>[0]>[0]) => Promise<T>
) {
  return runtime.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
    return work(tx);
  });
}

describe("M5c provenance, precision and previous-owner rules", () => {
  let m5cVehicle = "";
  beforeAll(async () => {
    m5cVehicle = (await garage.create(ownerA, vehicleWrite("Synthetic M5c"))).id;
  });

  const previousOwnerEvent = (overrides: Partial<ServiceEventCreateInput> = {}) =>
    eventInput({
      ownershipScope: "previous_owner",
      occurredOn: "2022-04-01",
      occurredOnLatest: "2022-04-30",
      odometerKm: 32_000,
      odometerPrecision: "approximate",
      coverage: "warranty",
      source: "bmw_service_report",
      sourceReference: "Synthetic report 7",
      workItems: [
        { description: "Synthetic previous-owner job", scheduleId: null, performed: true }
      ],
      ...overrides
    });

  it("stores and replays the new fields idempotently and keeps provenance on edit", async () => {
    const input = previousOwnerEvent();
    const created = await service.createEvent(principal(ownerA), m5cVehicle, input);
    expect(created).toMatchObject({
      ok: true,
      value: {
        created: true,
        record: {
          ownershipScope: "previous_owner",
          occurredOn: "2022-04-01",
          occurredOnLatest: "2022-04-30",
          odometerPrecision: "approximate",
          coverage: "warranty",
          source: "bmw_service_report",
          sourceReference: "Synthetic report 7",
          expenses: []
        }
      }
    });
    if (!created.ok) throw new Error("unreachable");
    const replay = await service.createEvent(principal(ownerA), m5cVehicle, input);
    expect(replay).toMatchObject({
      ok: true,
      value: { created: false, record: { id: created.value.record.id } }
    });
    // Edits change the editable fields and keep the provenance from creation.
    const edited = await service.updateEvent(
      principal(ownerA),
      m5cVehicle,
      created.value.record.id,
      {
        ownershipScope: "previous_owner",
        occurredOn: "2022-04-10",
        occurredOnLatest: null,
        odometerKm: 32_100,
        odometerPrecision: "exact",
        performer: null,
        notes: null,
        coverage: "none",
        workItems: [{ description: "Synthetic corrected job", scheduleId: null, performed: true }]
      }
    );
    expect(edited).toMatchObject({
      ok: true,
      value: {
        occurredOnLatest: null,
        odometerPrecision: "exact",
        coverage: "none",
        source: "bmw_service_report",
        sourceReference: "Synthetic report 7"
      }
    });
  });

  it("refuses expenses on previous-owner work in every create, update and link path", async () => {
    // Create with a cost.
    expect(
      await service.createEvent(
        principal(ownerA),
        m5cVehicle,
        previousOwnerEvent({
          expense: {
            category: "maintenance",
            amountCents: 100,
            amountPrecision: "exact",
            description: null
          }
        })
      )
    ).toEqual({ ok: false, error: "previous_owner_costs" });
    expect(
      await repository.createEvent(
        ownerA,
        m5cVehicle,
        previousOwnerEvent({
          expense: {
            category: "maintenance",
            amountCents: 100,
            amountPrecision: "exact",
            description: null
          }
        })
      )
    ).toEqual({ ok: false, error: "previous_owner_costs" });

    const previous = await service.createEvent(principal(ownerA), m5cVehicle, previousOwnerEvent());
    const owner = await service.createEvent(principal(ownerA), m5cVehicle, eventInput());
    if (!previous.ok || !owner.ok) throw new Error("fixture failed");
    const previousId = previous.value.record.id;
    const ownerId = owner.value.record.id;
    const expenseInput = {
      occurredOn: "2026-01-02",
      occurredOnLatest: null,
      category: "repairs" as const,
      amountCents: 1_000,
      amountPrecision: "exact" as const,
      description: null,
      tireSetId: null,
      modificationId: null,
      source: "app" as const,
      sourceReference: null
    };
    // Link a new expense to it.
    expect(
      await service.createExpense(principal(ownerA), m5cVehicle, {
        ...expenseInput,
        eventId: previousId,
        tireSetId: null,
        modificationId: null,
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "previous_owner_costs" });
    // Re-link an existing expense to it.
    const standalone = await service.createExpense(principal(ownerA), m5cVehicle, {
      ...expenseInput,
      eventId: null,
      tireSetId: null,
      modificationId: null,
      idempotencyKey: randomUUID()
    });
    if (!standalone.ok) throw new Error("fixture failed");
    expect(
      await service.updateExpense(principal(ownerA), m5cVehicle, standalone.value.record.id, {
        ...expenseInput,
        eventId: previousId,
        tireSetId: null,
        modificationId: null
      })
    ).toEqual({ ok: false, error: "previous_owner_costs" });
    // An event with an expense cannot become a previous owner's.
    const linked = await service.createExpense(principal(ownerA), m5cVehicle, {
      ...expenseInput,
      eventId: ownerId,
      tireSetId: null,
      modificationId: null,
      idempotencyKey: randomUUID()
    });
    expect(linked.ok).toBe(true);
    const toPrevious = {
      ownershipScope: "previous_owner" as const,
      occurredOn: owner.value.record.occurredOn,
      occurredOnLatest: null,
      odometerKm: owner.value.record.odometerKm,
      odometerPrecision: owner.value.record.odometerPrecision,
      performer: null,
      notes: null,
      coverage: "none" as const,
      workItems: [{ description: "Synthetic", scheduleId: null, performed: true }]
    };
    expect(await service.updateEvent(principal(ownerA), m5cVehicle, ownerId, toPrevious)).toEqual({
      ok: false,
      error: "previous_owner_costs"
    });

    // The database refuses both directions on its own (forged writes through the web role).
    expect(
      await databaseRejection(
        asOwner(ownerA, (tx) =>
          tx.insert(expenses).values({
            ownerId: ownerA,
            vehicleId: m5cVehicle,
            occurredOn: "2026-01-02",
            category: "other",
            amountCents: 1,
            eventId: previousId,
            idempotencyKey: randomUUID()
          })
        )
      )
    ).toEqual({ code: "23503", constraint: "expenses_owner_event_scope_fk" });
    expect(
      await databaseRejection(
        asOwner(ownerA, (tx) =>
          tx
            .update(serviceEvents)
            .set({ ownershipScope: "previous_owner" })
            .where(eq(serviceEvents.id, ownerId))
        )
      )
    ).toEqual({ code: "23503", constraint: "expenses_owner_event_scope_fk" });
    expect(
      await databaseRejection(
        asOwner(ownerA, (tx) =>
          tx
            .update(expenses)
            .set({ eventOwnershipScope: "previous_owner" })
            .where(eq(expenses.eventId, ownerId))
        )
      )
    ).toMatchObject({ code: "23514" });
    // Without expenses the scope may change both ways.
    const free = await service.createEvent(principal(ownerA), m5cVehicle, eventInput());
    if (!free.ok) throw new Error("fixture failed");
    expect(
      await service.updateEvent(principal(ownerA), m5cVehicle, free.value.record.id, {
        ...toPrevious,
        occurredOn: free.value.record.occurredOn,
        odometerKm: free.value.record.odometerKm,
        odometerPrecision: free.value.record.odometerPrecision
      })
    ).toMatchObject({ ok: true, value: { ownershipScope: "previous_owner" } });
  });

  it("enforces date ranges, precision and source references in the service and the database", async () => {
    expect(
      await service.createEvent(
        principal(ownerA),
        m5cVehicle,
        eventInput({ occurredOn: "2026-02-10", occurredOnLatest: "2026-02-01" })
      )
    ).toEqual({ ok: false, error: "invalid_date_range" });
    expect(
      await service.createEvent(
        principal(ownerA),
        m5cVehicle,
        eventInput({ odometerPrecision: null })
      )
    ).toEqual({ ok: false, error: "invalid_precision" });
    expect(
      await service.createEvent(
        principal(ownerA),
        m5cVehicle,
        eventInput({ occurredOn: "2026-06-01", occurredOnLatest: "2026-06-16" })
      )
    ).toEqual({ ok: false, error: "future_date" });
    expect(
      await service.createEvent(
        principal(ownerA),
        m5cVehicle,
        eventInput({ sourceReference: " padded" })
      )
    ).toEqual({ ok: false, error: "invalid_source_reference" });
    expect(
      await service.createExpense(principal(ownerA), m5cVehicle, {
        occurredOn: "2026-01-02",
        occurredOnLatest: null,
        category: "other",
        amountCents: null,
        amountPrecision: "approximate",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: null,
        source: "app",
        sourceReference: null,
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "invalid_precision" });

    const insertEvent = (values: Partial<typeof serviceEvents.$inferInsert>) =>
      databaseRejection(
        asOwner(ownerA, (tx) =>
          tx.insert(serviceEvents).values({
            ownerId: ownerA,
            vehicleId: m5cVehicle,
            occurredOn: "2026-02-10",
            idempotencyKey: randomUUID(),
            ...values
          })
        )
      );
    expect(await insertEvent({ occurredOnLatest: "2026-02-01" })).toEqual({
      code: "23514",
      constraint: "service_events_date_range_valid"
    });
    expect(await insertEvent({ odometerKm: 1_000 })).toEqual({
      code: "23514",
      constraint: "service_events_odometer_precision_consistent"
    });
    expect(await insertEvent({ odometerPrecision: "exact" })).toEqual({
      code: "23514",
      constraint: "service_events_odometer_precision_consistent"
    });
    expect(await insertEvent({ sourceReference: "Synthetic\u0007bell" })).toEqual({
      code: "23514",
      constraint: "service_events_source_reference_valid"
    });
    expect(await insertEvent({ sourceReference: "x".repeat(121) })).toEqual({
      code: "23514",
      constraint: "service_events_source_reference_valid"
    });
    expect(
      await insertEvent({ occurredOnLatest: "2026-02-10", sourceReference: "x".repeat(120) })
    ).toEqual({});
    const insertExpense = (values: Partial<typeof expenses.$inferInsert>) =>
      databaseRejection(
        asOwner(ownerA, (tx) =>
          tx.insert(expenses).values({
            ownerId: ownerA,
            vehicleId: m5cVehicle,
            occurredOn: "2026-02-10",
            category: "other",
            idempotencyKey: randomUUID(),
            ...values
          })
        )
      );
    expect(await insertExpense({ amountCents: null, amountPrecision: "approximate" })).toEqual({
      code: "23514",
      constraint: "expenses_approximate_amount_known"
    });
    expect(await insertExpense({ occurredOnLatest: "2026-01-01" })).toEqual({
      code: "23514",
      constraint: "expenses_date_range_valid"
    });
    expect(await insertExpense({ sourceReference: " padded" })).toEqual({
      code: "23514",
      constraint: "expenses_source_reference_valid"
    });
  });

  it("uses the earliest date of a range for due status and flags approximate anchors", async () => {
    const vehicle = (await garage.create(ownerA, vehicleWrite("Synthetic M5c due"))).id;
    const schedule = await createSchedule(ownerA, vehicle, 10_000, 12);
    const event = await service.createEvent(
      principal(ownerA),
      vehicle,
      eventInput({
        occurredOn: "2025-12-01",
        occurredOnLatest: "2025-12-31",
        odometerKm: 40_000,
        odometerPrecision: "approximate",
        workItems: [{ description: "Synthetic oil", scheduleId: schedule.id, performed: true }]
      })
    );
    if (!event.ok) throw new Error("fixture failed");
    const view = await service.view(principal(ownerA), vehicle);
    const evaluation = view?.active[0]?.evaluation;
    expect(evaluation?.lastPerformed).toEqual({
      source: "event",
      eventId: event.value.record.id,
      date: "2025-12-01",
      dateLatest: "2025-12-31",
      km: 40_000,
      kmApproximate: true
    });
    expect(evaluation?.time).toMatchObject({ state: "known", nextDueOn: "2026-12-01" });
    // A previous owner's linked work counts like any other performed work (no other change).
    const history = await service.history(principal(ownerA), vehicle);
    expect(history?.previousOwnerEvents).toEqual([]);
  });

  it("keeps previous-owner work out of the timeline, the filters and the recorded costs", async () => {
    const vehicle = (await garage.create(ownerA, vehicleWrite("Synthetic M5c history"))).id;
    await service.createEvent(principal(ownerA), vehicle, previousOwnerEvent());
    await service.createEvent(
      principal(ownerA),
      vehicle,
      eventInput({
        expense: {
          category: "maintenance",
          amountCents: 10_000,
          amountPrecision: "approximate",
          description: null
        }
      })
    );
    const history = await service.history(principal(ownerA), vehicle, {
      type: "events",
      category: null,
      from: "2020-01-01",
      to: null
    });
    expect(history?.entries).toHaveLength(1);
    expect(history?.previousOwnerEvents).toHaveLength(1);
    expect(history?.costs).toEqual({
      recordedCents: 10_000,
      knownCount: 1,
      approximateCount: 1,
      unknownCount: 0
    });
  });
});
