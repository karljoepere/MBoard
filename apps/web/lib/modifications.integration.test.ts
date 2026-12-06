import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AttachmentRepository,
  FuelRepository,
  GarageRepository,
  MaintenanceRepository,
  ModificationRepository,
  OdometerRepository,
  TireRepository,
  createDatabase,
  readDatabaseEnvironment,
  users
} from "@mboard/db";
import {
  AttachmentService,
  EMPTY_MODIFICATION_POINT,
  FuelService,
  MaintenanceService,
  ModificationService,
  TireService,
  type ApplicationPrincipal,
  type ExpenseCreateInput,
  type ModificationCreateInput,
  type ModificationFields,
  type VehicleWrite
} from "@mboard/domain";
import { LocalFileStorage } from "@mboard/integrations";
import { syntheticJpegWithGps, syntheticPdf } from "@mboard/integrations/testing";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// All data is synthetic. No owner modification, expense or vehicle is used.

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("Modification integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Modification integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Modification integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Modification integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());
const garage = new GarageRepository(runtime.db);
const odometer = new OdometerRepository(runtime.db);
const maintenanceRepository = new MaintenanceRepository(runtime.db);
const clock = () => new Date("2026-06-15T09:00:00Z");
const service = new ModificationService(garage, new ModificationRepository(runtime.db), clock);
const maintenance = new MaintenanceService(garage, odometer, maintenanceRepository, clock);
const tires = new TireService(
  garage,
  odometer,
  new TireRepository(runtime.db),
  (ownerId, vehicleId) => maintenanceRepository.listEvents(ownerId, vehicleId),
  clock
);
const fuel = new FuelService(garage, new FuelRepository(runtime.db), clock);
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

const vehicleWrite = (model: string, overrides: Partial<VehicleWrite> = {}): VehicleWrite => ({
  registrationNumber: null,
  vin: null,
  model,
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: "gasoline",
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null,
  ...overrides
});

async function newVehicle(
  ownerId: string,
  model: string,
  overrides: Partial<VehicleWrite> = {}
): Promise<string> {
  return (await garage.create(ownerId, vehicleWrite(model, overrides))).id;
}

function fields(overrides: Partial<ModificationFields> = {}): ModificationFields {
  return {
    name: `Synthetic part ${randomUUID().slice(0, 4)}`,
    category: "exhaust",
    brand: "Synthetic Brand",
    partNumber: null,
    url: "https://example.com/parts/1",
    notes: null,
    status: "installed",
    fittedBeforeOwnership: false,
    installed: { on: "2025-07-15", precision: "exact", km: 68_500, kmPrecision: "exact" },
    removed: EMPTY_MODIFICATION_POINT,
    originalPartKept: null,
    customFields: [{ label: "Sound", value: "Synthetic" }],
    ...overrides
  };
}

function createInput(overrides: Partial<ModificationFields> = {}): ModificationCreateInput {
  return { ...fields(overrides), idempotencyKey: randomUUID() };
}

async function addModification(
  owner: ApplicationPrincipal,
  vehicleId: string,
  overrides: Partial<ModificationFields> = {}
) {
  const result = await service.create(owner, vehicleId, createInput(overrides));
  if (!result.ok) throw new Error(`Modification fixture failed: ${result.error}`);
  return result.value.record;
}

function expenseInput(overrides: Partial<ExpenseCreateInput> = {}): ExpenseCreateInput {
  return {
    occurredOn: "2026-05-02",
    occurredOnLatest: null,
    category: "other",
    amountCents: 150_000,
    amountPrecision: "exact",
    description: "Synthetic part purchase",
    eventId: null,
    tireSetId: null,
    modificationId: null,
    source: "app",
    sourceReference: null,
    idempotencyKey: randomUUID(),
    ...overrides
  };
}

async function addExpense(
  owner: ApplicationPrincipal,
  vehicleId: string,
  overrides: Partial<ExpenseCreateInput> = {}
) {
  const result = await maintenance.createExpense(owner, vehicleId, expenseInput(overrides));
  if (!result.ok) throw new Error(`Expense fixture failed: ${result.error}`);
  return result.value.record;
}

/** The expense fields of a record, for PATCH-style updates. */
function expenseFields(record: Awaited<ReturnType<typeof addExpense>>) {
  return {
    occurredOn: record.occurredOn,
    occurredOnLatest: record.occurredOnLatest,
    category: record.category,
    amountCents: record.amountCents,
    amountPrecision: record.amountPrecision,
    description: record.description,
    eventId: record.eventId,
    tireSetId: record.tireSetId,
    modificationId: record.modificationId
  };
}

async function viewOf(owner: ApplicationPrincipal, vehicleId: string, id: string) {
  const view = await service.view(owner, vehicleId);
  const entry = view?.modifications.find((candidate) => candidate.record.id === id);
  if (!entry) throw new Error("Modification not in view.");
  return entry;
}

let vehicleA = "";
let vehicleA2 = "";
let vehicleB = "";

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "mboard-modification-integration-"));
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
      email: `mods-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Modification Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = await newVehicle(ownerA, "Synthetic Mod A", {
    acquiredOn: "2024-07-08",
    acquisitionKm: 60_000
  });
  vehicleA2 = await newVehicle(ownerA, "Synthetic Mod A2");
  vehicleB = await newVehicle(ownerB, "Synthetic Mod B");
});

afterAll(async () => {
  // Remove this suite's attachment rows so whole-table checks in other suites are unaffected.
  await administrative.pool.query(
    "delete from modification_attachments where owner_id = any($1::uuid[])",
    [[ownerA, ownerB]]
  );
  await administrative.pool.query(
    "delete from expense_attachments where owner_id = any($1::uuid[])",
    [[ownerA, ownerB]]
  );
  await administrative.pool.query("delete from attachments where owner_id = any($1::uuid[])", [
    [ownerA, ownerB]
  ]);
  await rm(storageRoot, { recursive: true, force: true });
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("migration 0015 at the database boundary", () => {
  it("creates both tables with forced RLS, web grants and no worker grant", async () => {
    const tables = ["modifications", "modification_attachments"];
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
    expect(byTable("modifications")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    expect(byTable("modification_attachments")).toEqual(["DELETE", "INSERT", "SELECT"]);
    const workerGrants = await administrative.pool.query(
      "select 1 from information_schema.role_table_grants where grantee = 'mboard_test_worker' and table_name = any($1::text[])",
      [tables]
    );
    expect(workerGrants.rowCount).toBe(0);
    for (const name of tables)
      await expect(worker.pool.query(`select 1 from ${name} limit 1`)).rejects.toMatchObject({
        code: "42501"
      });
  });

  it("refuses rows without an owner context and rows forged for another owner", async () => {
    await addModification(A, vehicleA2);
    await expect(runtime.pool.query("select * from modifications")).resolves.toMatchObject({
      rowCount: 0
    });
    const client = await runtime.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerB]);
      await expect(
        client.query(
          "insert into modifications (owner_id, vehicle_id, name, category, idempotency_key) values ($1, $2, 'Forged', 'other', gen_random_uuid())",
          [ownerA, vehicleA]
        )
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  it("enforces the CHECK constraints and composite keys", async () => {
    const modification = await addModification(A, vehicleA2);
    const otherVehicleMod = await addModification(A, vehicleA);
    const set = await tires.createTireSet(A, vehicleA2, {
      brand: "Synthetic",
      model: "Link",
      type: "summer",
      front: { widthMm: 245, aspectRatio: 40, rimDiameterIn: 18, marking: null },
      rear: { widthMm: 245, aspectRatio: 40, rimDiameterIn: 18, marking: null },
      wheelSetId: null,
      distanceBefore: { kind: "new", km: 0 },
      notes: null,
      idempotencyKey: randomUUID(),
      detachWheelsFromOtherSet: false,
      mount: null
    });
    if (!set.ok) throw new Error("Tire set fixture failed.");
    const client = await runtime.pool.connect();
    const attempt = async (statement: string, values: unknown[]) => {
      await client.query("savepoint attempt");
      try {
        await client.query(statement, values);
        return null;
      } catch (error) {
        return (error as { constraint?: string }).constraint ?? (error as { code?: string }).code;
      } finally {
        await client.query("rollback to savepoint attempt");
      }
    };
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerA]);
      const insert = (columns: string, values: string) =>
        `insert into modifications (owner_id, vehicle_id, name, category, idempotency_key${columns}) values ($1, $2, 'Synthetic', 'other', gen_random_uuid()${values})`;
      const base = [ownerA, vehicleA2];
      expect(await attempt(insert("", ""), base)).toBeNull();
      expect(await attempt(insert(", url", ", 'javascript:alert(1)'"), base)).toBe(
        "modifications_url_valid"
      );
      expect(await attempt(insert(", url", ", 'https://example.com'"), base)).toBeNull();
      expect(
        await attempt(
          "insert into modifications (owner_id, vehicle_id, name, category, idempotency_key) values ($1, $2, ' padded ', 'other', gen_random_uuid())",
          base
        )
      ).toBe("modifications_name_valid");
      expect(await attempt(insert(", installed_km", ", -1"), base)).toBe(
        "modifications_installed_km_valid"
      );
      expect(
        await attempt(insert(", removed_on, removed_on_precision", ", '2025-01-01', 'exact'"), base)
      ).toBe("modifications_removed_fields_only_when_removed");
      expect(
        await attempt(
          insert(
            ", status, installed_on, installed_on_precision, removed_on, removed_on_precision",
            ", 'removed', '2025-07-15', 'exact', '2025-07-14', 'exact'"
          ),
          base
        )
      ).toBe("modifications_date_order");
      // Month-aware: removed "Jul 2025" may be after an installation on 15 Jul 2025.
      expect(
        await attempt(
          insert(
            ", status, installed_on, installed_on_precision, removed_on, removed_on_precision",
            ", 'removed', '2025-07-15', 'exact', '2025-07-01', 'month'"
          ),
          base
        )
      ).toBeNull();
      expect(
        await attempt(
          insert(
            ", status, installed_km, installed_km_precision, removed_km, removed_km_precision",
            ", 'removed', 70000, 'exact', 69999, 'exact'"
          ),
          base
        )
      ).toBe("modifications_km_order");
      expect(await attempt(insert(", custom_fields", ", '{}'::jsonb"), base)).toBe(
        "modifications_custom_fields_valid"
      );
      expect(
        await attempt(
          insert(
            ", custom_fields",
            `, '${JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ label: `L${i}`, value: "v" })))}'::jsonb`
          ),
          base
        )
      ).toBe("modifications_custom_fields_valid");
      const expense =
        "insert into expenses (owner_id, vehicle_id, occurred_on, category, tire_set_id, modification_id, idempotency_key) values ($1, $2, '2026-05-01', $3, $4, $5, gen_random_uuid())";
      expect(await attempt(expense, [...base, "other", null, modification.id])).toBeNull();
      expect(
        await attempt(expense, [...base, "wheels_tires", set.value.record.id, modification.id])
      ).toBe("expenses_single_link");
      expect(await attempt(expense, [...base, "fuel", null, modification.id])).toBe(
        "expenses_modification_not_fuel"
      );
      // A modification of another vehicle of the same owner is refused by the composite FK.
      expect(await attempt(expense, [...base, "other", null, otherVehicleMod.id])).toBe(
        "expenses_owner_modification_fk"
      );
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
});

describe("modification records", () => {
  it("creates, replays, edits, marks removed, reinstalls and deletes", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Lifecycle");
    const input = createInput({
      installed: { on: "2025-07-01", precision: "month", km: 68_500, kmPrecision: "approximate" }
    });
    const first = await service.create(A, vehicle, input);
    const replay = await service.create(A, vehicle, input);
    expect(first).toMatchObject({ ok: true, value: { created: true } });
    expect(replay).toMatchObject({ ok: true, value: { created: false } });
    if (!first.ok || !replay.ok) throw new Error("unreachable");
    expect(replay.value.record.id).toBe(first.value.record.id);
    // As in M6, a key replays on its own vehicle and conflicts on another vehicle.
    expect(
      await service.create(A, vehicleA2, { ...createInput(), idempotencyKey: input.idempotencyKey })
    ).toEqual({ ok: false, error: "idempotency_conflict" });
    const id = first.value.record.id;
    expect(first.value.record).toMatchObject({
      installed: { on: "2025-07-01", precision: "month", km: 68_500, kmPrecision: "approximate" },
      customFields: [{ label: "Sound", value: "Synthetic" }]
    });

    const edited = await service.update(A, vehicle, id, {
      ...fields(),
      name: "Synthetic edited exhaust",
      category: "intake_engine",
      originalPartKept: true
    });
    expect(edited).toMatchObject({
      ok: true,
      value: { name: "Synthetic edited exhaust", category: "intake_engine", originalPartKept: true }
    });
    if (!edited.ok) throw new Error("unreachable");

    const removed = await service.update(A, vehicle, id, {
      ...edited.value,
      status: "removed",
      removed: { on: "2026-03-01", precision: "month", km: 75_000, kmPrecision: "exact" }
    });
    expect(removed).toMatchObject({ ok: true, value: { status: "removed" } });
    expect((await service.view(A, vehicle))?.counts).toEqual({
      installed: 0,
      removed: 1,
      all: 1
    });

    // Back to Installed clears the removal fields.
    const reinstalled = await service.update(A, vehicle, id, {
      ...edited.value,
      status: "installed",
      removed: { on: "2026-03-01", precision: "month", km: 75_000, kmPrecision: "exact" }
    });
    expect(reinstalled).toMatchObject({
      ok: true,
      value: { status: "installed", removed: EMPTY_MODIFICATION_POINT }
    });

    expect(await service.delete(A, vehicle, id)).toEqual({ ok: true, value: true });
    expect((await service.view(A, vehicle))?.modifications).toEqual([]);
    expect(await service.delete(A, vehicle, id)).toEqual({ ok: false, error: "not_found" });
  });

  it("validates fields again in the service", async () => {
    expect(await service.create(A, vehicleA2, createInput({ url: "javascript:alert(1)" }))).toEqual(
      { ok: false, error: "invalid_url" }
    );
    expect(
      await service.create(
        A,
        vehicleA2,
        createInput({
          installed: { on: "2026-07-01", precision: "exact", km: null, kmPrecision: null }
        })
      )
    ).toEqual({ ok: false, error: "future_date" });
    expect(
      await service.create(
        A,
        vehicleA2,
        createInput({
          removed: { on: "2026-01-01", precision: "exact", km: null, kmPrecision: null }
        })
      )
    ).toMatchObject({ ok: true, value: { record: { removed: EMPTY_MODIFICATION_POINT } } });
    expect(
      await service.create(
        A,
        vehicleA2,
        createInput({
          customFields: [
            { label: "Rate", value: "1" },
            { label: "RATE", value: "2" }
          ]
        })
      )
    ).toEqual({ ok: false, error: "invalid_custom_fields" });
  });

  it("checks 'fitted before I bought it' against the vehicle's acquisition", async () => {
    expect(await service.create(A, vehicleA, createInput({ fittedBeforeOwnership: true }))).toEqual(
      { ok: false, error: "installed_after_acquisition" }
    );
    const fitted = await addModification(A, vehicleA, {
      fittedBeforeOwnership: true,
      installed: EMPTY_MODIFICATION_POINT
    });
    const view = await viewOf(A, vehicleA, fitted.id);
    expect(view.cost).toEqual({ kind: "came_with_car" });
    expect(view.deletable).toBe(true);
  });

  it("orders the view and lists choices installed first", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Order");
    const fitted = await addModification(A, vehicle, {
      name: "fitted",
      fittedBeforeOwnership: true,
      installed: EMPTY_MODIFICATION_POINT
    });
    const older = await addModification(A, vehicle, {
      name: "older",
      installed: { on: "2024-01-10", precision: "exact", km: null, kmPrecision: null }
    });
    const removed = await addModification(A, vehicle, {
      name: "removed",
      status: "removed",
      removed: { on: "2025-08-01", precision: "exact", km: null, kmPrecision: null }
    });
    const newer = await addModification(A, vehicle, {
      name: "newer",
      installed: { on: "2025-05-01", precision: "month", km: null, kmPrecision: null }
    });
    const view = await service.view(A, vehicle);
    expect(view?.modifications.map((entry) => entry.record.name)).toEqual([
      "newer",
      "older",
      "fitted",
      "removed"
    ]);
    expect(view?.counts).toEqual({ installed: 3, removed: 1, all: 4 });
    expect(await service.choices(A, vehicle)).toEqual([
      { id: newer.id, name: "newer", category: "exhaust", status: "installed" },
      { id: older.id, name: "older", category: "exhaust", status: "installed" },
      { id: fitted.id, name: "fitted", category: "exhaust", status: "installed" },
      { id: removed.id, name: "removed", category: "exhaust", status: "removed" }
    ]);
  });
});

describe("expense links", () => {
  it("links same-vehicle expenses, derives the cost and refuses deletion while linked", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Costs");
    const mod = await addModification(A, vehicle);
    const first = await addExpense(A, vehicle, { modificationId: mod.id, amountCents: 150_000 });
    await addExpense(A, vehicle, {
      modificationId: mod.id,
      amountCents: 155_000,
      category: "repairs",
      occurredOn: "2026-05-10"
    });
    let view = await viewOf(A, vehicle, mod.id);
    expect(view.cost).toEqual({
      kind: "recorded",
      expenseCount: 2,
      summary: { recordedCents: 305_000, knownCount: 2, approximateCount: 0, unknownCount: 0 }
    });
    expect(view.expenses.map((expense) => expense.occurredOn)).toEqual([
      "2026-05-10",
      "2026-05-02"
    ]);
    expect(view.deletable).toBe(false);
    expect(await service.delete(A, vehicle, mod.id)).toEqual({
      ok: false,
      error: "modification_in_use"
    });

    // An unknown amount is counted, never €0.
    await addExpense(A, vehicle, { modificationId: mod.id, amountCents: null });
    view = await viewOf(A, vehicle, mod.id);
    expect(view.cost).toMatchObject({
      expenseCount: 3,
      summary: { recordedCents: 305_000, knownCount: 2, unknownCount: 1 }
    });

    // Unlinking is a normal expense edit.
    const unlinked = await maintenance.updateExpense(A, vehicle, first.id, {
      ...expenseFields(first),
      modificationId: null
    });
    expect(unlinked).toMatchObject({ ok: true, value: { modificationId: null } });
  });

  it("refuses foreign, conflicting and fuel links", async () => {
    const mod = await addModification(A, vehicleA2);
    const otherVehicleMod = await addModification(A, vehicleA);
    const foreignMod = await addModification(B, vehicleB);
    expect(
      await maintenance.createExpense(
        A,
        vehicleA2,
        expenseInput({ modificationId: otherVehicleMod.id })
      )
    ).toEqual({ ok: false, error: "invalid_modification" });
    expect(
      await maintenance.createExpense(A, vehicleA2, expenseInput({ modificationId: foreignMod.id }))
    ).toEqual({ ok: false, error: "invalid_modification" });
    expect(
      await maintenance.createExpense(
        A,
        vehicleA2,
        expenseInput({ modificationId: mod.id, category: "fuel" })
      )
    ).toEqual({ ok: false, error: "invalid_modification" });
    const set = await tires.createTireSet(A, vehicleA2, {
      brand: "Synthetic",
      model: "Conflict",
      type: "winter_friction",
      front: { widthMm: 225, aspectRatio: 45, rimDiameterIn: 17, marking: null },
      rear: { widthMm: 225, aspectRatio: 45, rimDiameterIn: 17, marking: null },
      wheelSetId: null,
      distanceBefore: { kind: "new", km: 0 },
      notes: null,
      idempotencyKey: randomUUID(),
      detachWheelsFromOtherSet: false,
      mount: null
    });
    if (!set.ok) throw new Error("Tire set fixture failed.");
    expect(
      await maintenance.createExpense(
        A,
        vehicleA2,
        expenseInput({ modificationId: mod.id, tireSetId: set.value.record.id })
      )
    ).toEqual({ ok: false, error: "expense_link_conflict" });

    // Changing a linked expense to fuel is refused; changing it to a tire set too.
    const linked = await addExpense(A, vehicleA2, { modificationId: mod.id });
    expect(
      await maintenance.updateExpense(A, vehicleA2, linked.id, {
        ...expenseFields(linked),
        category: "fuel"
      })
    ).toEqual({ ok: false, error: "invalid_modification" });
    expect(
      await maintenance.updateExpense(A, vehicleA2, linked.id, {
        ...expenseFields(linked),
        tireSetId: set.value.record.id
      })
    ).toEqual({ ok: false, error: "expense_link_conflict" });
    expect(
      await maintenance.updateExpense(A, vehicleA2, linked.id, {
        ...expenseFields(linked),
        modificationId: foreignMod.id
      })
    ).toEqual({ ok: false, error: "invalid_modification" });
  });

  it("keeps refuel-owned expenses read-only", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Refuel", { fuelType: "gasoline" });
    const mod = await addModification(A, vehicle);
    const refuel = await fuel.createRefuel(A, vehicle, {
      station: { kind: "new", chain: "circle_k", location: "Synthetic Mods Road" },
      refuelledAt: new Date("2026-06-01T08:00:00Z"),
      grade: "98",
      litres: 40,
      totalCents: 7_000,
      idempotencyKey: randomUUID()
    });
    if (!refuel.ok) throw new Error("Refuel fixture failed.");
    expect(
      await maintenance.updateExpense(A, vehicle, refuel.value.record.expenseId, {
        occurredOn: "2026-06-01",
        occurredOnLatest: null,
        category: "other",
        amountCents: 7_000,
        amountPrecision: "exact",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: mod.id
      })
    ).toEqual({ ok: false, error: "refuel_owned" });
  });
});

describe("attachments on modifications", () => {
  it("accepts photos and PDFs and refuses deletion while files are attached", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Mod Files");
    const mod = await addModification(A, vehicle);
    const jpeg = await syntheticJpegWithGps();
    const photo = await attachments.upload(A, vehicle, {
      target: { kind: "modification", id: mod.id },
      originalName: "exhaust.jpg",
      bytes: jpeg
    });
    expect(photo).toMatchObject({
      ok: true,
      value: { kind: "image", links: [{ kind: "modification", id: mod.id }] }
    });
    const pdf = await attachments.upload(A, vehicle, {
      target: { kind: "modification", id: mod.id },
      originalName: "invoice.pdf",
      bytes: syntheticPdf("synthetic modification invoice")
    });
    expect(pdf).toMatchObject({ ok: true, value: { kind: "document" } });
    if (!photo.ok || !pdf.ok) throw new Error("unreachable");
    expect((await viewOf(A, vehicle, mod.id)).attachmentCount).toBe(2);
    expect(await service.delete(A, vehicle, mod.id)).toEqual({
      ok: false,
      error: "modification_in_use"
    });
    const files = await attachments.vehicleAttachments(A, vehicle);
    expect(
      files?.attachments.filter((file) =>
        file.links.some((link) => link.kind === "modification" && link.id === mod.id)
      )
    ).toHaveLength(2);
    for (const id of [photo.value.id, pdf.value.id])
      expect(
        await attachments.unlink(A, vehicle, id, { kind: "modification", id: mod.id }, true)
      ).toMatchObject({ ok: true });
    expect(await service.delete(A, vehicle, mod.id)).toEqual({ ok: true, value: true });
  });

  it("refuses another owner's modification as a target", async () => {
    const vehicle = await newVehicle(ownerA, "Synthetic Mod Files 2");
    const foreign = await addModification(B, vehicleB);
    expect(
      await attachments.upload(A, vehicle, {
        target: { kind: "modification", id: foreign.id },
        originalName: "x.jpg",
        bytes: await syntheticJpegWithGps()
      })
    ).toMatchObject({ ok: false });
    expect(
      await attachments.upload(B, vehicleA, {
        target: { kind: "modification", id: foreign.id },
        originalName: "x.jpg",
        bytes: await syntheticJpegWithGps()
      })
    ).toMatchObject({ ok: false });
  });
});

describe("tenant isolation", () => {
  it("treats another owner's vehicle and modifications as nonexistent", async () => {
    const mod = await addModification(A, vehicleA2);
    expect(await service.view(B, vehicleA2)).toBeNull();
    expect(await service.choices(B, vehicleA2)).toEqual([]);
    expect(await service.create(B, vehicleA2, createInput())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.update(B, vehicleA2, mod.id, fields())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.delete(B, vehicleA2, mod.id)).toEqual({ ok: false, error: "not_found" });
    // Owner B's own vehicle with owner A's modification ID is not found either.
    expect(await service.update(B, vehicleB, mod.id, fields())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.delete(B, vehicleB, mod.id)).toEqual({ ok: false, error: "not_found" });
    // Owner A's modification on another vehicle of A is not found through vehicleA.
    expect(await service.update(A, vehicleA, mod.id, fields())).toEqual({
      ok: false,
      error: "not_found"
    });
    // The record is unchanged.
    expect((await viewOf(A, vehicleA2, mod.id)).record.name).toBe(mod.name);
  });
});
