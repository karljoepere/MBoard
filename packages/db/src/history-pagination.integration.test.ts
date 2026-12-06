import { randomUUID } from "node:crypto";

import {
  HISTORY_PAGE_SIZE,
  MaintenanceService,
  decodeHistoryCursor,
  type ApplicationPrincipal,
  type ExpenseCategory,
  type HistoryFilter,
  type HistoryPageView,
  type RecordPrecision,
  type VehicleWrite
} from "@mboard/domain";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { MaintenanceRepository } from "./maintenance-repository";
import { GarageRepository, OdometerRepository } from "./repositories";
import { expenses, serviceEvents, users } from "./schema";

// Milestone 5d: History pagination against real PostgreSQL. Every record is synthetic.

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("History pagination integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("History pagination integration requires the guarded mboard_test database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const garage = new GarageRepository(runtime.db);
const repository = new MaintenanceRepository(runtime.db);
const service = new MaintenanceService(
  garage,
  new OdometerRepository(runtime.db),
  repository,
  () => new Date("2026-06-15T09:00:00Z")
);

const ownerA = randomUUID();
const ownerB = randomUUID();
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});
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

const ALL: HistoryFilter = { type: "all", category: null, from: null, to: null };

let vehicleA = "";
let vehicleB = "";
const previousOwnerKeys: string[] = [];
const tieKeys: string[] = [];

type Payment = {
  category: ExpenseCategory;
  amountCents: number | null;
  amountPrecision: RecordPrecision;
};

async function createEvent(
  ownerId: string,
  vehicleId: string,
  occurredOn: string,
  payment: Payment | null,
  ownershipScope: "owner" | "previous_owner" = "owner"
): Promise<string> {
  const created = await repository.createEvent(ownerId, vehicleId, {
    ownershipScope,
    occurredOn,
    occurredOnLatest: null,
    odometerKm: null,
    odometerPrecision: null,
    performer: "Synthetic Workshop",
    notes: null,
    coverage: "none",
    source: "app",
    sourceReference: null,
    workItems: [{ description: `Synthetic job ${occurredOn}`, scheduleId: null, performed: true }],
    idempotencyKey: randomUUID(),
    expense: payment ? { ...payment, description: null } : null
  });
  if (!created.ok) throw new Error(`Event fixture failed: ${created.error}`);
  return created.value.record.id;
}

async function createExpense(
  ownerId: string,
  vehicleId: string,
  occurredOn: string,
  payment: Payment
): Promise<string> {
  const created = await repository.createExpense(ownerId, vehicleId, {
    occurredOn,
    occurredOnLatest: null,
    ...payment,
    description: null,
    eventId: null,
    tireSetId: null,
    modificationId: null,
    source: "app",
    sourceReference: null,
    idempotencyKey: randomUUID()
  });
  if (!created.ok) throw new Error(`Expense fixture failed: ${created.error}`);
  return created.value.record.id;
}

const categories: ExpenseCategory[] = ["maintenance", "repairs", "insurance", "detailing"];

beforeAll(async () => {
  await administrative.db.insert(users).values(
    [ownerA, ownerB].map((id, index) => ({
      id,
      email: `history-pages-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic History Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = (await garage.create(ownerA, vehicleWrite("Synthetic paging car"))).id;
  vehicleB = (await garage.create(ownerB, vehicleWrite("Synthetic other owner"))).id;

  // 27 owner events and 16 standalone expenses over 2023–2025 with mixed categories, unknown and
  // approximate amounts; every fourth event has no payment.
  for (let n = 0; n < 27; n += 1) {
    const occurredOn = `${2023 + (n % 3)}-0${(n % 6) + 1}-${String((n % 27) + 1).padStart(2, "0")}`;
    await createEvent(
      ownerA,
      vehicleA,
      occurredOn,
      n % 4 === 3
        ? null
        : {
            category: categories[n % 2] ?? "maintenance",
            amountCents: n % 5 === 0 ? null : 10_000 + n * 100,
            amountPrecision: n % 7 === 0 && n % 5 !== 0 ? "approximate" : "exact"
          }
    );
  }
  for (let n = 0; n < 16; n += 1)
    await createExpense(ownerA, vehicleA, `${2023 + (n % 3)}-0${(n % 5) + 2}-15`, {
      category: categories[2 + (n % 2)] ?? "insurance",
      amountCents: n % 6 === 0 ? null : 2_000 + n * 10,
      amountPrecision: "exact"
    });
  // Four records on one day forced to the same created_at instant: only the key breaks the tie.
  const tieDay = "2025-06-30";
  const tied = [
    `event:${await createEvent(ownerA, vehicleA, tieDay, { category: "repairs", amountCents: 500, amountPrecision: "exact" })}`,
    `event:${await createEvent(ownerA, vehicleA, tieDay, null)}`,
    `expense:${await createExpense(ownerA, vehicleA, tieDay, { category: "insurance", amountCents: 700, amountPrecision: "exact" })}`,
    `expense:${await createExpense(ownerA, vehicleA, tieDay, { category: "detailing", amountCents: null, amountPrecision: "exact" })}`
  ];
  const instant = new Date("2026-06-01T12:00:00.000Z");
  const ids = (kind: string) =>
    tied.filter((key) => key.startsWith(`${kind}:`)).map((key) => key.split(":")[1] ?? "");
  await administrative.db
    .update(serviceEvents)
    .set({ createdAt: instant })
    .where(inArray(serviceEvents.id, ids("event")));
  await administrative.db
    .update(expenses)
    .set({ createdAt: instant })
    .where(inArray(expenses.id, ids("expense")));
  tieKeys.push(...[...tied].sort().reverse());
  // Previous owners' jobs never enter the owner timeline.
  for (const date of ["2019-05-14", "2020-06-01"])
    previousOwnerKeys.push(
      `event:${await createEvent(ownerA, vehicleA, date, null, "previous_owner")}`
    );
  // Another owner's records on the same days must never appear in owner A's pages.
  await createEvent(ownerB, vehicleB, tieDay, {
    category: "repairs",
    amountCents: 99_900,
    amountPrecision: "exact"
  });
  await createExpense(ownerB, vehicleB, tieDay, {
    category: "insurance",
    amountCents: 88_800,
    amountPrecision: "exact"
  });
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end()]);
});

/** Follows the cursors from the first page to the end, as the History list does. */
async function walk(
  ownerId: string,
  vehicleId: string,
  filter: HistoryFilter,
  limit = HISTORY_PAGE_SIZE
): Promise<{ pages: HistoryPageView[]; keys: string[] }> {
  const pages: HistoryPageView[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 50; guard += 1) {
    const page: HistoryPageView | null = await service.historyPage(
      principal(ownerId),
      vehicleId,
      filter,
      { after: cursor === null ? null : decodeHistoryCursor(cursor), limit }
    );
    if (!page) throw new Error("Page not found.");
    pages.push(page);
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  return { pages, keys: pages.flatMap((page) => page.entries.map((entry) => entry.key)) };
}

describe("History pagination (M5d)", () => {
  it("pages the whole owner timeline in a stable order without duplicates or gaps", async () => {
    const full = await service.history(principal(ownerA), vehicleA, ALL);
    if (!full) throw new Error("History missing.");
    expect(full.entries).toHaveLength(27 + 16 + 4);
    for (const limit of [HISTORY_PAGE_SIZE, 7, 1]) {
      const { pages, keys } = await walk(ownerA, vehicleA, ALL, limit);
      expect(keys).toEqual(full.entries.map((entry) => entry.key));
      expect(new Set(keys).size).toBe(keys.length);
      expect(pages.every((page) => page.entries.length <= limit)).toBe(true);
      expect(pages.at(-1)?.nextCursor).toBeNull();
    }
    // Same-date ties across events and expenses created at the same instant: key descending.
    const { keys } = await walk(ownerA, vehicleA, ALL);
    const tieStart = keys.indexOf(tieKeys[0] ?? "");
    expect(keys.slice(tieStart, tieStart + 4)).toEqual(tieKeys);
    // Re-reading gives exactly the same pages.
    expect((await walk(ownerA, vehicleA, ALL)).keys).toEqual(keys);
  });

  it("keeps previous owners' jobs out of every page and returns them separately", async () => {
    const { pages, keys } = await walk(ownerA, vehicleA, ALL);
    for (const key of previousOwnerKeys) expect(keys).not.toContain(key);
    expect(pages[0]?.previousOwnerEvents.map((event) => `event:${event.id}`).sort()).toEqual(
      [...previousOwnerKeys].sort()
    );
    expect(pages[0]?.totalCount).toBe(47);
  });

  it("summarises the costs of the full filtered set on every page", async () => {
    const rows = await administrative.db
      .select({ amountCents: expenses.amountCents, amountPrecision: expenses.amountPrecision })
      .from(expenses)
      .where(eq(expenses.vehicleId, vehicleA));
    const known = rows.filter((row) => row.amountCents !== null);
    const expected = {
      recordedCents: known.reduce((sum, row) => sum + (row.amountCents ?? 0), 0),
      knownCount: known.length,
      approximateCount: known.filter((row) => row.amountPrecision === "approximate").length,
      unknownCount: rows.length - known.length
    };
    expect(expected.approximateCount).toBeGreaterThan(0);
    expect(expected.unknownCount).toBeGreaterThan(0);
    const { pages } = await walk(ownerA, vehicleA, ALL);
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages) expect(page.costs).toEqual(expected);
  });

  it("respects every filter combination across pages", async () => {
    const ranges: Array<Pick<HistoryFilter, "from" | "to">> = [
      { from: null, to: null },
      { from: "2025-01-01", to: null },
      { from: null, to: "2025-06-30" },
      { from: "2023-03-01", to: "2024-06-30" },
      { from: "2025-06-30", to: "2025-06-30" }
    ];
    let checked = 0;
    for (const type of ["all", "events", "expenses"] as const)
      for (const category of [null, ...categories] as const)
        for (const range of ranges) {
          const filter: HistoryFilter = { type, category, ...range };
          const full = await service.history(principal(ownerA), vehicleA, filter);
          if (!full) throw new Error("History missing.");
          const { pages, keys } = await walk(ownerA, vehicleA, filter, 10);
          const label = JSON.stringify(filter);
          expect(keys, label).toEqual(full.entries.map((entry) => entry.key));
          expect(new Set(keys).size, label).toBe(keys.length);
          for (const page of pages) {
            expect(page.totalCount, label).toBe(full.entries.length);
            expect(page.costs, label).toEqual(full.costs);
          }
          for (const entry of pages.flatMap((page) => page.entries)) {
            const date = entry.occurredOn;
            if (filter.from) expect(date >= filter.from, label).toBe(true);
            if (filter.to) expect(date <= filter.to, label).toBe(true);
            if (type === "events") expect(entry.kind, label).toBe("event");
            if (type === "expenses") expect(entry.kind, label).toBe("expense");
            if (category && entry.kind === "expense")
              expect(entry.expense.category, label).toBe(category);
            if (category && entry.kind === "event")
              expect(
                entry.event.expenses.some((expense) => expense.category === category),
                label
              ).toBe(true);
          }
          checked += 1;
        }
    expect(checked).toBe(3 * 5 * 5);
  }, 120_000);

  it("resolves a deep-linked entry outside the first page without loading it into the page", async () => {
    const full = await service.history(principal(ownerA), vehicleA, ALL);
    const deep = full?.entries[35];
    if (!deep) throw new Error("Fixture too small.");
    const page = await service.historyPage(
      principal(ownerA),
      vehicleA,
      ALL,
      { after: null, limit: HISTORY_PAGE_SIZE },
      deep.key
    );
    expect(page?.entries.map((entry) => entry.key)).not.toContain(deep.key);
    expect(page?.selected?.key).toBe(deep.key);
    const previous = await service.historyPage(
      principal(ownerA),
      vehicleA,
      ALL,
      { after: null, limit: HISTORY_PAGE_SIZE },
      previousOwnerKeys[0] ?? null
    );
    expect(previous?.selected?.key).toBe(previousOwnerKeys[0]);
  });

  it("continues after a concurrent insert without duplicates or gaps", async () => {
    const before = (await walk(ownerA, vehicleA, ALL)).keys;
    const first = await service.historyPage(principal(ownerA), vehicleA, ALL, {
      after: null,
      limit: HISTORY_PAGE_SIZE
    });
    const added = await createExpense(ownerA, vehicleA, "2026-06-14", {
      category: "detailing",
      amountCents: 1_234,
      amountPrecision: "exact"
    });
    const second = await service.historyPage(principal(ownerA), vehicleA, ALL, {
      after: decodeHistoryCursor(first?.nextCursor ?? ""),
      limit: HISTORY_PAGE_SIZE
    });
    expect(second?.entries.map((entry) => entry.key)).toEqual(before.slice(20, 40));
    expect(second?.totalCount).toBe(before.length + 1);
    const deleted = await repository.deleteExpense(ownerA, vehicleA, added, false);
    expect(deleted.ok).toBe(true);
  });

  it("isolates tenants: a foreign vehicle is not found and cursors never cross owners", async () => {
    expect(
      await service.historyPage(principal(ownerB), vehicleA, ALL, {
        after: null,
        limit: HISTORY_PAGE_SIZE
      })
    ).toBeNull();
    expect(
      await service.historyPage(
        principal(ownerB),
        vehicleA,
        ALL,
        { after: null, limit: HISTORY_PAGE_SIZE },
        tieKeys[0] ?? null
      )
    ).toBeNull();
    // Owner A's own cursor and deep link used on owner B's vehicle only move within B's records.
    const pageA = await service.historyPage(principal(ownerA), vehicleA, ALL, {
      after: null,
      limit: 3
    });
    const forged = await service.historyPage(
      principal(ownerB),
      vehicleB,
      ALL,
      { after: decodeHistoryCursor(pageA?.nextCursor ?? ""), limit: HISTORY_PAGE_SIZE },
      tieKeys[0] ?? null
    );
    const ownB = await walk(ownerB, vehicleB, ALL);
    expect(ownB.keys).toHaveLength(2);
    for (const key of ownB.keys) expect(tieKeys).not.toContain(key);
    expect(ownB.pages[0]?.costs).toMatchObject({ recordedCents: 99_900 + 88_800 });
    expect(forged?.selected).toBeNull();
    for (const entry of forged?.entries ?? []) expect(ownB.keys).toContain(entry.key);
    // The repository itself returns nothing for a foreign owner/vehicle pair.
    expect(await repository.listEvents(ownerB, vehicleA)).toEqual([]);
    expect(await repository.listExpenses(ownerB, vehicleA)).toEqual([]);
  });
});
