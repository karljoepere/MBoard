import { randomUUID } from "node:crypto";

import {
  ExpenseStatisticsRepository,
  FuelRepository,
  GarageRepository,
  MaintenanceRepository,
  OdometerRepository,
  createDatabase,
  readDatabaseEnvironment,
  users
} from "@mboard/db";
import {
  ExpenseStatisticsService,
  FuelService,
  MaintenanceService,
  type ApplicationPrincipal,
  type ExpenseCreateInput,
  type ServiceEventCreateInput,
  type VehicleWrite
} from "@mboard/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Milestone 8 (ADR-020). All data is synthetic; no owner expense, price or date is used.

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Expenses integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Expenses integration requires the guarded mboard_test database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const garage = new GarageRepository(runtime.db);
const odometer = new OdometerRepository(runtime.db);
const maintenanceRepository = new MaintenanceRepository(runtime.db);
const statisticsRepository = new ExpenseStatisticsRepository(runtime.db);
const clock = () => new Date("2026-12-06T10:00:00Z");
const maintenance = new MaintenanceService(garage, odometer, maintenanceRepository, clock);
const fuel = new FuelService(garage, new FuelRepository(runtime.db), clock);
const statistics = new ExpenseStatisticsService(garage, statisticsRepository, odometer, clock);

const ownerA = randomUUID();
const ownerB = randomUUID();
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});
const A = principal(ownerA);
const B = principal(ownerB);

function vehicleWrite(model: string, overrides: Partial<VehicleWrite> = {}): VehicleWrite {
  return {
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
  };
}

function expenseInput(overrides: Partial<ExpenseCreateInput> = {}): ExpenseCreateInput {
  return {
    occurredOn: "2026-03-10",
    occurredOnLatest: null,
    category: "maintenance",
    amountCents: 10_000,
    amountPrecision: "exact",
    description: "Synthetic expense",
    eventId: null,
    tireSetId: null,
    modificationId: null,
    source: "app",
    sourceReference: null,
    idempotencyKey: randomUUID(),
    ...overrides
  };
}

async function addExpense(owner: ApplicationPrincipal, vehicleId: string, overrides = {}) {
  const result = await maintenance.createExpense(owner, vehicleId, expenseInput(overrides));
  if (!result.ok) throw new Error(`Expense fixture failed: ${result.error}`);
  return result.value.record;
}

function eventInput(overrides: Partial<ServiceEventCreateInput> = {}): ServiceEventCreateInput {
  return {
    ownershipScope: "owner",
    occurredOn: "2025-05-20",
    occurredOnLatest: null,
    odometerKm: null,
    odometerPrecision: null,
    coverage: "none",
    source: "app",
    sourceReference: null,
    performer: "Synthetic Garage",
    notes: null,
    workItems: [{ description: "Synthetic service", scheduleId: null, performed: true }],
    idempotencyKey: randomUUID(),
    expense: null,
    ...overrides
  };
}

/** Raw SQL as the web role in the owner's RLS context; the transaction is rolled back. */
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
let otherVehicleA = "";
let vehicleB = "";
let refuelExpenseId = "";
let ownEventId = "";
let previousOwnerEventId = "";

beforeAll(async () => {
  await administrative.db.insert(users).values(
    [ownerA, ownerB].map((id, index) => ({
      id,
      email: `expenses-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Expenses Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = (
    await garage.create(
      ownerA,
      vehicleWrite("Synthetic Expenses A", {
        acquiredOn: "2025-01-01",
        acquisitionPriceEurCents: 2_000_000
      })
    )
  ).id;
  otherVehicleA = (await garage.create(ownerA, vehicleWrite("Synthetic Expenses A2"))).id;
  vehicleB = (await garage.create(ownerB, vehicleWrite("Synthetic Expenses B"))).id;

  const refuel = await fuel.createRefuel(A, vehicleA, {
    station: { kind: "new", chain: "neste", location: "Synthetic Expenses Road" },
    refuelledAt: new Date("2026-02-01T08:00:00Z"),
    grade: "98",
    litres: 40,
    totalCents: 8_000,
    idempotencyKey: randomUUID()
  });
  if (!refuel.ok) throw new Error(`Refuel fixture failed: ${refuel.error}`);
  refuelExpenseId = refuel.value.record.expenseId;

  const event = await maintenance.createEvent(
    A,
    vehicleA,
    eventInput({
      expense: {
        category: "maintenance",
        amountCents: 45_000,
        amountPrecision: "approximate",
        description: "Synthetic service cost"
      }
    } as Partial<ServiceEventCreateInput>)
  );
  if (!event.ok) throw new Error(`Event fixture failed: ${event.error}`);
  ownEventId = event.value.record.id;

  const previous = await maintenance.createEvent(
    A,
    vehicleA,
    eventInput({ ownershipScope: "previous_owner", occurredOn: "2023-04-01" })
  );
  if (!previous.ok) throw new Error(`Previous-owner fixture failed: ${previous.error}`);
  previousOwnerEventId = previous.value.record.id;

  await addExpense(A, vehicleA, {
    occurredOn: "2025-12-01",
    occurredOnLatest: "2026-01-31",
    category: "insurance",
    amountCents: 30_000
  });
  await addExpense(A, vehicleA, { category: "fuel", amountCents: 2_500, occurredOn: "2026-04-01" });
  await addExpense(A, vehicleA, { category: "detailing", amountCents: null });
  // Other records that must never appear in vehicle A's statistics.
  await addExpense(A, otherVehicleA, { amountCents: 777_700 });
  await addExpense(B, vehicleB, { amountCents: 999_900 });
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end()]);
});

describe("the statistics read", () => {
  it("includes refuel-owned expenses that the maintenance listing hides", async () => {
    const rows = await statisticsRepository.listStatisticsExpenses(ownerA, vehicleA);
    expect(rows).toHaveLength(5);
    const refuel = rows.find((row) => row.id === refuelExpenseId);
    expect(refuel).toMatchObject({
      category: "fuel",
      amountCents: 8_000,
      refuelId: expect.any(String)
    });
    const listed = await maintenanceRepository.listExpenses(ownerA, vehicleA);
    expect(listed.map((row) => row.id)).not.toContain(refuelExpenseId);
    expect(rows.filter((row) => row.refuelId === null)).toHaveLength(4);
  });

  it("maps dates, precision, unknown amounts and the linked event's scope", async () => {
    const rows = await statisticsRepository.listStatisticsExpenses(ownerA, vehicleA);
    const linked = rows.find((row) => row.eventId === ownEventId);
    expect(linked).toMatchObject({
      occurredOn: "2025-05-20",
      amountPrecision: "approximate",
      eventOwnershipScope: "owner"
    });
    expect(rows.find((row) => row.category === "insurance")).toMatchObject({
      occurredOn: "2025-12-01",
      occurredOnLatest: "2026-01-31"
    });
    expect(rows.find((row) => row.category === "detailing")?.amountCents).toBeNull();
    expect(
      rows.filter((row) => row.eventId === null).every((row) => row.eventOwnershipScope === null)
    ).toBe(true);
  });

  it("derives the page view: totals with refuels, ≈ flags, categories and cost of ownership", async () => {
    const view = await statistics.view(A, vehicleA, null);
    expect(view?.today).toBe("2026-12-06");
    expect(view?.years).toEqual([2026, 2025]);
    expect(view?.total).toEqual({
      cents: 8_000 + 45_000 + 30_000 + 2_500,
      count: 5,
      knownCount: 4,
      unknownCount: 1,
      approximate: true
    });
    const fuelCategory = view?.categories.find((entry) => entry.category === "fuel");
    expect(fuelCategory).toMatchObject({ cents: 10_500, hasRefuels: true, knownCount: 2 });
    expect(view?.ownership).toMatchObject({ purchaseCents: 2_000_000, totalCents: 2_085_500 });
    expect(view?.yearly?.map((year) => [year.year, year.cents, year.approximate])).toEqual([
      [2025, 75_000, true],
      [2026, 10_500, false]
    ]);

    const year2025 = await statistics.view(A, vehicleA, 2025);
    // The insurance range reaches into 2026, so 2025 is approximate even without the estimate.
    expect(year2025?.categories.find((entry) => entry.category === "insurance")?.approximate).toBe(
      true
    );
    expect(year2025?.ownership).toBeNull();
    const year2026 = await statistics.view(A, vehicleA, 2026);
    expect(year2026?.comparison).toEqual({
      currentCents: 10_500,
      previousCents: 75_000,
      differenceCents: -64_500,
      previousEnd: "2025-12-06",
      approximate: true,
      unknownCount: 1
    });
  });
});

describe("isolation", () => {
  it("never returns another vehicle's or another owner's expenses", async () => {
    const view = await statistics.view(A, vehicleA, null);
    expect(view?.biggest.map((row) => row.amountCents)).not.toContain(777_700);
    expect(view?.biggest.map((row) => row.amountCents)).not.toContain(999_900);
    const other = await statistics.view(A, otherVehicleA, null);
    expect(other?.total).toMatchObject({ cents: 777_700, count: 1 });
  });

  it("returns nothing for a vehicle of another owner", async () => {
    expect(await statistics.view(B, vehicleA, null)).toBeNull();
    expect(await statistics.view(A, vehicleB, null)).toBeNull();
    // Even a direct repository call with a foreign owner reads no rows.
    expect(await statisticsRepository.listStatisticsExpenses(ownerB, vehicleA)).toEqual([]);
  });

  it("RLS hides another owner's expenses from the web role", async () => {
    const result = await asOwnerRolledBack(
      ownerB,
      "select id from expenses where vehicle_id = $1",
      [vehicleA]
    );
    expect(result.rowCount).toBe(0);
  });
});

describe("previous-owner work", () => {
  it("never carries an expense, so it never reaches the statistics", async () => {
    const refused = await maintenance.createExpense(
      A,
      vehicleA,
      expenseInput({ eventId: previousOwnerEventId })
    );
    expect(refused).toEqual({ ok: false, error: "previous_owner_costs" });
    // A forged write through the web role is refused by the database FK as well.
    await expect(
      asOwnerRolledBack(
        ownerA,
        "insert into expenses (owner_id, vehicle_id, event_id, occurred_on, category, amount_cents, idempotency_key) values ($1, $2, $3, '2023-04-01', 'maintenance', 100, $4)",
        [ownerA, vehicleA, previousOwnerEventId, randomUUID()]
      )
    ).rejects.toMatchObject({ code: "23503" });
    const rows = await statisticsRepository.listStatisticsExpenses(ownerA, vehicleA);
    expect(rows.some((row) => row.eventId === previousOwnerEventId)).toBe(false);
    expect(rows.some((row) => row.eventOwnershipScope === "previous_owner")).toBe(false);
    const view = await statistics.view(A, vehicleA, null);
    expect(view?.years).not.toContain(2023);
  });
});
