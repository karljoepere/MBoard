import { randomUUID } from "node:crypto";

import {
  BmwConnectionRepository,
  FuelRepository,
  TelemetryRepository,
  createDatabase
} from "@mboard/db";
import { localCalendarDate, type ApplicationPrincipal } from "@mboard/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { linkVehicle, signIn } from "../../../packages/db/test/bmw-sign-in";

/*
 * Milestone 12h (ADR-032) through the real routes and repositories: wrong odometer readings, the
 * question about a jump, implausible BMW values, edits from two tabs, restoring a vehicle and the
 * lock order of refuels and stations. Only the session is mocked; the guarded mboard_test, synthetic
 * values and no request to BMW.
 */

const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));
vi.mock("@/lib/server/session", () => session);

const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const workerUrl = process.env.DATABASE_WORKER_URL;
if (
  process.env.APP_ENV !== "test" ||
  !migrationUrl ||
  !workerUrl ||
  [migrationUrl, workerUrl].some((url) => new URL(url).pathname !== "/mboard_test")
)
  throw new Error("Data accuracy tests require the guarded mboard_test database.");

const { database } = await import("@/lib/server/database");
const { getServerEnvironment } = await import("@/lib/server/env");
const services = await import("@/lib/server/services");
const route = {
  vehicle: await import("@/app/api/v1/vehicles/[vehicleId]/route"),
  archive: await import("@/app/api/v1/vehicles/[vehicleId]/archive/route"),
  restore: await import("@/app/api/v1/vehicles/[vehicleId]/restore/route"),
  readings: await import("@/app/api/v1/vehicles/[vehicleId]/odometer-readings/route"),
  reading: await import("@/app/api/v1/vehicles/[vehicleId]/odometer-readings/[readingId]/route"),
  events: await import("@/app/api/v1/vehicles/[vehicleId]/service-events/route"),
  event: await import("@/app/api/v1/vehicles/[vehicleId]/service-events/[eventId]/route"),
  expenses: await import("@/app/api/v1/vehicles/[vehicleId]/expenses/route"),
  expense: await import("@/app/api/v1/vehicles/[vehicleId]/expenses/[expenseId]/route"),
  schedules: await import("@/app/api/v1/vehicles/[vehicleId]/maintenance-schedules/route"),
  schedule:
    await import("@/app/api/v1/vehicles/[vehicleId]/maintenance-schedules/[scheduleId]/route"),
  actionItems: await import("@/app/api/v1/vehicles/[vehicleId]/action-items/route"),
  actionItem: await import("@/app/api/v1/vehicles/[vehicleId]/action-items/[itemId]/route"),
  refuels: await import("@/app/api/v1/vehicles/[vehicleId]/refuels/route"),
  refuel: await import("@/app/api/v1/vehicles/[vehicleId]/refuels/[refuelId]/route"),
  modifications: await import("@/app/api/v1/vehicles/[vehicleId]/modifications/route"),
  modification:
    await import("@/app/api/v1/vehicles/[vehicleId]/modifications/[modificationId]/route"),
  wheelSets: await import("@/app/api/v1/vehicles/[vehicleId]/wheel-sets/route"),
  wheelSet: await import("@/app/api/v1/vehicles/[vehicleId]/wheel-sets/[wheelSetId]/route"),
  tireSets: await import("@/app/api/v1/vehicles/[vehicleId]/tire-sets/route"),
  tireSet: await import("@/app/api/v1/vehicles/[vehicleId]/tire-sets/[tireSetId]/route"),
  tirePeriod: await import("@/app/api/v1/vehicles/[vehicleId]/tire-periods/[periodId]/route"),
  tireSwitches: await import("@/app/api/v1/vehicles/[vehicleId]/tire-switches/route")
};

const administrative = createDatabase(migrationUrl);
const worker = createDatabase(workerUrl);
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;
const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;

const principals: ApplicationPrincipal[] = [];
async function createOwner(): Promise<ApplicationPrincipal> {
  const userId = randomUUID();
  const email = `accuracy-${userId}@example.invalid`;
  await rows(
    "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic M12h', $2, true, true)",
    [userId, email]
  );
  const principal = { userId, email, role: "member" as const };
  principals.push(principal);
  return principal;
}

const vin = () => `WBADUMMY${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
async function createVehicle(owner = A) {
  const [id, number] = [randomUUID(), vin()];
  await rows(
    `insert into vehicles (id, owner_id, model, vin, fuel_type, acquired_on, acquisition_km)
     values ($1, $2, 'Synthetic car', $3, 'gasoline', '2025-01-01', 74350)`,
    [id, owner.userId, number]
  );
  return { id, vin: number };
}

let A: ApplicationPrincipal;
let B: ApplicationPrincipal;
beforeAll(async () => {
  A = await createOwner();
  B = await createOwner();
});
beforeEach(() => as(A));
afterAll(async () => {
  const owners = principals.map(({ userId }) => userId);
  await rows("delete from sync_runs where owner_id = any($1)", [owners]);
  await rows(
    "update bmw_connections set status = 'disconnected', live_enabled = false where owner_id = any($1)",
    [owners]
  );
  await Promise.all([administrative.pool.end(), worker.pool.end(), database.pool.end()]);
});

const as = (principal: ApplicationPrincipal) =>
  session.currentPrincipal.mockResolvedValue(principal);

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the routes' own shapes
type Answer = { status: number; body: any };
async function call(
  handler: unknown,
  params: Record<string, string>,
  body?: unknown,
  method = "POST"
): Promise<Answer> {
  const response = await (handler as Handler)(
    new Request(`${origin}/synthetic`, {
      method,
      headers: { origin, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }),
    { params: Promise.resolve(params as never) }
  );
  return { status: response.status, body: await response.json().catch(() => null) };
}

const today = localCalendarDate(new Date());
const daysAgo = (days: number) =>
  new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
/** 09:00 UTC of a day in the past: the same calendar day in Tallinn. */
const time = (days: number) => `${daysAgo(days)}T09:00:00.000Z`;

const addReading = (vehicleId: string, km: number, days: number, more: object = {}) =>
  call(route.readings.POST, { vehicleId }, { km, measuredAt: time(days), ...more });
const review = (vehicleId: string, readingId: string, action: "reject" | "restore") =>
  call(route.reading.PATCH, { vehicleId, readingId }, { action }, "PATCH");
const statuses = async (vehicleId: string) =>
  Object.fromEntries(
    (
      await rows<{ km: number; review_status: string }>(
        "select km, review_status from odometer_readings where vehicle_id = $1 order by measured_at",
        [vehicleId]
      )
    ).map((row) => [row.km, row.review_status])
  );

const eventBody = (days: number, more: object = {}) => ({
  occurredOn: daysAgo(days),
  odometerKm: null,
  performer: null,
  notes: null,
  workItems: [{ description: "Synthetic work", scheduleId: null, performed: true }],
  ...more
});
const eventPatch = (days: number, more: object = {}) =>
  eventBody(days, {
    ownershipScope: "owner",
    occurredOnLatest: null,
    odometerPrecision: null,
    coverage: "none",
    ...more
  });
const scheduleFields = {
  intervalKm: 10_000,
  intervalMonths: null,
  notes: null,
  baselineOn: daysAgo(100),
  baselineKm: 80_000
};
const tireSize = { widthMm: 245, aspectRatio: 35, rimDiameterIn: 19, marking: null };
const wheelFields = {
  brand: "Synthetic",
  model: "Wheel",
  front: { diameterIn: 19, widthIn: 9, offsetMm: 29 },
  rear: { diameterIn: 19, widthIn: 10, offsetMm: 40 },
  frontSpacerMm: 0,
  rearSpacerMm: 0,
  notes: null
};
const tireFields = (wheelSetId: string) => ({
  brand: "Synthetic",
  model: "Tire",
  type: "summer",
  front: tireSize,
  rear: tireSize,
  wheelSetId,
  distanceBefore: { kind: "new", km: 0 },
  notes: null
});
async function mountedTires(vehicleId: string, mount: object) {
  const wheels = await call(
    route.wheelSets.POST,
    { vehicleId },
    {
      ...wheelFields,
      idempotencyKey: randomUUID()
    }
  );
  expect(wheels.status).toBe(201);
  const body = {
    ...tireFields(wheels.body.data.id),
    idempotencyKey: randomUUID(),
    mount: { kmPrecision: "exact", expectedOpenPeriodId: null, ...mount }
  };
  return {
    wheels: wheels.body.data,
    body,
    answer: await call(route.tireSets.POST, { vehicleId }, body)
  };
}

describe("a wrong odometer reading (2.8)", () => {
  /** The review's numbers: 84,100 → 841,500 typed by mistake → 84,200 → 84,350. */
  async function withTypingError(principal = A) {
    const { id } = await createVehicle(principal);
    expect((await addReading(id, 84_100, 20)).status).toBe(201);
    const wrong = await addReading(id, 841_500, 15, { confirmJump: true });
    expect(wrong.status).toBe(201);
    for (const [km, days] of [
      [84_200, 10],
      [84_350, 5]
    ] as const)
      expect((await addReading(id, km, days)).body.data.reviewStatus).toBe("needs_review");
    return { vehicleId: id, wrongId: wrong.body.data.id as string };
  }

  it("asks before a jump, saves nothing until it is confirmed", async () => {
    const { id } = await createVehicle();
    await addReading(id, 84_100, 20);
    const asked = await addReading(id, 842_100, 15);
    expect([asked.status, asked.body.error.code]).toEqual([
      409,
      "odometer_jump_confirmation_required"
    ]);
    expect(asked.body.error.detail.jump).toEqual({
      differenceKm: 758_000,
      lastKm: 84_100,
      lastMeasuredAt: time(20)
    });
    expect(await statuses(id)).toEqual({ 84100: "accepted" });
    expect((await addReading(id, 842_100, 15, { confirmJump: true })).body.data.reviewStatus).toBe(
      "accepted"
    );
    // A retry of the saved one isn't asked again.
    expect((await addReading(id, 842_100, 15)).body.meta.duplicate).toBe(true);
  });

  it("marks it as wrong, accepts the later ones and corrects every derived value", async () => {
    const { vehicleId, wrongId } = await withTypingError();
    expect(
      (
        await call(
          route.schedules.POST,
          { vehicleId },
          {
            type: { kind: "catalogue", key: "engine_oil_filter" },
            ...scheduleFields
          }
        )
      ).status
    ).toBe(201);
    await call(
      route.expenses.POST,
      { vehicleId },
      {
        occurredOn: daysAgo(3),
        category: "maintenance",
        amountCents: 100_000,
        description: null,
        eventId: null,
        idempotencyKey: randomUUID()
      }
    );
    const tires = await mountedTires(vehicleId, { date: daysAgo(12), km: 84_150 });
    // The wrong value is before that day, so the change needs a confirmation.
    expect(tires.answer.status).toBe(409);
    expect(
      (
        await call(
          route.tireSets.POST,
          { vehicleId },
          {
            ...tires.body,
            mount: { ...tires.body.mount, confirmChronology: true }
          }
        )
      ).status
    ).toBe(201);

    const derived = async () => {
      const [maintenance, overview, expenses, wheels] = await Promise.all([
        services.maintenanceService.view(A, vehicleId),
        services.maintenanceService.overview(A, vehicleId),
        services.expenseStatisticsService.view(A, vehicleId, null),
        services.tireService.view(A, vehicleId)
      ]);
      const next = overview?.maintenance;
      return {
        odometer: maintenance?.odometer?.km,
        schedule: maintenance?.active[0]?.evaluation.status,
        next: next?.kind === "schedules" ? next.next[0].evaluation.status : null,
        costPerKm: expenses?.costPerKm?.kind === "known" ? expenses.costPerKm.centsPerKm : null,
        tireKm: JSON.stringify(wheels?.tireSets[0]?.breakdown.distance)
      };
    };
    const before = await derived();
    expect(before).toMatchObject({ odometer: 841_500, schedule: "overdue", next: "overdue" });

    const corrected = await review(vehicleId, wrongId, "reject");
    expect([corrected.status, corrected.body.meta.accepted]).toEqual([200, 2]);
    expect(corrected.body.data.reviewStatus).toBe("rejected");
    expect(await statuses(vehicleId)).toEqual({
      84100: "accepted",
      841500: "rejected",
      84200: "accepted",
      84350: "accepted"
    });
    const after = await derived();
    expect(after).toMatchObject({ odometer: 84_350, costPerKm: 10 });
    expect(after.schedule).not.toBe("overdue");
    expect(after.next).toBe(after.schedule);
    expect(after.tireKm).toContain("200");

    // Who and when, in the row and in the audit; the row itself is kept as it was recorded.
    const [stored] = await rows<Record<string, unknown>>(
      "select km, rejected_by_user_id, rejected_at is not null as dated from odometer_readings where id = $1",
      [wrongId]
    );
    expect(stored).toEqual({ km: 841_500, rejected_by_user_id: A.userId, dated: true });
    expect(
      await rows(
        "select action, actor_user_id, safe_summary from audit_records where entity_id = $1 and action like 'odometer.re%ed' and action <> 'odometer.recorded'",
        [wrongId]
      )
    ).toEqual([
      {
        action: "odometer.rejected",
        actor_user_id: A.userId,
        safe_summary: "Reading marked as wrong; 2 set-aside readings accepted."
      }
    ]);
    // Entering the same wrong value again changes nothing.
    const again = await addReading(vehicleId, 841_500, 15, { confirmJump: true });
    expect([again.status, again.body.data.reviewStatus]).toEqual([200, "rejected"]);
    // A second click answers the same without a second audit row.
    expect((await review(vehicleId, wrongId, "reject")).body.meta.accepted).toBe(0);
  });

  it("restores one: used when it fits, set aside when it doesn't", async () => {
    const { vehicleId, wrongId } = await withTypingError();
    await review(vehicleId, wrongId, "reject");
    expect((await review(vehicleId, wrongId, "restore")).body.data).toMatchObject({
      reviewStatus: "needs_review",
      rejectedAt: null
    });
    const [first] = await rows<{ id: string }>(
      "select id from odometer_readings where vehicle_id = $1 and km = 84100",
      [vehicleId]
    );
    await review(vehicleId, first!.id, "reject");
    expect((await review(vehicleId, first!.id, "restore")).body.data.reviewStatus).toBe("accepted");
    // The wrong one stays aside throughout.
    expect((await statuses(vehicleId))[841_500]).toBe("needs_review");
  });

  it("isn't open to another owner, an unknown reading or an archived vehicle", async () => {
    const { vehicleId, wrongId } = await withTypingError();
    const other = await createVehicle(B);
    as(B);
    for (const target of [vehicleId, other.id])
      for (const action of ["reject", "restore"] as const)
        expect((await review(target, wrongId, action)).status).toBe(404);
    as(A);
    const own = await createVehicle();
    expect((await review(own.id, wrongId, "reject")).status).toBe(404);
    expect((await review(vehicleId, randomUUID(), "reject")).status).toBe(404);
    session.currentPrincipal.mockResolvedValue(null);
    expect((await review(vehicleId, wrongId, "reject")).status).toBe(401);
    as(A);
    await call(route.archive.POST, { vehicleId });
    expect((await review(vehicleId, wrongId, "reject")).status).toBe(404);
    expect((await statuses(vehicleId))[841_500]).toBe("accepted");
  });

  it("lets the web role change only the review, and only of its own owner's rows", async () => {
    const { vehicleId, wrongId } = await withTypingError();
    const update = async (owner: string, set: string) => {
      const client = await database.pool.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('mboard.owner_id', $1, true)", [owner]);
        return (await client.query(`update odometer_readings set ${set} where id = $1`, [wrongId]))
          .rowCount;
      } finally {
        await client.query("rollback");
        client.release();
      }
    };
    const reject = "review_status = 'rejected', rejected_at = now(), rejected_by_user_id = ";
    expect(await update(A.userId, `${reject}'${A.userId}'`)).toBe(1);
    expect(await update(B.userId, `${reject}'${B.userId}'`)).toBe(0);
    for (const column of [
      "km = 1",
      "measured_at = now()",
      "provenance = 'bmw'",
      "owner_id = owner_id"
    ])
      await expect(update(A.userId, column)).rejects.toMatchObject({ code: "42501" });
    await expect(
      worker.pool.query(
        "update odometer_readings set review_status = 'accepted' where vehicle_id = $1",
        [vehicleId]
      )
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("asks at service events and tire changes too, only when the value is new", async () => {
    const { id: vehicleId } = await createVehicle();
    await addReading(vehicleId, 84_100, 20);
    const event = eventBody(5, {
      odometerKm: 842_100,
      idempotencyKey: randomUUID(),
      expense: null
    });
    const asked = await call(route.events.POST, { vehicleId }, event);
    expect([
      asked.status,
      asked.body.error.code,
      asked.body.error.detail.jump.differenceKm
    ]).toEqual([409, "odometer_jump_confirmation_required", 758_000]);
    expect(await rows("select 1 from service_events where vehicle_id = $1", [vehicleId])).toEqual(
      []
    );
    const saved = await call(route.events.POST, { vehicleId }, { ...event, confirmJump: true });
    expect(saved.status).toBe(201);
    const [stored] = await rows<{ id: string; updated_at: Date }>(
      "select id, updated_at from service_events where vehicle_id = $1",
      [vehicleId]
    );
    const patch = {
      odometerKm: 842_100,
      odometerPrecision: "exact",
      updatedAt: stored!.updated_at
    };
    const ids = { vehicleId, eventId: stored!.id };
    // Its own unchanged value isn't asked about again; another high one is.
    const unchanged = await call(
      route.event.PATCH,
      ids,
      eventPatch(5, { ...patch, notes: "x" }),
      "PATCH"
    );
    expect(unchanged.status).toBe(200);
    const [next] = await rows<{ updated_at: Date }>(
      "select updated_at from service_events where id = $1",
      [stored!.id]
    );
    const changed = eventPatch(5, { ...patch, odometerKm: 900_000, updatedAt: next!.updated_at });
    expect((await call(route.event.PATCH, ids, changed, "PATCH")).body.error.code).toBe(
      "odometer_jump_confirmation_required"
    );
    const tires = await mountedTires(vehicleId, { date: daysAgo(4), km: 842_100 });
    expect(tires.answer.status).toBe(409);
    expect(tires.answer.body.error.detail.review.jump.differenceKm).toBe(758_000);
  });
});

describe("implausible BMW values (2.8)", () => {
  it("sets the value aside, keeps the later ones, and lets the owner mark or restore it", async () => {
    const vehicle = await createVehicle();
    const connectionId = randomUUID();
    const connections = new BmwConnectionRepository(database.db);
    const attemptId = await signIn(connections, {
      ownerId: A.userId,
      vehicleId: vehicle.id,
      connectionId,
      personalOwnerHash: "synthetic-m12h-gate"
    });
    expect(
      await linkVehicle(connections, {
        ownerId: A.userId,
        vehicleId: vehicle.id,
        connectionId,
        attemptId,
        vin: vehicle.vin
      })
    ).toBe(true);
    const claimToken = randomUUID();
    const [run] = await rows<{ id: string }>(
      `update sync_runs set status = 'running', claim_token = $2, claim_expires_at = now() + interval '5 minutes',
              started_at = now()
        where id = (select id from sync_runs where connection_id = $1 limit 1) returning id`,
      [connectionId, claimToken]
    );
    const telemetry = new TelemetryRepository(worker.db);
    for (const [km, days] of [
      [84_100, 20],
      [841_500, 15],
      [84_200, 10],
      [84_350, 5]
    ] as const)
      await telemetry.ingest({
        ownerId: A.userId,
        vehicleId: vehicle.id,
        connectionId,
        source: "bmw_rest",
        receivedAt: new Date(),
        syncRunId: run!.id,
        syncClaimToken: claimToken,
        measurements: [
          {
            descriptor: "vehicle.vehicle.travelledDistance",
            measuredAt: new Date(time(days)),
            observedAt: new Date(time(days)),
            providerEnvelopeAt: null,
            normalizedValue: km,
            normalizedStatusCode: null,
            structuredValue: null,
            canonicalUnit: "km",
            originalValue: String(km),
            originalUnit: "km",
            availability: "available",
            reason: null,
            dedupKey: `synthetic-${km}-${vehicle.id}`
          }
        ]
      });
    expect(await statuses(vehicle.id)).toEqual({
      84100: "accepted",
      841500: "needs_review",
      84200: "accepted",
      84350: "accepted"
    });
    expect((await services.maintenanceService.view(A, vehicle.id))?.odometer?.km).toBe(84_350);
    const [wrong] = await rows<{ id: string }>(
      "select id from odometer_readings where vehicle_id = $1 and km = 841500",
      [vehicle.id]
    );
    expect((await review(vehicle.id, wrong!.id, "reject")).body.data.reviewStatus).toBe("rejected");
    expect((await review(vehicle.id, wrong!.id, "restore")).body.data.reviewStatus).toBe(
      "needs_review"
    );
  });
});

describe("edits from two tabs (2.9)", () => {
  type Case = {
    table: string;
    create: (vehicleId: string) => Promise<string>;
    patch: (vehicleId: string, id: string, updatedAt: unknown, note: string) => Promise<Answer>;
  };
  const created = async (answer: Promise<Answer>): Promise<string> => {
    const { status, body } = await answer;
    expect([status, body.error]).toEqual([201, undefined]);
    return (body.data.event?.id ?? body.data.id) as string;
  };
  const modification = {
    name: "Synthetic part",
    category: "exterior",
    brand: null,
    partNumber: null,
    url: null,
    status: "installed",
    fittedBeforeOwnership: false,
    installed: { on: null, precision: null, km: null, kmPrecision: null },
    removed: { on: null, precision: null, km: null, kmPrecision: null },
    originalPartKept: null,
    customFields: []
  };
  const expense = {
    occurredOn: daysAgo(3),
    category: "maintenance",
    amountCents: 100,
    eventId: null
  };
  const actionItem = {
    kind: "task",
    title: "Synthetic",
    status: "open",
    priority: "medium",
    deadlineOn: null,
    estimatedCostCents: null,
    resolvedByEventId: null
  };
  const refuel = (litres: number) => ({
    station: { chain: "neste", location: "Synthetic Street" },
    refuelledAt: time(3),
    grade: "95",
    litres,
    totalCents: 7_000
  });
  const key = () => ({ idempotencyKey: randomUUID() });
  const cases: Record<string, Case> = {
    refuel: {
      table: "refuels",
      create: (vehicleId) =>
        created(call(route.refuels.POST, { vehicleId }, { ...refuel(40), ...key() })),
      patch: (vehicleId, refuelId, updatedAt, note) =>
        call(
          route.refuel.PATCH,
          { vehicleId, refuelId },
          { ...refuel(note.length + 1), updatedAt },
          "PATCH"
        )
    },
    "service event with its work items": {
      table: "service_events",
      create: (vehicleId) =>
        created(call(route.events.POST, { vehicleId }, eventBody(3, { ...key(), expense: null }))),
      patch: (vehicleId, eventId, updatedAt, notes) =>
        call(
          route.event.PATCH,
          { vehicleId, eventId },
          eventPatch(3, {
            notes,
            updatedAt,
            workItems: [{ description: notes, scheduleId: null, performed: true }]
          }),
          "PATCH"
        )
    },
    expense: {
      table: "expenses",
      create: (vehicleId) =>
        created(
          call(route.expenses.POST, { vehicleId }, { ...expense, description: null, ...key() })
        ),
      patch: (vehicleId, expenseId, updatedAt, description) =>
        call(
          route.expense.PATCH,
          { vehicleId, expenseId },
          {
            ...expense,
            description,
            occurredOnLatest: null,
            amountPrecision: "exact",
            tireSetId: null,
            modificationId: null,
            updatedAt
          },
          "PATCH"
        )
    },
    "maintenance schedule": {
      table: "maintenance_schedules",
      create: (vehicleId) =>
        created(
          call(
            route.schedules.POST,
            { vehicleId },
            {
              type: { kind: "catalogue", key: "brake_fluid" },
              ...scheduleFields
            }
          )
        ),
      patch: (vehicleId, scheduleId, updatedAt, notes) =>
        call(
          route.schedule.PATCH,
          { vehicleId, scheduleId },
          { ...scheduleFields, notes, active: true, updatedAt },
          "PATCH"
        )
    },
    "action item": {
      table: "action_items",
      create: (vehicleId) =>
        created(
          call(route.actionItems.POST, { vehicleId }, { ...actionItem, notes: null, ...key() })
        ),
      patch: (vehicleId, itemId, updatedAt, notes) =>
        call(
          route.actionItem.PATCH,
          { vehicleId, itemId },
          { ...actionItem, notes, updatedAt },
          "PATCH"
        )
    },
    modification: {
      table: "modifications",
      create: (vehicleId) =>
        created(
          call(route.modifications.POST, { vehicleId }, { ...modification, notes: null, ...key() })
        ),
      patch: (vehicleId, modificationId, updatedAt, notes) =>
        call(
          route.modification.PATCH,
          { vehicleId, modificationId },
          { ...modification, notes, updatedAt },
          "PATCH"
        )
    },
    "wheel set": {
      table: "wheel_sets",
      create: (vehicleId) =>
        created(call(route.wheelSets.POST, { vehicleId }, { ...wheelFields, ...key() })),
      patch: (vehicleId, wheelSetId, updatedAt, notes) =>
        call(
          route.wheelSet.PATCH,
          { vehicleId, wheelSetId },
          { ...wheelFields, notes, updatedAt },
          "PATCH"
        )
    },
    "tire set": {
      table: "tire_sets",
      create: async (vehicleId) => {
        const { answer } = await mountedTires(vehicleId, { date: daysAgo(3), km: 80_000 });
        expect(answer.status).toBe(201);
        return answer.body.data.id;
      },
      patch: async (vehicleId, tireSetId, updatedAt, notes) => {
        const [set] = await rows<{ wheel_set_id: string }>(
          "select wheel_set_id from tire_sets where id = $1",
          [tireSetId]
        );
        return call(
          route.tireSet.PATCH,
          { vehicleId, tireSetId },
          { ...tireFields(set!.wheel_set_id), notes, updatedAt },
          "PATCH"
        );
      }
    },
    "tire period": {
      table: "tire_usage_periods",
      create: async (vehicleId) => {
        const { answer } = await mountedTires(vehicleId, { date: daysAgo(3), km: 80_000 });
        return answer.body.meta.mountedPeriodId;
      },
      patch: async (vehicleId, periodId, updatedAt, note) => {
        const [period] = await rows<{ wheel_set_id: string }>(
          "select wheel_set_id from tire_usage_periods where id = $1",
          [periodId]
        );
        return call(
          route.tirePeriod.PATCH,
          { vehicleId, periodId },
          {
            wheelSetId: period!.wheel_set_id,
            start: {
              on: daysAgo(3),
              precision: "exact",
              km: 80_000 + note.length,
              kmPrecision: "exact"
            },
            end: null,
            updatedAt
          },
          "PATCH"
        );
      }
    },
    vehicle: {
      table: "vehicles",
      create: (vehicleId) => Promise.resolve(vehicleId),
      patch: async (vehicleId, _id, updatedAt, engine) => {
        const [vehicle] = await rows<{ vin: string }>("select vin from vehicles where id = $1", [
          vehicleId
        ]);
        return call(
          route.vehicle.PATCH,
          { vehicleId },
          {
            registrationNumber: null,
            vin: vehicle!.vin,
            model: "Synthetic car",
            chassis: null,
            modelYear: null,
            engine,
            fuelType: "gasoline",
            preferredFuelGrade: null,
            fuelTankLiters: null,
            acquiredOn: null,
            acquisitionKm: null,
            acquisitionPriceEurCents: null,
            updatedAt
          },
          "PATCH"
        );
      }
    }
  };

  it.each(Object.keys(cases))(
    "%s: the second one is told, and nothing is overwritten",
    async (name) => {
      const { table, create, patch } = cases[name]!;
      const vehicle = await createVehicle();
      const id = await create(vehicle.id);
      const read = async () =>
        (
          await rows<{ updated_at: Date; row: string }>(
            `select updated_at, to_jsonb(t)::text as row from ${table} t where id = $1`,
            [id]
          )
        )[0]!;
      const opened = (await read()).updated_at;
      // Two tabs were opened with the same version.
      const first = await patch(vehicle.id, id, opened, "first");
      expect([first.status, first.body.error]).toEqual([200, undefined]);
      const saved = await read();
      const second = await patch(vehicle.id, id, opened, "the second");
      expect([second.status, second.body.error]).toMatchObject([
        409,
        { code: "record_changed", message: "This record was changed elsewhere. Reload it." }
      ]);
      expect((await read()).row).toBe(saved.row);
      // After a reload it can be saved; an edit without a version is refused.
      expect((await patch(vehicle.id, id, saved.updated_at, "the second")).status).toBe(200);
      expect((await patch(vehicle.id, id, undefined, "third")).status).toBe(400);
    }
  );
});

describe("a refuel edit while its station is renamed (2.10)", () => {
  it("finishes 40 concurrent rounds without a deadlock", async () => {
    const vehicle = await createVehicle();
    const repository = new FuelRepository(database.db);
    const fields = (location: string) => ({
      station: { kind: "new" as const, chain: "neste" as const, location },
      refuelledAt: new Date(time(3)),
      grade: "95" as const,
      litres: 40,
      totalCents: 7_000
    });
    const refuel = await repository.createRefuel(A.userId, vehicle.id, {
      ...fields("Synthetic Harbour"),
      idempotencyKey: randomUUID()
    });
    if (!refuel.ok) throw new Error(refuel.error);
    const { id } = refuel.value.record;
    const stationId = refuel.value.record.station.id;
    const failures: unknown[] = [];
    for (let round = 0; round < 40; round += 1) {
      const results = await Promise.allSettled([
        repository.updateRefuel(A.userId, vehicle.id, id, {
          ...fields("unused"),
          station: { kind: "existing", stationId },
          totalCents: 7_000 + round
        }),
        repository.renameStation(A.userId, stationId, {
          chain: "neste",
          location: `Synthetic Harbour ${round}`
        })
      ]);
      for (const result of results)
        if (result.status === "rejected") failures.push(result.reason);
        else if (!result.value.ok) failures.push(result.value.error);
    }
    expect(failures).toEqual([]);
  }, 30_000);
});

describe("an archived vehicle (4.1)", () => {
  it("comes back with its records and without its BMW connection, once and only for its owner", async () => {
    // Its own owner: a person has one BMW connection.
    const owner = await createOwner();
    as(owner);
    const vehicle = await createVehicle(owner);
    await addReading(vehicle.id, 84_100, 20);
    const connectionId = randomUUID();
    const connections = new BmwConnectionRepository(database.db);
    const attemptId = await signIn(connections, {
      ownerId: owner.userId,
      vehicleId: vehicle.id,
      connectionId,
      personalOwnerHash: "synthetic-m12h-restore"
    });
    await linkVehicle(connections, {
      ownerId: owner.userId,
      vehicleId: vehicle.id,
      connectionId,
      attemptId,
      vin: vehicle.vin
    });
    const restore = () => call(route.restore.POST, { vehicleId: vehicle.id });
    // Not archived: nothing to restore.
    expect((await restore()).status).toBe(404);
    expect((await call(route.archive.POST, { vehicleId: vehicle.id })).status).toBe(200);
    const archivedAt = async () =>
      (await services.vehicleService.list(owner, true)).find(({ id }) => id === vehicle.id)
        ?.archivedAt;
    expect(await archivedAt()).toBeInstanceOf(Date);

    as(B);
    expect((await restore()).status).toBe(404);
    session.currentPrincipal.mockResolvedValue(null);
    expect((await restore()).status).toBe(401);
    as(owner);
    expect((await restore()).status).toBe(200);
    expect((await restore()).status).toBe(404);

    expect(await archivedAt()).toBeNull();
    expect(await statuses(vehicle.id)).toEqual({ 84100: "accepted" });
    expect(
      await rows("select enabled from bmw_vehicle_links where vehicle_id = $1 and enabled", [
        vehicle.id
      ])
    ).toEqual([]);
    expect(
      await rows(
        "select actor_user_id from audit_records where action = 'vehicle.restored' and entity_id = $1",
        [vehicle.id]
      )
    ).toEqual([{ actor_user_id: owner.userId }]);
  });
});

describe("the date of a service event with an expense (part 2, minor note)", () => {
  it("moves the linked expenses of the old date, and only when asked", async () => {
    const { id: vehicleId } = await createVehicle();
    const answer = await call(
      route.events.POST,
      { vehicleId },
      eventBody(10, {
        idempotencyKey: randomUUID(),
        expense: { category: "maintenance", amountCents: 5_000, description: "with the visit" }
      })
    );
    const [event] = await rows<{ id: string; updated_at: Date }>(
      "select id, updated_at from service_events where vehicle_id = $1",
      [vehicleId]
    );
    expect(answer.status).toBe(201);
    const later = await call(
      route.expenses.POST,
      { vehicleId },
      {
        occurredOn: daysAgo(2),
        category: "maintenance",
        amountCents: 700,
        description: "paid later",
        eventId: event!.id,
        idempotencyKey: randomUUID()
      }
    );
    expect(later.status).toBe(201);
    const dates = async () =>
      Object.fromEntries(
        (
          await rows<{ description: string; day: string }>(
            "select description, occurred_on::text as day from expenses where vehicle_id = $1",
            [vehicleId]
          )
        ).map((row) => [row.description, row.day])
      );
    const move = async (days: number, moveExpenseDates: boolean) => {
      const [current] = await rows<{ updated_at: Date }>(
        "select updated_at from service_events where id = $1",
        [event!.id]
      );
      const result = await call(
        route.event.PATCH,
        { vehicleId, eventId: event!.id },
        eventPatch(days, { updatedAt: current!.updated_at, moveExpenseDates }),
        "PATCH"
      );
      expect(result.status).toBe(200);
    };
    await move(12, false);
    expect(await dates()).toEqual({ "with the visit": daysAgo(10), "paid later": daysAgo(2) });
    await move(10, false);
    await move(8, true);
    expect(await dates()).toEqual({ "with the visit": daysAgo(8), "paid later": daysAgo(2) });
  });
});
