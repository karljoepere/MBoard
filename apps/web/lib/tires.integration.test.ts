import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AttachmentRepository,
  GarageRepository,
  MaintenanceRepository,
  OdometerRepository,
  TireRepository,
  createDatabase,
  readDatabaseEnvironment,
  users
} from "@mboard/db";
import {
  AttachmentService,
  MaintenanceService,
  TireService,
  type ApplicationPrincipal,
  type SwitchInput,
  type TireSetCreateInput,
  type VehicleWrite,
  type WheelSetFields
} from "@mboard/domain";
import { LocalFileStorage } from "@mboard/integrations";
import { syntheticJpegWithGps, syntheticPdf } from "@mboard/integrations/testing";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// All data is synthetic. No owner tire set, wheel or mileage is used.

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Tire integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Tire integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Tire integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Tire integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());
const garage = new GarageRepository(runtime.db);
const odometer = new OdometerRepository(runtime.db);
const tires = new TireRepository(runtime.db);
const maintenanceRepository = new MaintenanceRepository(runtime.db);
const clock = () => new Date("2026-06-15T09:00:00Z");
const service = new TireService(
  garage,
  odometer,
  tires,
  (ownerId, vehicleId) => maintenanceRepository.listEvents(ownerId, vehicleId),
  clock
);
const maintenance = new MaintenanceService(garage, odometer, maintenanceRepository, clock);
const log = vi.fn();
let storageRoot = "";
let attachments: AttachmentService;

const ownerA = randomUUID();
const ownerB = randomUUID();
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});
const A = principal(ownerA);
const B = principal(ownerB);

const vehicleWrite = (model: string): VehicleWrite => ({
  registrationNumber: null,
  vin: null,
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

const axle = (diameterIn: number | null, widthIn: number | null, offsetMm: number | null) => ({
  diameterIn,
  widthIn,
  offsetMm
});

function wheels(
  overrides: Partial<WheelSetFields> = {}
): WheelSetFields & { idempotencyKey: string } {
  return {
    brand: "Synthetic",
    model: `Wheel ${randomUUID().slice(0, 4)}`,
    front: axle(18, 9, 35),
    rear: axle(18, 10, 40),
    frontSpacerMm: 0,
    rearSpacerMm: 12,
    notes: null,
    idempotencyKey: randomUUID(),
    ...overrides
  };
}

const size = (widthMm: number, aspectRatio: number, rimDiameterIn = 18) => ({
  widthMm,
  aspectRatio,
  rimDiameterIn,
  marking: null
});

function tireSet(overrides: Partial<TireSetCreateInput> = {}): TireSetCreateInput {
  return {
    brand: "Synthetic",
    model: `Grip ${randomUUID().slice(0, 4)}`,
    type: "summer",
    front: size(245, 40),
    rear: size(265, 35),
    wheelSetId: null,
    distanceBefore: { kind: "new", km: 0 },
    notes: null,
    idempotencyKey: randomUUID(),
    detachWheelsFromOtherSet: false,
    mount: null,
    ...overrides
  };
}

function switchInput(overrides: Partial<SwitchInput>): SwitchInput {
  return {
    targetTireSetId: "",
    date: "2026-04-10",
    km: 20_000,
    kmPrecision: "exact",
    expectedOpenPeriodId: null,
    fittingCost: null,
    idempotencyKey: randomUUID(),
    confirmChronology: false,
    ...overrides
  };
}

async function newVehicle(ownerId: string, model: string): Promise<string> {
  return (await garage.create(ownerId, vehicleWrite(model))).id;
}

async function addWheels(
  owner: ApplicationPrincipal,
  vehicleId: string,
  overrides: Partial<WheelSetFields> = {}
) {
  const result = await service.createWheelSet(owner, vehicleId, wheels(overrides));
  if (!result.ok) throw new Error(`Wheels fixture failed: ${result.error}`);
  return result.value.record;
}

async function addTires(
  owner: ApplicationPrincipal,
  vehicleId: string,
  overrides: Partial<TireSetCreateInput> = {}
) {
  const result = await service.createTireSet(owner, vehicleId, tireSet(overrides));
  if (!result.ok) throw new Error(`Tire set fixture failed: ${result.error}`);
  return result.value.record;
}

async function openPeriodId(
  owner: ApplicationPrincipal,
  vehicleId: string
): Promise<string | null> {
  const view = await service.view(owner, vehicleId);
  return view?.openPeriod?.id ?? null;
}

/** Runs raw SQL as the web role in the owner's RLS context; the transaction is rolled back. */
async function asOwnerRolledBack(ownerId: string, statement: string, values: unknown[]) {
  const client = await runtime.pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('mboard.owner_id', $1, true)", [ownerId]);
    return await client.query(statement, values);
  } finally {
    await client.query("rollback");
    client.release();
  }
}

let vehicleA = "";
let vehicleA2 = "";
let vehicleB = "";

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "mboard-tire-integration-"));
  attachments = new AttachmentService(
    garage,
    new AttachmentRepository(runtime.db),
    new LocalFileStorage(storageRoot),
    new SharpUploadProcessor(),
    { quotaBytes: 250 * 1024 * 1024, log }
  );
  await administrative.db.insert(users).values(
    [ownerA, ownerB].map((id, index) => ({
      id,
      email: `tires-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Tire Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = await newVehicle(ownerA, "Synthetic Tire A");
  vehicleA2 = await newVehicle(ownerA, "Synthetic Tire A2");
  vehicleB = await newVehicle(ownerB, "Synthetic Tire B");
});

afterAll(async () => {
  // Remove this suite's attachment rows so whole-table checks in other suites are unaffected.
  for (const ownerId of [ownerA, ownerB])
    await administrative.pool.query("delete from tire_set_attachments where owner_id = $1; ", [
      ownerId
    ]);
  await administrative.pool.query("delete from attachments where owner_id = any($1::uuid[])", [
    [ownerA, ownerB]
  ]);
  await rm(storageRoot, { recursive: true, force: true });
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("migration 0013 at the database boundary", () => {
  it("creates the four tables with forced RLS, web grants and no worker grant", async () => {
    const tables = ["wheel_sets", "tire_sets", "tire_usage_periods", "tire_set_attachments"];
    const forced = await administrative.pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    expect(forced.rowCount).toBe(4);
    const grants = await administrative.pool.query<{ table_name: string; privilege_type: string }>(
      "select table_name, privilege_type from information_schema.role_table_grants where grantee = 'mboard_test_app' and table_name = any($1::text[]) order by table_name, privilege_type",
      [tables]
    );
    const byTable = (name: string) =>
      grants.rows.filter((row) => row.table_name === name).map((row) => row.privilege_type);
    for (const name of ["wheel_sets", "tire_sets", "tire_usage_periods"])
      expect(byTable(name)).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    expect(byTable("tire_set_attachments")).toEqual(["DELETE", "INSERT", "SELECT"]);
    for (const name of tables)
      await expect(worker.pool.query(`select 1 from ${name} limit 1`)).rejects.toMatchObject({
        code: "42501"
      });
  });

  it("refuses rows without an owner context and rows forged for another owner", async () => {
    await expect(runtime.pool.query("select * from tire_sets")).resolves.toMatchObject({
      rowCount: 0
    });
    const client = await runtime.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerB]);
      await expect(
        client.query(
          "insert into wheel_sets (owner_id, vehicle_id, brand, idempotency_key) values ($1, $2, 'Forged', gen_random_uuid())",
          [ownerA, vehicleA]
        )
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  it("enforces the CHECK constraints and composite keys for every role", async () => {
    const ws = await addWheels(A, vehicleA2);
    const set = await addTires(A, vehicleA2, { wheelSetId: ws.id });
    const client = await runtime.pool.connect();
    const attempt = async (statement: string, values: unknown[]) => {
      await client.query("savepoint attempt");
      try {
        await client.query(statement, values);
        return null;
      } catch (error) {
        return (
          (error as { code?: string; constraint?: string }).constraint ??
          (error as { code?: string }).code
        );
      } finally {
        await client.query("rollback to savepoint attempt");
      }
    };
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerA]);
      const period =
        "insert into tire_usage_periods (owner_id, vehicle_id, tire_set_id, wheel_set_id, start_on, start_precision, start_km, start_km_precision, end_on, end_precision, end_km, end_km_precision, idempotency_key) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, gen_random_uuid())";
      const base = [ownerA, vehicleA2, set.id, ws.id];
      expect(
        await attempt(period, [...base, "2025-03-15", "month", null, null, null, null, null, null])
      ).toBe("tire_usage_periods_start_date_valid");
      expect(
        await attempt(period, [...base, "2025-03-01", "exact", 100, null, null, null, null, null])
      ).toBe("tire_usage_periods_start_km_precision_consistent");
      expect(
        await attempt(period, [
          ...base,
          "2025-03-10",
          "exact",
          10_000,
          "exact",
          "2025-03-01",
          "exact",
          12_000,
          "exact"
        ])
      ).toBe("tire_usage_periods_date_order");
      expect(
        await attempt(period, [
          ...base,
          "2025-03-01",
          "exact",
          12_000,
          "exact",
          "2025-04-01",
          "exact",
          11_000,
          "exact"
        ])
      ).toBe("tire_usage_periods_km_order");
      // A month-precision end in the start's month is a valid order.
      expect(
        await attempt(period, [
          ...base,
          "2025-03-10",
          "exact",
          null,
          null,
          "2025-03-01",
          "month",
          null,
          null
        ])
      ).toBeNull();
      expect(
        await attempt(
          "update tire_sets set distance_before_kind = 'new', distance_before_km = 5 where id = $1",
          [set.id]
        )
      ).toBe("tire_sets_distance_before_consistent");
      expect(
        await attempt("update tire_sets set front_width_mm = 247 where id = $1", [set.id])
      ).toBe("tire_sets_front_width_valid");
      expect(
        await attempt("update tire_sets set rear_marking = '94V; drop' where id = $1", [set.id])
      ).toBe("tire_sets_rear_marking_valid");
      expect(
        await attempt("update wheel_sets set front_width_in = 9.25 where id = $1", [ws.id])
      ).toBe("wheel_sets_front_width_valid");
      expect(
        await attempt("update wheel_sets set brand = null, model = null where id = $1", [ws.id])
      ).toBe("wheel_sets_name_required");
      // Another vehicle's wheels cannot be referenced (composite owner+vehicle key).
      const otherWheels = await addWheels(A, vehicleA);
      expect(
        await attempt("update tire_sets set wheel_set_id = $1 where id = $2", [
          otherWheels.id,
          set.id
        ])
      ).toBe("tire_sets_owner_wheel_set_fk");
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
});

describe("wheels and tire sets", () => {
  it("creates a staggered and a square set idempotently and refuses a key from another vehicle", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Create");
    const ws = await addWheels(A, vehicle);
    const key = randomUUID();
    const input = tireSet({ idempotencyKey: key, wheelSetId: ws.id });
    const first = await service.createTireSet(A, vehicle, input);
    const replay = await service.createTireSet(A, vehicle, input);
    expect(first).toMatchObject({ ok: true, value: { created: true } });
    expect(replay).toMatchObject({ ok: true, value: { created: false } });
    if (!first.ok || !replay.ok) throw new Error("unreachable");
    expect(replay.value.record.id).toBe(first.value.record.id);
    expect(first.value.record.rear).toEqual(size(265, 35));
    expect(await service.createTireSet(A, vehicleA2, input)).toEqual({
      ok: false,
      error: "idempotency_conflict"
    });
    const square = await addTires(A, vehicle, {
      front: size(255, 35, 18.5),
      rear: size(255, 35, 18.5)
    });
    expect(square.front).toEqual(square.rear);
    expect(square.front.rimDiameterIn).toBe(18.5);
  });

  it("moves wheels from a stored set only after confirmation and never from the set on the car", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Wheels Move");
    const shared = await addWheels(A, vehicle);
    const first = await addTires(A, vehicle, { wheelSetId: shared.id });
    const withoutConfirmation = await service.createTireSet(
      A,
      vehicle,
      tireSet({ wheelSetId: shared.id })
    );
    expect(withoutConfirmation).toMatchObject({
      ok: false,
      error: "wheels_in_use",
      detail: { otherTireSet: { id: first.id } }
    });
    const moved = await service.createTireSet(
      A,
      vehicle,
      tireSet({ wheelSetId: shared.id, detachWheelsFromOtherSet: true })
    );
    expect(moved.ok).toBe(true);
    if (!moved.ok) throw new Error("unreachable");
    const view = await service.view(A, vehicle);
    expect(view?.tireSets.find((entry) => entry.set.id === first.id)?.set.wheelSetId).toBeNull();
    // Mount the new set; its wheels can no longer be taken by another set.
    expect(
      (
        await service.switchTires(
          A,
          vehicle,
          switchInput({ targetTireSetId: moved.value.record.id })
        )
      ).ok
    ).toBe(true);
    expect(
      await service.updateTireSet(A, vehicle, first.id, {
        ...tireSet({ wheelSetId: shared.id, detachWheelsFromOtherSet: true }),
        brand: "Synthetic",
        model: first.model
      })
    ).toMatchObject({ ok: false, error: "wheels_on_car" });
    // The database refuses two non-archived sets on the same wheels even for a forged write.
    await expect(
      asOwnerRolledBack(ownerA, "update tire_sets set wheel_set_id = $1 where id = $2", [
        shared.id,
        first.id
      ])
    ).rejects.toMatchObject({ code: "23505", constraint: "tire_sets_current_wheels_unique" });
  });

  it("deletes only unused sets and wheels; otherwise they are archived", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Delete");
    const ws = await addWheels(A, vehicle);
    const spare = await addWheels(A, vehicle);
    const unused = await addTires(A, vehicle);
    expect(await service.deleteTireSet(A, vehicle, unused.id)).toEqual({ ok: true, value: true });
    const used = await addTires(A, vehicle, { wheelSetId: ws.id });
    const other = await addTires(A, vehicle);
    expect(
      (await service.switchTires(A, vehicle, switchInput({ targetTireSetId: used.id }))).ok
    ).toBe(true);
    expect(await service.deleteTireSet(A, vehicle, used.id)).toEqual({
      ok: false,
      error: "tire_set_in_use"
    });
    expect(await service.archiveTireSet(A, vehicle, used.id)).toEqual({
      ok: false,
      error: "tire_set_on_car"
    });
    // A set with only a linked expense is in use too.
    const expense = await maintenance.createExpense(A, vehicle, {
      occurredOn: "2026-05-01",
      occurredOnLatest: null,
      category: "wheels_tires",
      amountCents: 40_000,
      amountPrecision: "exact",
      description: null,
      eventId: null,
      tireSetId: other.id,
      modificationId: null,
      source: "app",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    expect(expense.ok).toBe(true);
    expect(await service.deleteTireSet(A, vehicle, other.id)).toEqual({
      ok: false,
      error: "tire_set_in_use"
    });
    expect(await service.archiveTireSet(A, vehicle, other.id)).toMatchObject({ ok: true });
    // Wheels: in use by a non-archived set cannot be archived; used wheels cannot be deleted.
    expect(await service.setWheelSetArchived(A, vehicle, ws.id, true)).toMatchObject({
      ok: false,
      error: "wheel_set_in_use"
    });
    expect(await service.deleteWheelSet(A, vehicle, ws.id)).toEqual({
      ok: false,
      error: "wheel_set_in_use"
    });
    expect(await service.deleteWheelSet(A, vehicle, spare.id)).toEqual({ ok: true, value: true });
  });

  it("unarchives a set without wheels when its former wheels are now another set's", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Unarchive");
    const ws = await addWheels(A, vehicle);
    const old = await addTires(A, vehicle, { wheelSetId: ws.id });
    expect((await service.archiveTireSet(A, vehicle, old.id)).ok).toBe(true);
    // Archived sets are outside the uniqueness rule, so the wheels are free for another set.
    await addTires(A, vehicle, { wheelSetId: ws.id });
    const restored = await service.unarchiveTireSet(A, vehicle, old.id);
    expect(restored).toMatchObject({
      ok: true,
      value: { wheelsCleared: true, record: { wheelSetId: null, archivedAt: null } }
    });
  });
});

describe("archiving a set with its wheels (M6 follow-up)", () => {
  it("archives the set and, when asked, its wheels in one transaction", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Archive Both");
    const ws = await addWheels(A, vehicle);
    const set = await addTires(A, vehicle, { wheelSetId: ws.id });
    expect(
      await service.archiveTireSet(A, vehicle, set.id, { alsoArchiveWheels: true })
    ).toMatchObject({
      ok: true,
      value: { wheelsArchived: true, record: { id: set.id, wheelSetId: ws.id } }
    });
    const view = await service.view(A, vehicle);
    expect(view?.tireSets.find((entry) => entry.set.id === set.id)?.status).toBe("archived");
    const wheelsView = view?.wheelSets.find((entry) => entry.wheels.id === ws.id);
    expect(wheelsView?.wheels.archivedAt).not.toBeNull();
    // The archived set still references the wheels: "Used by … (archived)".
    expect(wheelsView?.referencedBy).toEqual([
      { id: set.id, name: `Synthetic ${set.model}`, status: "archived" }
    ]);
    expect(wheelsView?.usedBy).toBeNull();
  });

  it("archives only the set without the option (the default) and keeps the wheels active", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Archive Set Only");
    const ws = await addWheels(A, vehicle);
    const set = await addTires(A, vehicle, { wheelSetId: ws.id });
    expect(await service.archiveTireSet(A, vehicle, set.id)).toMatchObject({
      ok: true,
      value: { wheelsArchived: false }
    });
    const wheelsView = (await service.view(A, vehicle))?.wheelSets.find(
      (entry) => entry.wheels.id === ws.id
    );
    expect(wheelsView?.wheels.archivedAt).toBeNull();
    expect(wheelsView?.referencedBy.map((user) => user.status)).toEqual(["archived"]);
    // Wheels referenced only by archived sets can be archived on their own.
    expect(await service.setWheelSetArchived(A, vehicle, ws.id, true)).toMatchObject({ ok: true });
    // A set without wheels ignores the option.
    const bare = await addTires(A, vehicle);
    expect(
      await service.archiveTireSet(A, vehicle, bare.id, { alsoArchiveWheels: true })
    ).toMatchObject({ ok: true, value: { wheelsArchived: false } });
  });

  it("rolls back the set's archive when its wheels cannot be archived", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Archive Rollback");
    const ws = await addWheels(A, vehicle);
    const mounted = await addTires(A, vehicle, { wheelSetId: ws.id });
    expect(
      (await service.switchTires(A, vehicle, switchInput({ targetTireSetId: mounted.id }))).ok
    ).toBe(true);
    const stored = await addTires(A, vehicle);
    // Forge a state the service never creates: the stored set points at the wheels that are on
    // the car (the mounted set is detached first so the uniqueness index allows it).
    await administrative.pool.query(
      "update tire_sets set wheel_set_id = null where owner_id = $1 and id = $2",
      [ownerA, mounted.id]
    );
    await administrative.pool.query(
      "update tire_sets set wheel_set_id = $3 where owner_id = $1 and id = $2",
      [ownerA, stored.id, ws.id]
    );
    expect(
      await service.archiveTireSet(A, vehicle, stored.id, { alsoArchiveWheels: true })
    ).toMatchObject({ ok: false, error: "wheel_set_in_use" });
    const view = await service.view(A, vehicle);
    // Neither happened: the set is still stored and the wheels are still active.
    expect(view?.tireSets.find((entry) => entry.set.id === stored.id)?.status).toBe("stored");
    expect(
      view?.wheelSets.find((entry) => entry.wheels.id === ws.id)?.wheels.archivedAt
    ).toBeNull();
  });

  it("lists every referencing set under Used by, the non-archived one first", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Used By");
    const ws = await addWheels(A, vehicle);
    const unused = await addWheels(A, vehicle);
    const old = await addTires(A, vehicle, {
      brand: "Synthetic",
      model: "Zeta",
      wheelSetId: ws.id
    });
    expect((await service.archiveTireSet(A, vehicle, old.id)).ok).toBe(true);
    const current = await addTires(A, vehicle, {
      brand: "Synthetic",
      model: "Alpha",
      wheelSetId: ws.id
    });
    const view = await service.view(A, vehicle);
    expect(view?.wheelSets.find((entry) => entry.wheels.id === ws.id)?.referencedBy).toEqual([
      { id: current.id, name: "Synthetic Alpha", status: "stored" },
      { id: old.id, name: "Synthetic Zeta", status: "archived" }
    ]);
    expect(view?.wheelSets.find((entry) => entry.wheels.id === unused.id)?.referencedBy).toEqual(
      []
    );
  });
});

describe("switching tires", () => {
  it("mounts, switches with a fitting cost in one transaction and replays idempotently", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Switch");
    const winterWheels = await addWheels(A, vehicle);
    const summerWheels = await addWheels(A, vehicle);
    const winter = await addTires(A, vehicle, {
      type: "winter_friction",
      wheelSetId: winterWheels.id
    });
    const summer = await addTires(A, vehicle, { wheelSetId: summerWheels.id });
    // First mount: no open period.
    const first = await service.switchTires(
      A,
      vehicle,
      switchInput({ targetTireSetId: winter.id, date: "2025-11-01", km: 10_000 })
    );
    expect(first).toMatchObject({ ok: true, value: { closedPeriodId: null, created: true } });
    if (!first.ok) throw new Error("unreachable");
    const key = randomUUID();
    const input = switchInput({
      targetTireSetId: summer.id,
      date: "2026-04-10",
      km: 14_500,
      expectedOpenPeriodId: first.value.openedPeriod.id,
      fittingCost: { amountCents: 6_000, amountPrecision: "exact", performer: "Synthetic Tyres" },
      idempotencyKey: key
    });
    const switched = await service.switchTires(A, vehicle, input);
    expect(switched).toMatchObject({
      ok: true,
      value: {
        closedPeriodId: first.value.openedPeriod.id,
        created: true,
        expense: {
          category: "wheels_tires",
          tireSetId: summer.id,
          occurredOn: "2026-04-10",
          amountCents: 6_000,
          description: "Synthetic Tyres"
        }
      }
    });
    const replay = await service.switchTires(A, vehicle, input);
    expect(replay).toMatchObject({ ok: true, value: { created: false } });
    if (!switched.ok || !replay.ok) throw new Error("unreachable");
    expect(replay.value.openedPeriod.id).toBe(switched.value.openedPeriod.id);
    expect(replay.value.expense?.id).toBe(switched.value.expense?.id);
    const expenses = await maintenance.expenses(A, vehicle);
    expect(expenses.filter((expense) => expense.tireSetId === summer.id)).toHaveLength(1);
    // The fitting is a History expense; the switch itself adds no odometer reading.
    expect(await odometer.history(ownerA, vehicle)).toHaveLength(0);
    const view = await service.view(A, vehicle);
    expect(view?.current?.set.id).toBe(summer.id);
    const winterView = view?.tireSets.find((entry) => entry.set.id === winter.id);
    expect(winterView?.status).toBe("stored");
    expect(winterView?.breakdown.distance).toEqual({ state: "exact", km: 4_500 });
    expect(view?.tireSets.find((entry) => entry.set.id === summer.id)?.costs.recordedCents).toBe(
      6_000
    );
  });

  it("rolls back the whole switch when the fitting expense fails", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Rollback");
    const wheelsOne = await addWheels(A, vehicle);
    const wheelsTwo = await addWheels(A, vehicle);
    const one = await addTires(A, vehicle, { wheelSetId: wheelsOne.id });
    const two = await addTires(A, vehicle, { wheelSetId: wheelsTwo.id });
    const mounted = await service.switchTires(A, vehicle, switchInput({ targetTireSetId: one.id }));
    if (!mounted.ok) throw new Error("fixture");
    // The repository is called directly with an over-long performer the expenses CHECK refuses.
    await expect(
      tires.switchTires(ownerA, vehicle, {
        ...switchInput({
          targetTireSetId: two.id,
          date: "2026-05-01",
          km: 21_000,
          expectedOpenPeriodId: mounted.value.openedPeriod.id,
          fittingCost: { amountCents: 100, amountPrecision: "exact", performer: "x".repeat(300) }
        }),
        today: "2026-06-15"
      })
    ).rejects.toThrow();
    const view = await service.view(A, vehicle);
    expect(view?.openPeriod?.id).toBe(mounted.value.openedPeriod.id);
    expect(view?.openPeriod?.end).toBeNull();
    expect(view?.tireSets.find((entry) => entry.set.id === two.id)?.periods).toHaveLength(0);
    expect(await maintenance.expenses(A, vehicle)).toHaveLength(0);
  });

  it("lets exactly one of two concurrent switches win; the other gets a stale conflict", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Concurrent");
    const [w1, w2, w3] = [
      await addWheels(A, vehicle),
      await addWheels(A, vehicle),
      await addWheels(A, vehicle)
    ];
    const base = await addTires(A, vehicle, { wheelSetId: w1.id });
    const left = await addTires(A, vehicle, { wheelSetId: w2.id });
    const right = await addTires(A, vehicle, { wheelSetId: w3.id });
    const mounted = await service.switchTires(
      A,
      vehicle,
      switchInput({ targetTireSetId: base.id })
    );
    if (!mounted.ok) throw new Error("fixture");
    const open = mounted.value.openedPeriod.id;
    const results = await Promise.all([
      service.switchTires(
        A,
        vehicle,
        switchInput({
          targetTireSetId: left.id,
          date: "2026-05-01",
          km: 21_000,
          expectedOpenPeriodId: open
        })
      ),
      service.switchTires(
        A,
        vehicle,
        switchInput({
          targetTireSetId: right.id,
          date: "2026-05-01",
          km: 21_000,
          expectedOpenPeriodId: open
        })
      )
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, error: "stale_tire_state" }
    ]);
    const openRows = await administrative.pool.query(
      "select count(*)::int as count from tire_usage_periods where vehicle_id = $1 and end_on is null",
      [vehicle]
    );
    expect(openRows.rows[0]?.count).toBe(1);
  });

  it("rejects reversed km and dates, overlaps and an odometer conflict until confirmed", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Chronology");
    const [w1, w2] = [await addWheels(A, vehicle), await addWheels(A, vehicle)];
    const one = await addTires(A, vehicle, { wheelSetId: w1.id });
    const two = await addTires(A, vehicle, { wheelSetId: w2.id });
    const mounted = await service.switchTires(
      A,
      vehicle,
      switchInput({ targetTireSetId: one.id, date: "2026-03-01", km: 30_000 })
    );
    if (!mounted.ok) throw new Error("fixture");
    const open = mounted.value.openedPeriod.id;
    expect(
      await service.switchTires(
        A,
        vehicle,
        switchInput({
          targetTireSetId: two.id,
          date: "2026-05-01",
          km: 29_000,
          expectedOpenPeriodId: open
        })
      )
    ).toEqual({ ok: false, error: "km_below_open_start" });
    expect(
      await service.switchTires(
        A,
        vehicle,
        switchInput({
          targetTireSetId: two.id,
          date: "2026-02-01",
          km: 31_000,
          expectedOpenPeriodId: open
        })
      )
    ).toEqual({ ok: false, error: "date_before_open_start" });
    expect(
      await service.switchTires(
        A,
        vehicle,
        switchInput({
          targetTireSetId: two.id,
          date: "2026-07-01",
          km: 31_000,
          expectedOpenPeriodId: open
        })
      )
    ).toEqual({ ok: false, error: "future_date" });
    expect(
      await service.switchTires(
        A,
        vehicle,
        switchInput({
          targetTireSetId: one.id,
          date: "2026-05-01",
          km: 31_000,
          expectedOpenPeriodId: open
        })
      )
    ).toEqual({ ok: false, error: "already_on_car" });
    // A later manual reading lower than the switch km needs a confirmed review.
    await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle,
      km: 31_500,
      measuredAt: new Date("2026-05-20T10:00:00Z"),
      now: clock()
    });
    const review = await service.switchTires(
      A,
      vehicle,
      switchInput({
        targetTireSetId: two.id,
        date: "2026-05-01",
        km: 32_000,
        expectedOpenPeriodId: open
      })
    );
    expect(review).toMatchObject({
      ok: false,
      error: "chronology_review_required",
      detail: { review: { before: null, after: { km: 31_500, provenance: "manual" } } }
    });
    const confirmed = await service.switchTires(
      A,
      vehicle,
      switchInput({
        targetTireSetId: two.id,
        date: "2026-05-01",
        km: 32_000,
        expectedOpenPeriodId: open,
        confirmChronology: true
      })
    );
    expect(confirmed.ok).toBe(true);
    // A past period overlapping the closed one is refused, also with month precision.
    expect(
      await service.createPastPeriod(A, vehicle, one.id, {
        wheelSetId: w1.id,
        start: { on: "2026-04-01", precision: "exact", km: null, kmPrecision: null },
        end: { on: "2026-04-15", precision: "exact", km: null, kmPrecision: null },
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "period_overlap" });
    expect(
      await service.createPastPeriod(A, vehicle, one.id, {
        wheelSetId: w1.id,
        start: { on: "2025-10-01", precision: "month", km: null, kmPrecision: null },
        end: { on: "2026-03-01", precision: "month", km: null, kmPrecision: null },
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: true, value: expect.objectContaining({ created: true }) });
    // Ending in November cannot precede a period that starts in October at the latest.
    expect(
      await service.createPastPeriod(A, vehicle, one.id, {
        wheelSetId: w1.id,
        start: { on: "2025-09-01", precision: "exact", km: null, kmPrecision: null },
        end: { on: "2025-11-01", precision: "month", km: null, kmPrecision: null },
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "period_overlap" });
    // Ending in October may precede a start in October: month dates compare by earliest/latest day.
    expect(
      await service.createPastPeriod(A, vehicle, one.id, {
        wheelSetId: w1.id,
        start: { on: "2025-09-01", precision: "exact", km: null, kmPrecision: null },
        end: { on: "2025-10-01", precision: "month", km: null, kmPrecision: null },
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: true, value: expect.objectContaining({ created: true }) });
    // Reversed km within a period, and km running backwards against a later period.
    expect(
      await service.createPastPeriod(A, vehicle, one.id, {
        wheelSetId: w1.id,
        start: { on: "2024-04-01", precision: "exact", km: 9_000, kmPrecision: "exact" },
        end: { on: "2024-10-01", precision: "exact", km: 8_000, kmPrecision: "exact" },
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "invalid_km_range" });
    expect(
      await service.createPastPeriod(A, vehicle, one.id, {
        wheelSetId: w1.id,
        start: { on: "2024-04-01", precision: "exact", km: 9_000, kmPrecision: "exact" },
        end: { on: "2024-10-01", precision: "exact", km: 35_000, kmPrecision: "exact" },
        idempotencyKey: randomUUID()
      })
    ).toEqual({ ok: false, error: "km_chronology" });
  });

  it("changes the wheels of the mounted set with continuous distance and correct snapshots", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Change Wheels");
    const [oldWheels, newWheels] = [
      await addWheels(A, vehicle),
      await addWheels(A, vehicle, { rearSpacerMm: 0 })
    ];
    const set = await addTires(A, vehicle, {
      wheelSetId: oldWheels.id,
      distanceBefore: { kind: "exact", km: 1_000 }
    });
    const mounted = await service.switchTires(
      A,
      vehicle,
      switchInput({ targetTireSetId: set.id, date: "2026-03-01", km: 40_000 })
    );
    if (!mounted.ok) throw new Error("fixture");
    const changed = await service.changeWheels(A, vehicle, set.id, {
      wheelSetId: newWheels.id,
      date: "2026-04-01",
      km: 41_000,
      kmPrecision: "approximate",
      expectedOpenPeriodId: mounted.value.openedPeriod.id,
      idempotencyKey: randomUUID(),
      confirmChronology: false,
      detachWheelsFromOtherSet: false
    });
    expect(changed).toMatchObject({
      ok: true,
      value: { closedPeriodId: mounted.value.openedPeriod.id }
    });
    await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle,
      km: 42_500,
      measuredAt: new Date("2026-06-01T10:00:00Z"),
      now: clock()
    });
    const view = await service.view(A, vehicle);
    const entry = view?.tireSets.find((candidate) => candidate.set.id === set.id);
    expect(entry?.set.wheelSetId).toBe(newWheels.id);
    expect(entry?.periods.map((period) => period.wheelSetId)).toEqual([newWheels.id, oldWheels.id]);
    // 1,000 before + 1,000 (old wheels) + 1,500 (new wheels, approximate start) = ≈3,500.
    expect(entry?.breakdown.distance).toEqual({ state: "approximate", km: 3_500 });
    expect(
      await service.changeWheels(A, vehicle, set.id, {
        wheelSetId: newWheels.id,
        date: "2026-05-01",
        km: 42_000,
        kmPrecision: "exact",
        expectedOpenPeriodId: view?.openPeriod?.id ?? null,
        idempotencyKey: randomUUID(),
        confirmChronology: false,
        detachWheelsFromOtherSet: false
      })
    ).toEqual({ ok: false, error: "same_wheels" });
    // A plain edit cannot change the mounted set's wheels.
    expect(
      await service.updateTireSet(A, vehicle, set.id, {
        ...tireSet({ wheelSetId: oldWheels.id }),
        model: set.model
      })
    ).toEqual({ ok: false, error: "use_change_wheels" });
  });

  it("offers the nearest known reading from odometer readings and the owner's own events", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Nearest");
    await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle,
      km: 50_000,
      measuredAt: new Date("2026-03-01T10:00:00Z"),
      now: clock()
    });
    const ownEvent = await maintenance.createEvent(A, vehicle, {
      ownershipScope: "owner",
      occurredOn: "2026-04-20",
      occurredOnLatest: null,
      odometerKm: 51_200,
      odometerPrecision: "approximate",
      coverage: "none",
      source: "app",
      sourceReference: null,
      performer: "Synthetic Garage",
      notes: null,
      workItems: [{ description: "Synthetic check", scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: null
    });
    expect(ownEvent.ok).toBe(true);
    const previousOwner = await maintenance.createEvent(A, vehicle, {
      ownershipScope: "previous_owner",
      occurredOn: "2026-04-25",
      occurredOnLatest: null,
      odometerKm: 1,
      odometerPrecision: "exact",
      coverage: "none",
      source: "app",
      sourceReference: null,
      performer: "Earlier owner",
      notes: null,
      workItems: [{ description: "Synthetic history", scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: null
    });
    expect(previousOwner.ok).toBe(true);
    expect(await service.nearestReading(A, vehicle, "2026-04-26")).toMatchObject({
      km: 51_200,
      precision: "approximate",
      source: { kind: "service", performer: "Synthetic Garage" }
    });
    expect(await service.nearestReading(A, vehicle, "2026-03-05")).toMatchObject({
      km: 50_000,
      source: { kind: "odometer", provenance: "manual" }
    });
    expect(await service.nearestReading(A, vehicle, "2025-01-01")).toBeNull();
    expect(await service.nearestReading(B, vehicle, "2026-03-05")).toBeNull();
  });
});

describe("one wheel set, two tire sets (M12i)", () => {
  /** Summer tires on the only wheels and on the car since April; winter tires without wheels. */
  async function oneWheelSet(name: string) {
    const vehicle = await newVehicle(ownerA, name);
    const shared = await addWheels(A, vehicle);
    const summer = await addTires(A, vehicle, { wheelSetId: shared.id });
    const winter = await addTires(A, vehicle, { type: "winter_friction" });
    const mounted = await service.switchTires(
      A,
      vehicle,
      switchInput({ targetTireSetId: summer.id, date: "2024-04-10", km: 10_000 })
    );
    if (!mounted.ok) throw new Error(mounted.error);
    return { vehicle, shared, summer, winter, openId: mounted.value.openedPeriod.id };
  }
  const wheelsOf = async (vehicle: string) => {
    const view = await service.view(A, vehicle);
    return Object.fromEntries(
      (view?.tireSets ?? []).map(({ set, status }) => [set.id, [status, set.wheelSetId]])
    );
  };
  const auditCount = async (vehicle: string, action: string) =>
    (
      await administrative.pool.query(
        "select 1 from audit_records where vehicle_id = $1 and action = $2",
        [vehicle, action]
      )
    ).rowCount;

  it("swaps back and forth twice on the same wheels, with the cost and every period kept", async () => {
    const { vehicle, shared, summer, winter, openId } = await oneWheelSet("Synthetic One Wheels");
    let expectedOpenPeriodId = openId;
    const seasons = [
      [winter, summer, "2024-10-20", 14_000],
      [summer, winter, "2025-04-12", 18_000],
      [winter, summer, "2025-10-19", 23_000],
      [summer, winter, "2026-03-30", 25_000]
    ] as const;
    for (const [on, off, date, km] of seasons) {
      const swapped = await service.switchTires(
        A,
        vehicle,
        switchInput({
          targetTireSetId: on.id,
          fitOntoCarWheels: true,
          date,
          km,
          expectedOpenPeriodId,
          fittingCost: {
            amountCents: 6_000,
            amountPrecision: "exact",
            performer: "Synthetic Tyres"
          }
        })
      );
      if (!swapped.ok) throw new Error(swapped.error);
      expect(swapped.value.closedPeriodId).toBe(expectedOpenPeriodId);
      expect(swapped.value.openedPeriod).toMatchObject({
        tireSetId: on.id,
        wheelSetId: shared.id,
        start: { on: date, km },
        end: null
      });
      expect(swapped.value.expense).toMatchObject({ amountCents: 6_000, tireSetId: on.id });
      expectedOpenPeriodId = swapped.value.openedPeriod.id;
      expect(await wheelsOf(vehicle)).toEqual({
        [on.id]: ["on_car", shared.id],
        [off.id]: ["stored", null]
      });
    }
    const view = await service.view(A, vehicle);
    const distance = (id: string) =>
      view?.tireSets.find(({ set }) => set.id === id)?.breakdown.trackedKm;
    // Summer 10,000–14,000 and 18,000–23,000; winter 14,000–18,000 and 23,000–25,000.
    expect([distance(summer.id), distance(winter.id)]).toEqual([9_000, 6_000]);
    expect(await auditCount(vehicle, "tire_set.wheels_released")).toBe(4);
    const costs = await administrative.pool.query(
      "select 1 from expenses where vehicle_id = $1 and category = 'wheels_tires'",
      [vehicle]
    );
    expect(costs.rowCount).toBe(4);
  });

  it("replays without a second change, and mounts nothing the review didn't say", async () => {
    const { vehicle, shared, summer, winter, openId } = await oneWheelSet("Synthetic One Replay");
    const input = switchInput({
      targetTireSetId: winter.id,
      date: "2025-10-20",
      km: 14_000,
      expectedOpenPeriodId: openId
    });
    // Without the explicit choice, a set without wheels is refused as before.
    expect(await service.switchTires(A, vehicle, input)).toEqual({
      ok: false,
      error: "not_mounted_on_wheels"
    });
    const fit = { ...input, fitOntoCarWheels: true };
    const first = await service.switchTires(A, vehicle, fit);
    const replay = await service.switchTires(A, vehicle, fit);
    if (!first.ok || !replay.ok) throw new Error("The switch and its replay must succeed.");
    expect([first.value.created, replay.value.created]).toEqual([true, false]);
    expect(replay.value.openedPeriod.id).toBe(first.value.openedPeriod.id);
    expect(await wheelsOf(vehicle)).toEqual({
      [winter.id]: ["on_car", shared.id],
      [summer.id]: ["stored", null]
    });
    expect(await auditCount(vehicle, "tire_set.wheels_released")).toBe(1);

    // The other set got wheels of its own since the review: ask again instead of using them.
    const spare = await addWheels(A, vehicle);
    const own = { ...tireSet({ wheelSetId: spare.id }), brand: summer.brand, model: summer.model };
    expect((await service.updateTireSet(A, vehicle, summer.id, own)).ok).toBe(true);
    const back = switchInput({
      targetTireSetId: summer.id,
      date: "2026-04-12",
      km: 18_000,
      expectedOpenPeriodId: first.value.openedPeriod.id
    });
    expect(await service.switchTires(A, vehicle, { ...back, fitOntoCarWheels: true })).toEqual({
      ok: false,
      error: "stale_tire_state"
    });
    // On its own wheels the switch is what it always was: the winter tires keep theirs.
    expect((await service.switchTires(A, vehicle, back)).ok).toBe(true);
    expect(await wheelsOf(vehicle)).toEqual({
      [summer.id]: ["on_car", spare.id],
      [winter.id]: ["stored", shared.id]
    });
  });

  it("lets one of two requests at once win, and one request sent twice counts once", async () => {
    const { vehicle, shared, summer, winter, openId } = await oneWheelSet("Synthetic One Race");
    const third = await addTires(A, vehicle, { type: "all_season" });
    const fit = (targetTireSetId: string) =>
      switchInput({
        targetTireSetId,
        fitOntoCarWheels: true,
        date: "2025-10-20",
        km: 14_000,
        expectedOpenPeriodId: openId
      });
    const results = await Promise.all([
      service.switchTires(A, vehicle, fit(winter.id)),
      service.switchTires(A, vehicle, fit(third.id))
    ]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results.find(({ ok }) => !ok)).toMatchObject({ error: "stale_tire_state" });
    const holders = Object.values(await wheelsOf(vehicle)).filter(([, id]) => id === shared.id);
    expect(holders).toEqual([["on_car", shared.id]]);

    const open = await openPeriodId(A, vehicle);
    const again = { ...fit(summer.id), date: "2026-04-12", km: 18_000, expectedOpenPeriodId: open };
    const twice = await Promise.all([
      service.switchTires(A, vehicle, again),
      service.switchTires(A, vehicle, again)
    ]);
    expect(twice.map((result) => result.ok && result.value.created).sort()).toEqual([false, true]);
    expect(twice.every(({ ok }) => ok)).toBe(true);
    const periods = await administrative.pool.query(
      "select 1 from tire_usage_periods where vehicle_id = $1",
      [vehicle]
    );
    expect(periods.rowCount).toBe(3);
  });

  it("rolls everything back when a later step fails, and keeps the odometer rules", async () => {
    const { vehicle, shared, summer, winter, openId } = await oneWheelSet("Synthetic One Rollback");
    const fit = switchInput({
      targetTireSetId: winter.id,
      fitOntoCarWheels: true,
      date: "2025-10-20",
      km: 14_000,
      expectedOpenPeriodId: openId
    });
    expect(await service.switchTires(A, vehicle, { ...fit, km: 9_000 })).toEqual({
      ok: false,
      error: "km_below_open_start"
    });
    expect(await service.switchTires(A, vehicle, { ...fit, date: "2024-04-09" })).toEqual({
      ok: false,
      error: "date_before_open_start"
    });
    // The repository without the service's checks: the expense is refused by the database.
    await expect(
      tires.switchTires(ownerA, vehicle, {
        ...fit,
        today: "2026-12-31",
        fittingCost: { amountCents: -1, amountPrecision: "exact", performer: null }
      })
    ).rejects.toThrow();
    expect(await openPeriodId(A, vehicle)).toBe(openId);
    expect(await wheelsOf(vehicle)).toEqual({
      [summer.id]: ["on_car", shared.id],
      [winter.id]: ["stored", null]
    });
    expect(await auditCount(vehicle, "tire_set.wheels_released")).toBe(0);
    // A first mount has no wheels on the car to take.
    const empty = await newVehicle(ownerA, "Synthetic One Empty");
    const loose = await addTires(A, empty);
    expect(
      await service.switchTires(
        A,
        empty,
        switchInput({ targetTireSetId: loose.id, fitOntoCarWheels: true })
      )
    ).toEqual({ ok: false, error: "not_mounted_on_wheels" });
    // Another owner finds nothing.
    expect(await service.switchTires(B, vehicle, fit)).toEqual({ ok: false, error: "not_found" });
  });

  it("adds a new set onto the wheels on the car, only when it is mounted now", async () => {
    const { vehicle, shared, summer, winter, openId } = await oneWheelSet("Synthetic One Add");
    const mount = {
      date: "2025-10-20",
      km: 14_000,
      kmPrecision: "exact" as const,
      expectedOpenPeriodId: openId,
      confirmChronology: false
    };
    const onCarWheels = { wheelSetId: shared.id, detachWheelsFromOtherSet: true };
    for (const input of [
      tireSet(onCarWheels),
      tireSet({ ...onCarWheels, detachWheelsFromOtherSet: false, mount })
    ])
      expect(await service.createTireSet(A, vehicle, input)).toMatchObject({
        ok: false,
        error: "wheels_on_car",
        detail: { otherTireSet: { id: summer.id } }
      });
    expect(
      await service.createTireSet(
        A,
        vehicle,
        tireSet({ ...onCarWheels, mount: { ...mount, expectedOpenPeriodId: null } })
      )
    ).toEqual({ ok: false, error: "stale_tire_state" });

    const input = tireSet({ ...onCarWheels, mount });
    const [first, second] = await Promise.all([
      service.createTireSet(A, vehicle, input),
      service.createTireSet(A, vehicle, input)
    ]);
    if (!first.ok || !second.ok) throw new Error("Both requests must answer with the same set.");
    expect([first.value.created, second.value.created].sort()).toEqual([false, true]);
    expect(second.value.record.id).toBe(first.value.record.id);
    expect(first.value.record.wheelSetId).toBe(shared.id);
    expect(first.value.mountedPeriodId).toBe(await openPeriodId(A, vehicle));
    expect(await wheelsOf(vehicle)).toEqual({
      [first.value.record.id]: ["on_car", shared.id],
      [summer.id]: ["stored", null],
      [winter.id]: ["stored", null]
    });
  });
});

describe("expenses linked to tire sets", () => {
  it("accepts only this vehicle's tire set and keeps the previous-owner rules", async () => {
    const set = await addTires(A, vehicleA);
    const otherVehicleSet = await addTires(A, vehicleA2);
    const foreignSet = await addTires(B, vehicleB);
    const expense = (tireSetId: string | null, eventId: string | null = null) => ({
      occurredOn: "2026-05-01",
      occurredOnLatest: null,
      category: "wheels_tires" as const,
      amountCents: 1_000,
      amountPrecision: "exact" as const,
      description: null,
      eventId,
      tireSetId,
      modificationId: null,
      source: "app" as const,
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    expect(await maintenance.createExpense(A, vehicleA, expense(set.id))).toMatchObject({
      ok: true,
      value: { record: { tireSetId: set.id } }
    });
    expect(await maintenance.createExpense(A, vehicleA, expense(otherVehicleSet.id))).toEqual({
      ok: false,
      error: "invalid_tire_set"
    });
    expect(await maintenance.createExpense(A, vehicleA, expense(foreignSet.id))).toEqual({
      ok: false,
      error: "invalid_tire_set"
    });
    // The composite FK refuses a forged row with another vehicle's set for the web role.
    await expect(
      asOwnerRolledBack(
        ownerA,
        "insert into expenses (owner_id, vehicle_id, occurred_on, category, tire_set_id, idempotency_key) values ($1, $2, '2026-05-01', 'wheels_tires', $3, $4)",
        [ownerA, vehicleA, otherVehicleSet.id, randomUUID()]
      )
    ).rejects.toMatchObject({ code: "23503", constraint: "expenses_owner_tire_set_fk" });
    // M5c: previous-owner work still never carries an expense, tire set or not.
    const previous = await maintenance.createEvent(A, vehicleA, {
      ownershipScope: "previous_owner",
      occurredOn: "2025-01-01",
      occurredOnLatest: null,
      odometerKm: null,
      odometerPrecision: null,
      coverage: "none",
      source: "app",
      sourceReference: null,
      performer: null,
      notes: null,
      workItems: [{ description: "Synthetic history", scheduleId: null, performed: true }],
      idempotencyKey: randomUUID(),
      expense: null
    });
    if (!previous.ok) throw new Error("fixture");
    expect(
      await maintenance.createExpense(A, vehicleA, expense(set.id, previous.value.record.id))
    ).toEqual({
      ok: false,
      error: "previous_owner_costs"
    });
  });
});

describe("photos on tire sets", () => {
  it("attaches images to a tire set and deletes the last link only with confirmation", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Photos");
    const set = await addTires(A, vehicle);
    const jpeg = await syntheticJpegWithGps();
    const uploaded = await attachments.upload(A, vehicle, {
      target: { kind: "tire_set", id: set.id },
      originalName: "tires.jpg",
      bytes: jpeg
    });
    expect(uploaded).toMatchObject({
      ok: true,
      value: { kind: "image", links: [{ kind: "tire_set", id: set.id }] }
    });
    if (!uploaded.ok) throw new Error("unreachable");
    const id = uploaded.value.id;
    expect(await service.deleteTireSet(A, vehicle, set.id)).toEqual({
      ok: false,
      error: "tire_set_in_use"
    });
    expect(
      await attachments.unlink(A, vehicle, id, { kind: "tire_set", id: set.id }, false)
    ).toMatchObject({
      ok: false,
      error: "file_deletion_confirmation_required"
    });
    expect(
      await attachments.unlink(A, vehicle, id, { kind: "tire_set", id: set.id }, true)
    ).toMatchObject({
      ok: true,
      value: { fileDeleted: true }
    });
    expect(await service.deleteTireSet(A, vehicle, set.id)).toEqual({ ok: true, value: true });
    // M6 follow-up: tire-set photos are images only; a PDF is refused before storage, and an
    // existing PDF cannot be linked, while PDFs stay allowed on the M5b targets.
    const pdf = syntheticPdf("synthetic tire receipt");
    const photoSet = await addTires(A, vehicle);
    expect(
      await attachments.upload(A, vehicle, {
        target: { kind: "tire_set", id: photoSet.id },
        originalName: "receipt.pdf",
        bytes: pdf
      })
    ).toEqual({ ok: false, error: "image_required" });
    const expense = await maintenance.createExpense(A, vehicle, {
      occurredOn: "2026-05-02",
      occurredOnLatest: null,
      category: "wheels_tires",
      amountCents: 12_000,
      amountPrecision: "exact",
      description: null,
      eventId: null,
      tireSetId: null,
      modificationId: null,
      source: "app",
      sourceReference: null,
      idempotencyKey: randomUUID()
    });
    if (!expense.ok) throw new Error("Expense fixture failed.");
    const onExpense = await attachments.upload(A, vehicle, {
      target: { kind: "expense", id: expense.value.record.id },
      originalName: "receipt.pdf",
      bytes: pdf
    });
    expect(onExpense).toMatchObject({ ok: true, value: { kind: "document" } });
    if (!onExpense.ok) throw new Error("unreachable");
    expect(
      await attachments.link(A, vehicle, onExpense.value.id, { kind: "tire_set", id: photoSet.id })
    ).toEqual({ ok: false, error: "image_required" });
    expect(
      await attachments.unlink(
        A,
        vehicle,
        onExpense.value.id,
        { kind: "expense", id: expense.value.record.id },
        true
      )
    ).toMatchObject({ ok: true });
    // Another owner's tire set is not a target.
    const foreign = await addTires(B, vehicleB);
    expect(
      await attachments.upload(A, vehicle, {
        target: { kind: "tire_set", id: foreign.id },
        originalName: "tires.jpg",
        bytes: jpeg
      })
    ).toMatchObject({ ok: false });
  });
});

describe("tenant isolation", () => {
  it("treats another owner's vehicle, sets, wheels and periods as nonexistent", async () => {
    const ws = await addWheels(A, vehicleA);
    const set = await addTires(A, vehicleA, { wheelSetId: ws.id });
    const mounted = await service.switchTires(
      A,
      vehicleA,
      switchInput({
        targetTireSetId: set.id,
        expectedOpenPeriodId: await openPeriodId(A, vehicleA)
      })
    );
    expect(mounted.ok).toBe(true);
    if (!mounted.ok) throw new Error("unreachable");
    expect(await service.view(B, vehicleA)).toBeNull();
    expect(await service.tireSetChoices(B, vehicleA)).toEqual([]);
    expect(await service.currentSetup(B, vehicleA)).toBeNull();
    expect(await service.createWheelSet(B, vehicleA, wheels())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.createTireSet(B, vehicleA, tireSet())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(
      await service.switchTires(B, vehicleA, switchInput({ targetTireSetId: set.id }))
    ).toEqual({
      ok: false,
      error: "not_found"
    });
    // Through the attacker's own vehicle, the victim's IDs behave like nonexistent ones.
    expect(await service.archiveTireSet(B, vehicleB, set.id)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.deleteWheelSet(B, vehicleB, ws.id)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.deletePeriod(B, vehicleB, mounted.value.openedPeriod.id)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(
      await service.updatePeriod(B, vehicleB, mounted.value.openedPeriod.id, {
        wheelSetId: ws.id,
        start: { on: "2026-01-01", precision: "exact", km: null, kmPrecision: null },
        end: null
      })
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await service.switchTires(B, vehicleB, switchInput({ targetTireSetId: set.id }))
    ).toEqual({ ok: false, error: "not_found" });
    // Repository reads for a forged owner/vehicle pair are empty.
    expect(await tires.listTireSets(ownerB, vehicleA)).toEqual([]);
    expect(await tires.listPeriods(ownerB, vehicleA)).toEqual([]);
    expect(await tires.listWheelSets(ownerB, vehicleA)).toEqual([]);
    expect(await tires.listTireSetExpenses(ownerB, vehicleA)).toEqual([]);
  });

  it("writes audit rows without brand, model or notes", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Audit");
    await addTires(A, vehicle, {
      brand: "SecretBrand",
      model: "SecretModel",
      notes: "Secret note"
    });
    const rows = await administrative.pool.query<{ safe_summary: string }>(
      "select safe_summary from audit_records where vehicle_id = $1",
      [vehicle]
    );
    expect(rows.rowCount).toBeGreaterThan(0);
    for (const row of rows.rows) expect(row.safe_summary).not.toMatch(/Secret/);
  });
});
