import { randomUUID } from "node:crypto";

import {
  BmwConnectionRepository,
  FuelRepository,
  OdometerRepository,
  TelemetryRepository,
  createDatabase
} from "@mboard/db";
import { localCalendarDate, type ApplicationPrincipal } from "@mboard/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { linkVehicle, signIn } from "../../../packages/db/test/bmw-sign-in";

/*
 * Milestone 12i (ADR-033) through the real routes and repositories: the odometer typed with a
 * refuel of a car without BMW data. Only the session is mocked; the guarded mboard_test, synthetic
 * values and no request to BMW. Option lists and own pictures are in factory.integration.test.ts.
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
  throw new Error("Manual car tests require the guarded mboard_test database.");

const { database } = await import("@/lib/server/database");
const { getServerEnvironment } = await import("@/lib/server/env");
const services = await import("@/lib/server/services");
const refuelsRoute = await import("@/app/api/v1/vehicles/[vehicleId]/refuels/route");
const refuelRoute = await import("@/app/api/v1/vehicles/[vehicleId]/refuels/[refuelId]/route");
const readingsRoute = await import("@/app/api/v1/vehicles/[vehicleId]/odometer-readings/route");

const administrative = createDatabase(migrationUrl);
const worker = createDatabase(workerUrl);
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;
const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;

const principals: ApplicationPrincipal[] = [];
async function createOwner(): Promise<ApplicationPrincipal> {
  const userId = randomUUID();
  const email = `manual-${userId}@example.invalid`;
  await rows(
    "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic M12i', $2, true, true)",
    [userId, email]
  );
  const principal = { userId, email, role: "member" as const };
  principals.push(principal);
  return principal;
}

async function createVehicle(owner = A) {
  const id = randomUUID();
  const vin = `WBADUMMY${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
  await rows(
    "insert into vehicles (id, owner_id, model, vin, fuel_type) values ($1, $2, 'Synthetic car', $3, 'gasoline')",
    [id, owner.userId, vin]
  );
  return { id, vin };
}

/** A synthetic sign-in and link, as the routes store them; nothing contacts BMW. */
async function connect(owner: ApplicationPrincipal, vehicle: { id: string; vin: string }) {
  const connections = new BmwConnectionRepository(database.db);
  const connectionId = randomUUID();
  const scope = { ownerId: owner.userId, vehicleId: vehicle.id, connectionId };
  const attemptId = await signIn(connections, {
    ...scope,
    personalOwnerHash: `synthetic-m12i-${owner.userId}`
  });
  expect(await linkVehicle(connections, { ...scope, attemptId, vin: vehicle.vin })).toBe(true);
  return connectionId;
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

const as = (principal: ApplicationPrincipal | null) =>
  session.currentPrincipal.mockResolvedValue(principal);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the routes' own shapes
type Answer = { status: number; body: any };
async function call(
  handler: unknown,
  params: Record<string, string>,
  body?: unknown,
  method = "POST"
): Promise<Answer> {
  const response = await (
    handler as (request: Request, context: { params: Promise<object> }) => Promise<Response>
  )(
    new Request(`${origin}/synthetic`, {
      method,
      headers: { origin, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }),
    { params: Promise.resolve(params) }
  );
  return { status: response.status, body: await response.json().catch(() => null) };
}

const today = localCalendarDate(new Date());
/** 09:00 UTC of a day in the past: the same calendar day in Tallinn. */
const time = (days: number) =>
  `${new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)}T09:00:00.000Z`;

const refuelBody = (days: number, more: object = {}) => ({
  station: { chain: "neste", location: "Synthetic Harbour" },
  refuelledAt: time(days),
  grade: "95",
  litres: 40.5,
  totalCents: 7_005,
  idempotencyKey: randomUUID(),
  ...more
});
const addRefuel = (vehicleId: string, body: object) => call(refuelsRoute.POST, { vehicleId }, body);
const addReading = (vehicleId: string, km: number, days: number) =>
  call(readingsRoute.POST, { vehicleId }, { km, measuredAt: time(days) });

/** Everything a refuel may write for the vehicle. */
async function saved(vehicleId: string) {
  const [counts] = await rows<{ refuels: number; expenses: number }>(
    `select (select count(*)::int from refuels where vehicle_id = $1) as refuels,
            (select count(*)::int from expenses where vehicle_id = $1) as expenses`,
    [vehicleId]
  );
  const readings = await rows<{
    km: number;
    review_status: string;
    provenance: string;
    at: string;
  }>(
    `select km, review_status, provenance, to_char(measured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
       from odometer_readings where vehicle_id = $1 order by measured_at, km`,
    [vehicleId]
  );
  return { ...counts!, readings };
}

describe("the odometer with a refuel (ADR-033)", () => {
  it("saves a manual reading at the refuel's time, and nothing without a value", async () => {
    const { id } = await createVehicle();
    const plain = await addRefuel(id, refuelBody(9));
    expect([plain.status, plain.body.meta]).toEqual([201, { duplicate: false, odometer: null }]);
    expect(await saved(id)).toEqual({ refuels: 1, expenses: 1, readings: [] });

    const body = refuelBody(5, { odometerKm: 84_100 });
    const answer = await addRefuel(id, body);
    expect([answer.status, answer.body.meta]).toEqual([
      201,
      { duplicate: false, odometer: "recorded" }
    ]);
    // The refuel itself says nothing about kilometres.
    expect(JSON.stringify(answer.body.data)).not.toMatch(/odometer|84100/i);
    const reading = { km: 84_100, review_status: "accepted", provenance: "manual", at: time(5) };
    expect(await saved(id)).toEqual({ refuels: 2, expenses: 2, readings: [reading] });
    expect((await services.maintenanceService.view(A, id))?.odometer?.km).toBe(84_100);

    // A replay creates neither a second refuel nor a second reading.
    const replay = await addRefuel(id, body);
    expect([replay.status, replay.body.meta]).toEqual([200, { duplicate: true, odometer: null }]);
    expect(replay.body.data.id).toBe(answer.body.data.id);
    // Another refuel at the same moment with the same value finds the reading that is there.
    const same = await addRefuel(id, refuelBody(5, { odometerKm: 84_100 }));
    expect([same.status, same.body.meta.odometer]).toEqual([201, "duplicate"]);
    expect(await saved(id)).toEqual({ refuels: 3, expenses: 3, readings: [reading] });

    // Deleting a refuel keeps the reading.
    const refuelId = answer.body.data.id as string;
    const gone = await call(refuelRoute.DELETE, { vehicleId: id, refuelId }, undefined, "DELETE");
    expect(gone.status).toBeLessThan(300);
    expect(await saved(id)).toEqual({ refuels: 2, expenses: 2, readings: [reading] });
    // Editing one doesn't take the field.
    const edit = await call(
      refuelRoute.PATCH,
      { vehicleId: id, refuelId: same.body.data.id },
      { ...refuelBody(5), idempotencyKey: undefined, odometerKm: 84_200 },
      "PATCH"
    );
    expect(edit.status).toBe(400);
  });

  it("asks before a jump and saves nothing; the same request with the confirmation saves all", async () => {
    const { id } = await createVehicle();
    await addReading(id, 84_100, 20);
    const before = await saved(id);
    const body = refuelBody(5, {
      odometerKm: 842_100,
      station: { chain: "neste", location: "Only Asked" }
    });
    const asked = await addRefuel(id, body);
    expect([asked.status, asked.body.error.code]).toEqual([
      409,
      "odometer_jump_confirmation_required"
    ]);
    expect(asked.body.error.detail.jump).toEqual({
      differenceKm: 758_000,
      lastKm: 84_100,
      lastMeasuredAt: time(20)
    });
    expect(await saved(id)).toEqual(before);
    // No station was left behind either.
    expect(
      await rows("select 1 from fuel_stations where owner_id = $1 and location = 'Only Asked'", [
        A.userId
      ])
    ).toEqual([]);

    const confirmed = await addRefuel(id, { ...body, confirmJump: true });
    expect([confirmed.status, confirmed.body.meta.odometer]).toEqual([201, "recorded"]);
    // The answer may get lost: the same request again changes nothing.
    expect((await addRefuel(id, { ...body, confirmJump: true })).status).toBe(200);
    const after = await saved(id);
    expect([after.refuels, after.expenses]).toEqual([1, 1]);
    expect(after.readings.map(({ km }) => km)).toEqual([84_100, 842_100]);
  });

  it("saves the refuel and sets a reading aside that doesn't fit the others", async () => {
    const { id } = await createVehicle();
    await addReading(id, 84_100, 20);
    await addReading(id, 84_600, 2);
    const answer = await addRefuel(id, refuelBody(5, { odometerKm: 84_900 }));
    expect([answer.status, answer.body.meta.odometer]).toEqual([201, "needs_review"]);
    const after = await saved(id);
    expect([after.refuels, after.expenses]).toEqual([1, 1]);
    expect(after.readings.map(({ km, review_status }) => [km, review_status])).toEqual([
      [84_100, "accepted"],
      [84_900, "needs_review"],
      [84_600, "accepted"]
    ]);
    // A reading that the owner has marked as wrong isn't brought back by typing it again.
    await rows(
      "update odometer_readings set review_status = 'rejected', rejected_at = now(), rejected_by_user_id = owner_id where vehicle_id = $1 and km = 84900",
      [id]
    );
    const again = await addRefuel(id, refuelBody(5, { odometerKm: 84_900 }));
    expect([again.status, again.body.meta.odometer]).toEqual([201, "rejected"]);
    expect((await saved(id)).readings).toHaveLength(3);
  });

  it("rolls everything back when the reading or the refuel fails", async () => {
    const { id } = await createVehicle();
    const repository = new FuelRepository(database.db);
    const input = (more: object) => ({
      station: { kind: "new" as const, chain: "neste" as const, location: "Synthetic Rollback" },
      refuelledAt: new Date(time(3)),
      grade: "95" as const,
      litres: 40,
      totalCents: 7_000,
      idempotencyKey: randomUUID(),
      odometer: { km: 84_100, confirmJump: false },
      ...more
    });
    // The last write (the reading) is refused by the database, then an earlier one (the refuel).
    for (const more of [{ odometer: { km: -1, confirmJump: true } }, { litres: 999 }])
      await expect(repository.createRefuel(A.userId, id, input(more))).rejects.toThrow();
    expect(await saved(id)).toEqual({ refuels: 0, expenses: 0, readings: [] });
    expect(
      await rows("select 1 from fuel_stations where owner_id = $1 and location = $2", [
        A.userId,
        "Synthetic Rollback"
      ])
    ).toEqual([]);
    // The route refuses what the form can't send.
    for (const odometerKm of [-1, 1.5, 10_000_000, "84100"])
      expect((await addRefuel(id, refuelBody(3, { odometerKm }))).status).toBe(400);
    expect((await saved(id)).refuels).toBe(0);
  });

  it("is refused for another owner and without a session", async () => {
    const { id } = await createVehicle();
    as(B);
    expect((await addRefuel(id, refuelBody(3, { odometerKm: 84_100 }))).status).toBe(404);
    as(null);
    expect((await addRefuel(id, refuelBody(3, { odometerKm: 84_100 }))).status).toBe(401);
    expect(await saved(id)).toEqual({ refuels: 0, expenses: 0, readings: [] });
  });
});

describe("a car that receives BMW data", () => {
  it("isn't asked for the odometer and refuses one; by hand again after a disconnection", async () => {
    // Its own owner: a person has one BMW connection.
    const owner = await createOwner();
    as(owner);
    const vehicle = await createVehicle(owner);
    const asks = async () =>
      (await services.fuelService.formContext(owner, vehicle.id))?.asksOdometer;
    expect(await asks()).toBe(true);
    expect(await services.overviewService.bmwData(owner, vehicle.id)).toEqual({
      receivesData: false,
      hadLink: false
    });

    const connectionId = await connect(owner, vehicle);
    expect(await asks()).toBe(false);
    expect(await services.overviewService.bmwData(owner, vehicle.id)).toEqual({
      receivesData: true,
      hadLink: true
    });
    // A form that was open during the sign-in: nothing is saved, and the message says what to do.
    const body = refuelBody(3, { odometerKm: 84_100 });
    const refused = await addRefuel(vehicle.id, body);
    expect([refused.status, refused.body.error.code]).toEqual([409, "odometer_from_bmw"]);
    expect(await saved(vehicle.id)).toEqual({ refuels: 0, expenses: 0, readings: [] });
    expect((await addRefuel(vehicle.id, { ...body, odometerKm: null })).status).toBe(201);
    expect(await saved(vehicle.id)).toEqual({ refuels: 1, expenses: 1, readings: [] });

    // BMW needs the owner's action: it is meant to come back, so it still counts as connected.
    await rows("update bmw_connections set status = 'reauthorization_required' where id = $1", [
      connectionId
    ]);
    expect(await asks()).toBe(false);
    await rows(
      "update bmw_connections set status = 'disconnected', live_enabled = false where id = $1",
      [connectionId]
    );
    await rows("update bmw_vehicle_links set enabled = false where vehicle_id = $1", [vehicle.id]);
    expect(await asks()).toBe(true);
    expect(await services.overviewService.bmwData(owner, vehicle.id)).toEqual({
      receivesData: false,
      hadLink: true
    });
    // Another owner learns nothing about it.
    expect(await services.overviewService.bmwData(B, vehicle.id)).toBeNull();
    expect(await services.fuelService.formContext(B, vehicle.id)).toBeNull();
  });
});

describe("the lock order: odometer, then the vehicle (ADR-033)", () => {
  const ROUNDS = 40;
  const MANUAL = 4;
  const refuelAt = (moment: Date, km: number) => ({
    station: { kind: "new" as const, chain: "neste" as const, location: "Synthetic Race" },
    refuelledAt: moment,
    grade: "95" as const,
    litres: 40,
    totalCents: 7_000,
    idempotencyKey: randomUUID(),
    odometer: { km, confirmJump: true }
  });

  it("finishes 40 rounds of refuels against each other and against manual readings", async () => {
    const { id } = await createVehicle();
    const refuels = new FuelRepository(database.db);
    const readings = new OdometerRepository(database.db);
    const start = Date.parse(time(60));
    const failures: unknown[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const at = (step: number) => new Date(start + (round * 4 + step) * 60_000);
      const km = 80_000 + round * 4;
      const results = await Promise.allSettled([
        refuels.createRefuel(A.userId, id, refuelAt(at(0), km)),
        refuels.createRefuel(A.userId, id, refuelAt(at(1), km + 1)),
        readings.addManual({
          ownerId: A.userId,
          vehicleId: id,
          km: km + 2,
          measuredAt: at(2),
          confirmJump: true
        }),
        // Without an odometer: it only share-locks the vehicle.
        refuels.createRefuel(A.userId, id, { ...refuelAt(at(3), 0), odometer: null })
      ]);
      for (const result of results)
        if (result.status === "rejected") failures.push(result.reason);
        else if (result.value && "ok" in result.value && !result.value.ok)
          failures.push(result.value.error);
    }
    expect(failures).toEqual([]);
    const after = await saved(id);
    expect([after.refuels, after.expenses]).toEqual([3 * ROUNDS, 3 * ROUNDS]);
    expect(after.readings).toHaveLength(3 * ROUNDS);
    expect(after.readings.every(({ review_status }) => review_status === "accepted")).toBe(true);
  }, 60_000);

  it("finishes 40 rounds of manual readings and refuels against BMW's ingestion", async () => {
    const owner = await createOwner();
    as(owner);
    const vehicle = await createVehicle(owner);
    const connectionId = await connect(owner, vehicle);
    const claimToken = randomUUID();
    const [run] = await rows<{ id: string }>(
      `update sync_runs set status = 'running', claim_token = $2, claim_expires_at = now() + interval '5 minutes',
              started_at = now()
        where id = (select id from sync_runs where connection_id = $1 limit 1) returning id`,
      [connectionId, claimToken]
    );
    const telemetry = new TelemetryRepository(worker.db);
    const refuels = new FuelRepository(database.db);
    const readings = new OdometerRepository(database.db);
    const start = Date.parse(time(60));
    const failures: unknown[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const at = (step: number) => new Date(start + (round * 3 + step) * 60_000);
      const km = 80_000 + round * 3;
      const results = await Promise.allSettled([
        telemetry.ingest({
          ownerId: owner.userId,
          vehicleId: vehicle.id,
          connectionId,
          source: "bmw_rest",
          receivedAt: new Date(),
          syncRunId: run!.id,
          syncClaimToken: claimToken,
          measurements: [
            {
              descriptor: "vehicle.vehicle.travelledDistance",
              measuredAt: at(0),
              observedAt: at(0),
              providerEnvelopeAt: null,
              normalizedValue: km,
              normalizedStatusCode: null,
              structuredValue: null,
              canonicalUnit: "km",
              originalValue: String(km),
              originalUnit: "km",
              availability: "available",
              reason: null,
              dedupKey: `synthetic-race-${km}-${vehicle.id}`
            }
          ]
        }),
        // Several at once, so that one holds the odometer lock whenever the ingestion asks for it.
        ...Array.from({ length: MANUAL }, (_, index) =>
          readings.addManual({
            ownerId: owner.userId,
            vehicleId: vehicle.id,
            km: km + 1,
            measuredAt: new Date(at(1).getTime() + index * 1_000),
            confirmJump: true
          })
        ),
        // Takes the odometer lock and the vehicle, then learns that the car is connected.
        refuels.createRefuel(owner.userId, vehicle.id, refuelAt(at(2), km + 2))
      ]);
      for (const result of results)
        if (result.status === "rejected") failures.push(result.reason);
        else if (
          result.value &&
          typeof result.value === "object" &&
          "ok" in result.value &&
          !result.value.ok &&
          result.value.error !== "odometer_from_bmw"
        )
          failures.push(result.value.error);
    }
    expect(failures).toEqual([]);
    const after = await saved(vehicle.id);
    expect(after.refuels).toBe(0);
    expect(after.readings).toHaveLength((MANUAL + 1) * ROUNDS);
  }, 60_000);
});
