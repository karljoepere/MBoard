import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AttachmentRepository,
  FuelRepository,
  GarageRepository,
  MaintenanceRepository,
  OdometerRepository,
  createDatabase,
  readDatabaseEnvironment,
  users
} from "@mboard/db";
import {
  AttachmentService,
  DEFAULT_HISTORY_FILTER,
  FuelService,
  MaintenanceService,
  type ApplicationPrincipal,
  type ExpenseCreateInput,
  type RefuelCreateInput,
  type VehicleWrite
} from "@mboard/domain";
import { LocalFileStorage } from "@mboard/integrations";
import { syntheticPdf } from "@mboard/integrations/testing";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// All data is synthetic. No owner refuel, station or price is used.

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Fuel integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Fuel integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Fuel integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Fuel integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());
const garage = new GarageRepository(runtime.db);
const odometer = new OdometerRepository(runtime.db);
const fuelRepository = new FuelRepository(runtime.db);
const maintenanceRepository = new MaintenanceRepository(runtime.db);
const clock = () => new Date("2026-06-15T09:00:00Z");
const fuel = new FuelService(garage, fuelRepository, clock);
const maintenance = new MaintenanceService(garage, odometer, maintenanceRepository, clock);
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

const vehicleWrite = (
  model: string,
  fuelType: VehicleWrite["fuelType"] = "gasoline"
): VehicleWrite => ({
  registrationNumber: null,
  vin: null,
  model,
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
});

async function newVehicle(
  ownerId: string,
  model: string,
  fuelType: VehicleWrite["fuelType"] = "gasoline"
): Promise<string> {
  return (await garage.create(ownerId, vehicleWrite(model, fuelType))).id;
}

function refuelInput(overrides: Partial<RefuelCreateInput> = {}): RefuelCreateInput {
  return {
    station: { kind: "new", chain: "circle_k", location: "Synthetic Road" },
    refuelledAt: new Date("2026-06-01T08:00:00Z"),
    grade: "98",
    litres: 45.32,
    totalCents: 8108,
    idempotencyKey: randomUUID(),
    ...overrides
  };
}

async function addRefuel(
  owner: ApplicationPrincipal,
  vehicleId: string,
  overrides: Partial<RefuelCreateInput> = {}
) {
  const result = await fuel.createRefuel(owner, vehicleId, refuelInput(overrides));
  if (!result.ok) throw new Error(`Refuel fixture failed: ${result.error}`);
  return result.value.record;
}

function standaloneFuelExpense(overrides: Partial<ExpenseCreateInput> = {}): ExpenseCreateInput {
  return {
    occurredOn: "2026-05-20",
    occurredOnLatest: null,
    category: "fuel",
    amountCents: 3000,
    amountPrecision: "exact",
    description: "Synthetic canister",
    eventId: null,
    tireSetId: null,
    modificationId: null,
    source: "app",
    sourceReference: null,
    idempotencyKey: randomUUID(),
    ...overrides
  };
}

type ExpenseRow = {
  id: string;
  category: string;
  amount_cents: number;
  occurred_on: string;
  description: string;
};

async function expenseRow(expenseId: string): Promise<ExpenseRow | undefined> {
  const result = await administrative.pool.query<ExpenseRow>(
    "select id, category, amount_cents, to_char(occurred_on, 'YYYY-MM-DD') as occurred_on, description from expenses where id = $1",
    [expenseId]
  );
  return result.rows[0];
}

async function countRows(table: string, vehicleId: string): Promise<number> {
  const result = await administrative.pool.query<{ count: string }>(
    `select count(*) as count from ${table} where vehicle_id = $1`,
    [vehicleId]
  );
  return Number(result.rows[0]?.count);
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
let vehicleB = "";

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "mboard-fuel-integration-"));
  attachments = new AttachmentService(
    garage,
    new AttachmentRepository(runtime.db),
    new LocalFileStorage(storageRoot),
    new SharpUploadProcessor(),
    { quotaBytes: 250 * 1024 * 1024, log: vi.fn() }
  );
  await administrative.db.insert(users).values(
    [ownerA, ownerB].map((id, index) => ({
      id,
      email: `fuel-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Fuel Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = await newVehicle(ownerA, "Synthetic Fuel A");
  vehicleB = await newVehicle(ownerB, "Synthetic Fuel B");
});

afterAll(async () => {
  await rm(storageRoot, { recursive: true, force: true });
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("migration 0014 at the database boundary", () => {
  it("creates both tables with forced RLS, web grants and no worker grant", async () => {
    const tables = ["fuel_stations", "refuels"];
    const forced = await administrative.pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    expect(forced.rowCount).toBe(2);
    const grants = await administrative.pool.query<{ table_name: string; privilege_type: string }>(
      "select table_name, privilege_type from information_schema.role_table_grants where grantee = 'mboard_test_app' and table_name = any($1::text[]) order by table_name, privilege_type",
      [tables]
    );
    const byTable = (name: string) =>
      grants.rows.filter((row) => row.table_name === name).map((row) => row.privilege_type);
    expect(byTable("fuel_stations")).toEqual(["INSERT", "SELECT", "UPDATE"]);
    expect(byTable("refuels")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    for (const name of tables)
      await expect(worker.pool.query(`select 1 from ${name} limit 1`)).rejects.toMatchObject({
        code: "42501"
      });
  });

  it("hides rows without an owner context and refuses rows forged for another owner", async () => {
    await addRefuel(A, vehicleA);
    await expect(runtime.pool.query("select * from refuels")).resolves.toMatchObject({
      rowCount: 0
    });
    await expect(runtime.pool.query("select * from fuel_stations")).resolves.toMatchObject({
      rowCount: 0
    });
    const own = await asOwnerRolledBack(ownerB, "select * from refuels", []);
    expect(own.rowCount).toBe(0);
    await expect(
      asOwnerRolledBack(
        ownerB,
        "insert into fuel_stations (owner_id, chain, location) values ($1, 'neste', 'Forged')",
        [ownerA]
      )
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("enforces the CHECK constraints, the expense category and the composite keys", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Constraints");
    const refuel = await addRefuel(A, vehicle);
    const update = (assignment: string) =>
      asOwnerRolledBack(ownerA, `update refuels set ${assignment} where id = $1`, [refuel.id]);
    await expect(update("litres = 0")).rejects.toMatchObject({ code: "23514" });
    await expect(update("litres = 200.01")).rejects.toMatchObject({ code: "23514" });
    await expect(update("total_cents = 0")).rejects.toMatchObject({ code: "23514" });
    await expect(update("total_cents = 100001")).rejects.toMatchObject({ code: "23514" });
    await expect(update("expense_category = 'maintenance'")).rejects.toMatchObject({
      code: "23514"
    });
    await expect(update("refuelled_at = '1899-12-31T00:00:00Z'")).rejects.toMatchObject({
      code: "23514"
    });
    // A refuel cannot move to another owner's vehicle or station.
    await expect(update("vehicle_id = gen_random_uuid()")).rejects.toMatchObject({
      code: "23503"
    });
    for (const location of [" Padded", "Two  spaces", "", "Tab\there"])
      await expect(
        asOwnerRolledBack(
          ownerA,
          "insert into fuel_stations (owner_id, chain, location) values ($1, 'neste', $2)",
          [ownerA, location]
        )
      ).rejects.toMatchObject({ code: "23514" });
    // The expense cannot be re-categorized or deleted while its refuel exists.
    await expect(
      asOwnerRolledBack(ownerA, "update expenses set category = 'other' where id = $1", [
        refuel.expenseId
      ])
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      asOwnerRolledBack(ownerA, "delete from expenses where id = $1", [refuel.expenseId])
    ).rejects.toMatchObject({ code: "23001", constraint: "refuels_owner_expense_fk" });
  });
});

describe("refuels and their expenses", () => {
  it("creates, edits and deletes the refuel and its expense together", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Sync");
    // 31 May 22:30 UTC is 1 Jun 01:30 in Tallinn: the expense date is the local date.
    const created = await addRefuel(A, vehicle, {
      refuelledAt: new Date("2026-05-31T22:30:00Z")
    });
    expect(created.priceMilli).toBe(1789);
    expect(await expenseRow(created.expenseId)).toEqual({
      id: created.expenseId,
      category: "fuel",
      amount_cents: 8108,
      occurred_on: "2026-06-01",
      description: "Circle K Synthetic Road, 98, 45.32 L"
    });

    const edited = await fuel.updateRefuel(A, vehicle, created.id, {
      station: { kind: "new", chain: "neste", location: "Other Synthetic" },
      refuelledAt: new Date("2026-05-31T20:00:00Z"),
      grade: "95",
      litres: 30,
      totalCents: 5100
    });
    expect(edited.ok && edited.value.priceMilli).toBe(1700);
    expect(await expenseRow(created.expenseId)).toEqual({
      id: created.expenseId,
      category: "fuel",
      amount_cents: 5100,
      occurred_on: "2026-05-31",
      description: "Neste Other Synthetic, 95, 30.00 L"
    });
    expect(await countRows("expenses", vehicle)).toBe(1);

    expect(await fuel.deleteRefuel(A, vehicle, created.id)).toEqual({ ok: true, value: true });
    expect(await countRows("refuels", vehicle)).toBe(0);
    expect(await expenseRow(created.expenseId)).toBeUndefined();
    expect(await fuel.deleteRefuel(A, vehicle, created.id)).toEqual({
      ok: false,
      error: "not_found"
    });
  });

  it("rolls back the expense and a new station when the refuel insert fails", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Rollback");
    const stationsBefore = (await fuel.stations(A)).length;
    // The repository is called directly with litres the refuels CHECK refuses (> 200).
    await expect(
      fuelRepository.createRefuel(
        ownerA,
        vehicle,
        refuelInput({
          station: { kind: "new", chain: "terminal", location: "Rollback Synthetic" },
          litres: 250
        })
      )
    ).rejects.toThrow();
    expect(await countRows("expenses", vehicle)).toBe(0);
    expect(await countRows("refuels", vehicle)).toBe(0);
    expect((await fuel.stations(A)).length).toBe(stationsBefore);

    const kept = await addRefuel(A, vehicle);
    await expect(
      fuelRepository.updateRefuel(ownerA, vehicle, kept.id, {
        station: { kind: "existing", stationId: kept.stationId },
        refuelledAt: kept.refuelledAt,
        grade: "98",
        litres: 250,
        totalCents: 1
      })
    ).rejects.toThrow();
    expect(await expenseRow(kept.expenseId)).toMatchObject({ amount_cents: 8108 });
    const [stored] = await fuelRepository.listRefuels(ownerA, vehicle);
    expect(stored).toMatchObject({ litres: 45.32, totalCents: 8108 });
  });

  it("replays a create idempotently and refuses the key on another vehicle", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Replay");
    const other = await newVehicle(ownerA, "Synthetic Replay Other");
    const input = refuelInput();
    const first = await fuel.createRefuel(A, vehicle, input);
    const second = await fuel.createRefuel(A, vehicle, input);
    expect(first.ok && first.value.created).toBe(true);
    expect(second.ok && second.value.created).toBe(false);
    expect(second.ok && first.ok && second.value.record.id).toBe(first.ok && first.value.record.id);
    expect(await countRows("expenses", vehicle)).toBe(1);
    expect(await fuel.createRefuel(A, other, input)).toEqual({
      ok: false,
      error: "idempotency_conflict"
    });
    const concurrent = refuelInput();
    const results = await Promise.all([
      fuel.createRefuel(A, other, concurrent),
      fuel.createRefuel(A, other, concurrent)
    ]);
    expect(results.filter((result) => result.ok && result.value.created)).toHaveLength(1);
    expect(await countRows("refuels", other)).toBe(1);
    expect(await countRows("expenses", other)).toBe(1);
  });

  it("enforces the grade against the locked vehicle in the repository", async () => {
    const diesel = await newVehicle(ownerA, "Synthetic Diesel", "diesel");
    const electric = await newVehicle(ownerA, "Synthetic Electric", "electric");
    expect(await fuelRepository.createRefuel(ownerA, diesel, refuelInput())).toEqual({
      ok: false,
      error: "invalid_grade"
    });
    expect(await fuelRepository.createRefuel(ownerA, electric, refuelInput())).toEqual({
      ok: false,
      error: "refuels_unsupported"
    });
    expect(
      (await fuelRepository.createRefuel(ownerA, diesel, refuelInput({ grade: "diesel" }))).ok
    ).toBe(true);
    expect(await countRows("expenses", electric)).toBe(0);
  });
});

describe("the generic expense API and other pages", () => {
  it("refuses editing or deleting a refuel's expense but keeps standalone fuel expenses", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Refusal");
    const refuel = await addRefuel(A, vehicle);
    expect(
      await maintenance.updateExpense(A, vehicle, refuel.expenseId, {
        ...standaloneFuelExpense(),
        amountCents: 1
      })
    ).toEqual({ ok: false, error: "refuel_owned" });
    expect(await maintenance.deleteExpense(A, vehicle, refuel.expenseId)).toEqual({
      ok: false,
      error: "refuel_owned"
    });
    expect(await expenseRow(refuel.expenseId)).toMatchObject({ amount_cents: 8108 });

    const standalone = await maintenance.createExpense(A, vehicle, standaloneFuelExpense());
    if (!standalone.ok) throw new Error("fixture");
    const id = standalone.value.record.id;
    expect(
      (
        await maintenance.updateExpense(A, vehicle, id, {
          ...standaloneFuelExpense(),
          amountCents: 3100
        })
      ).ok
    ).toBe(true);
    expect((await maintenance.deleteExpense(A, vehicle, id)).ok).toBe(true);
  });

  it("refuses attachments on a refuel's expense", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic No Receipt");
    const refuel = await addRefuel(A, vehicle);
    const upload = await attachments.upload(A, vehicle, {
      target: { kind: "expense", id: refuel.expenseId },
      originalName: "receipt.pdf",
      bytes: syntheticPdf()
    });
    expect(upload).toEqual({ ok: false, error: "target_not_found" });
  });

  it("keeps refuels out of History, Overview and Maintenance but keeps standalone fuel expenses", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Exclusion");
    await addRefuel(A, vehicle, { refuelledAt: new Date("2026-06-10T08:00:00Z") });
    await addRefuel(A, vehicle, { refuelledAt: new Date("2026-06-11T08:00:00Z") });
    const standalone = await maintenance.createExpense(A, vehicle, standaloneFuelExpense());
    if (!standalone.ok) throw new Error("fixture");

    const expenseIds = (await maintenance.expenses(A, vehicle)).map((expense) => expense.id);
    expect(expenseIds).toEqual([standalone.value.record.id]);
    const history = await maintenance.history(A, vehicle);
    expect(history?.entries.map((entry) => entry.key)).toEqual([
      `expense:${standalone.value.record.id}`
    ]);
    expect(history?.costs).toMatchObject({ recordedCents: 3000, knownCount: 1 });
    const fuelOnly = await maintenance.history(A, vehicle, {
      ...DEFAULT_HISTORY_FILTER,
      category: "fuel"
    });
    expect(fuelOnly?.entries).toHaveLength(1);
    const page = await maintenance.historyPage(A, vehicle, DEFAULT_HISTORY_FILTER, {
      after: null,
      limit: 20
    });
    expect(page?.totalCount).toBe(1);
    const overview = await maintenance.overview(A, vehicle);
    expect(overview?.recentHistory.map((entry) => entry.key)).toEqual([
      `expense:${standalone.value.record.id}`
    ]);
    // The canonical rows remain expenses for M8: three fuel expense rows exist.
    const rows = await administrative.pool.query<{ count: string }>(
      "select count(*) as count from expenses where vehicle_id = $1 and category = 'fuel'",
      [vehicle]
    );
    expect(rows.rows[0]?.count).toBe("3");
  });
});

describe("stations", () => {
  it("reuses a station regardless of case and whitespace, and orders the chips", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Stations");
    const owner = await administrative.pool.query<{ id: string }>(
      "insert into users (id, name, email, email_verified, application_access_enabled) values (gen_random_uuid(), 'Synthetic Station Owner', $1, true, true) returning id",
      [`fuel-stations-${randomUUID().slice(0, 8)}@example.invalid`]
    );
    const C = principal(owner.rows[0]?.id as string);
    const car = (await garage.create(C.userId, vehicleWrite("Synthetic Chip Car"))).id;
    const one = await addRefuel(C, car, {
      station: { kind: "new", chain: "olerex", location: "Chip  Town" },
      refuelledAt: new Date("2026-03-01T10:00:00Z")
    });
    const two = await addRefuel(C, car, {
      station: { kind: "new", chain: "olerex", location: "  chip town " },
      refuelledAt: new Date("2026-03-02T10:00:00Z")
    });
    expect(two.stationId).toBe(one.stationId);
    expect(two.station.location).toBe("Chip Town");
    const other = await addRefuel(C, car, {
      station: { kind: "new", chain: "neste", location: "Chip Town" },
      refuelledAt: new Date("2026-04-01T10:00:00Z")
    });
    expect(other.stationId).not.toBe(one.stationId);
    const form = await fuel.formContext(C, car);
    expect(form?.chips.map((station) => station.id)).toEqual([one.stationId, other.stationId]);
    expect(form?.stations).toHaveLength(2);
    // Owner A's station list does not include C's stations.
    const listA = await fuel.stations(A);
    expect(listA.some((usage) => usage.station.id === one.stationId)).toBe(false);
    expect(await fuel.formContext(A, car)).toBeNull();
    void vehicle;
  });

  it("renames a station everywhere and refuses a name another station has", async () => {
    const first = await newVehicle(ownerA, "Synthetic Rename 1");
    const second = await newVehicle(ownerA, "Synthetic Rename 2");
    const location = `Rename ${randomUUID().slice(0, 6)}`;
    const a = await addRefuel(A, first, { station: { kind: "new", chain: "alexela", location } });
    const b = await addRefuel(A, second, {
      station: { kind: "existing", stationId: a.stationId },
      grade: "95",
      litres: 20
    });
    const taken = await addRefuel(A, first, {
      station: { kind: "new", chain: "alexela", location: `${location} Taken` }
    });
    expect(
      await fuel.renameStation(A, a.stationId, {
        chain: "alexela",
        location: `${location.toUpperCase()}  TAKEN`
      })
    ).toEqual({ ok: false, error: "station_exists" });
    const renamed = await fuel.renameStation(A, a.stationId, {
      chain: "neste",
      location: `${location} Renamed`
    });
    expect(renamed.ok && renamed.value.location).toBe(`${location} Renamed`);
    expect((await expenseRow(a.expenseId))?.description).toBe(
      `Neste ${location} Renamed, 98, 45.32 L`
    );
    expect((await expenseRow(b.expenseId))?.description).toBe(
      `Neste ${location} Renamed, 95, 20.00 L`
    );
    expect((await expenseRow(taken.expenseId))?.description).toBe(
      `Alexela ${location} Taken, 98, 45.32 L`
    );
    // Renaming to the station's own name in another case is allowed.
    expect(
      (
        await fuel.renameStation(A, a.stationId, {
          chain: "neste",
          location: `${location} renamed`
        })
      ).ok
    ).toBe(true);
  });
});

describe("tenant isolation", () => {
  it("treats another owner's vehicle, refuels and stations as nonexistent", async () => {
    const refuel = await addRefuel(A, vehicleA, {
      station: { kind: "new", chain: "terminal", location: "Isolation Synthetic" }
    });
    expect(await fuel.view(B, vehicleA, null, 20)).toBeNull();
    expect(await fuel.refuelPage(B, vehicleA, null, { after: null, limit: 20 })).toBeNull();
    expect(await fuel.formContext(B, vehicleA)).toBeNull();
    expect(await fuel.createRefuel(B, vehicleA, refuelInput())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(
      await fuel.updateRefuel(B, vehicleB, refuel.id, {
        station: { kind: "existing", stationId: refuel.stationId },
        refuelledAt: refuel.refuelledAt,
        grade: "98",
        litres: 10,
        totalCents: 100
      })
    ).toEqual({ ok: false, error: "not_found" });
    expect(await fuel.deleteRefuel(B, vehicleB, refuel.id)).toEqual({
      ok: false,
      error: "not_found"
    });
    // B cannot use A's station, rename it, or see it.
    expect(
      await fuel.createRefuel(
        B,
        vehicleB,
        refuelInput({ station: { kind: "existing", stationId: refuel.stationId } })
      )
    ).toEqual({ ok: false, error: "invalid_station" });
    expect(
      await fuel.renameStation(B, refuel.stationId, { chain: "neste", location: "Stolen" })
    ).toEqual({ ok: false, error: "not_found" });
    expect((await fuel.stations(B)).some((usage) => usage.station.id === refuel.stationId)).toBe(
      false
    );
    // The repository itself refuses a foreign vehicle and refuel for B.
    expect(await fuelRepository.listRefuels(ownerB, vehicleA)).toEqual([]);
    expect(await fuelRepository.deleteRefuel(ownerB, vehicleA, refuel.id)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await countRows("refuels", vehicleB)).toBe(0);
    expect(await expenseRow(refuel.expenseId)).toBeDefined();
    // B's own refuel at a station with the same name gets B's own station.
    const own = await addRefuel(B, vehicleB, {
      station: { kind: "new", chain: "terminal", location: "Isolation Synthetic" }
    });
    expect(own.stationId).not.toBe(refuel.stationId);
  });

  it("writes audit rows without station locations or amounts", async () => {
    const audit = await administrative.pool.query<{ action: string; safe_summary: string }>(
      "select action, safe_summary from audit_records where owner_id = $1 and (entity_type = 'refuel' or entity_type = 'fuel_station')",
      [ownerA]
    );
    expect(audit.rows.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        "refuel.created",
        "refuel.updated",
        "refuel.deleted",
        "fuel_station.created",
        "fuel_station.renamed"
      ])
    );
    for (const row of audit.rows) {
      expect(row.safe_summary).not.toMatch(/Synthetic|Rename|Isolation|81\.08|8108/);
    }
  });
});
