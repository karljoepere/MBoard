import { describe, expect, it, vi } from "vitest";

import {
  MaintenanceService,
  type MaintenanceRepositoryPort,
  type ServiceEventCreateInput
} from "./maintenance-service";
import type {
  ApplicationPrincipal,
  GarageRepositoryPort,
  OdometerRepositoryPort,
  VehicleRecord
} from "./vehicle-service";

const principal: ApplicationPrincipal = {
  userId: "owner-a",
  role: "member",
  email: "a@example.invalid"
};

function vehicle(overrides: Partial<VehicleRecord> = {}): VehicleRecord {
  return {
    id: "vehicle-a",
    ownerId: "owner-a",
    registrationNumber: null,
    vin: null,
    model: "Synthetic car",
    chassis: null,
    modelYear: null,
    engine: null,
    fuelType: null,
    preferredFuelGrade: null,
    fuelTankLiters: null,
    acquiredOn: null,
    acquisitionKm: null,
    acquisitionPriceEurCents: null,
    archivedAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides
  };
}

function setup(found: VehicleRecord | null) {
  const garage = { find: vi.fn(async () => found) } as unknown as GarageRepositoryPort;
  const odometer = {
    latestApplicable: vi.fn(async () => null)
  } as unknown as OdometerRepositoryPort;
  const spyCache = new Map<PropertyKey, ReturnType<typeof vi.fn>>();
  const spyFor = (property: PropertyKey, create: () => ReturnType<typeof vi.fn>) => {
    if (!spyCache.has(property)) spyCache.set(property, create());
    return spyCache.get(property);
  };
  const repository = new Proxy(
    {},
    {
      get: (_target, property) =>
        spyFor(property, () =>
          vi.fn(async () =>
            String(property).startsWith("list")
              ? []
              : String(property).startsWith("delete")
                ? { ok: true, value: { deletedAttachments: 0, removedStorageKeys: [] } }
                : { ok: true, value: { record: {}, created: true } }
          )
        )
    }
  ) as MaintenanceRepositoryPort;
  const spies = repository as unknown as Record<string, ReturnType<typeof vi.fn>>;
  // 2026-06-15 in Europe/Tallinn.
  const service = new MaintenanceService(
    garage,
    odometer,
    repository,
    () => new Date("2026-06-15T09:00:00Z")
  );
  return { service, garage, spies };
}

const event: ServiceEventCreateInput = {
  ownershipScope: "owner",
  occurredOn: "2026-06-15",
  occurredOnLatest: null,
  odometerKm: null,
  odometerPrecision: null,
  performer: null,
  notes: null,
  coverage: "none",
  source: "app",
  sourceReference: null,
  workItems: [{ description: "Synthetic work", scheduleId: null, performed: true }],
  idempotencyKey: "00000000-0000-4000-8000-000000000001",
  expense: null
};

describe("MaintenanceService ownership", () => {
  it("passes only the principal's owner ID to the repository", async () => {
    const { service, garage, spies } = setup(vehicle());
    expect(await service.createEvent(principal, "vehicle-a", event)).toMatchObject({ ok: true });
    expect(garage.find).toHaveBeenCalledWith("owner-a", "vehicle-a");
    expect(spies.createEvent).toHaveBeenCalledWith("owner-a", "vehicle-a", event);
  });

  it("treats a foreign vehicle as nonexistent without touching the repository", async () => {
    const { service, spies } = setup(vehicle({ ownerId: "owner-b" }));
    expect(await service.createEvent(principal, "vehicle-a", event)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.view(principal, "vehicle-a")).toBeNull();
    expect(await service.events(principal, "vehicle-a")).toEqual([]);
    expect(await service.deleteExpense(principal, "vehicle-a", "expense-x")).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.history(principal, "vehicle-a")).toBeNull();
    expect(spies.createEvent).not.toHaveBeenCalled();
    expect(spies.listEvents).not.toHaveBeenCalled();
    expect(spies.deleteExpense).not.toHaveBeenCalled();
  });

  it("allows reading but not mutating an archived vehicle", async () => {
    const { service, spies } = setup(vehicle({ archivedAt: new Date("2026-05-01T00:00:00Z") }));
    expect(await service.events(principal, "vehicle-a")).toEqual([]);
    expect(spies.listEvents).toHaveBeenCalled();
    expect(await service.createEvent(principal, "vehicle-a", event)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.deleteActionItem(principal, "vehicle-a", "item-x")).toEqual({
      ok: false,
      error: "not_found"
    });
  });

  it("rejects event, expense and baseline dates after today in Tallinn", async () => {
    const { service, spies } = setup(vehicle());
    expect(
      await service.createEvent(principal, "vehicle-a", { ...event, occurredOn: "2026-06-16" })
    ).toEqual({
      ok: false,
      error: "future_date"
    });
    expect(
      await service.createExpense(principal, "vehicle-a", {
        occurredOn: "2026-06-16",
        occurredOnLatest: null,
        category: "other",
        amountCents: null,
        amountPrecision: "exact",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: null,
        source: "app",
        sourceReference: null,
        idempotencyKey: event.idempotencyKey
      })
    ).toEqual({ ok: false, error: "future_date" });
    expect(
      await service.createSchedule(principal, "vehicle-a", {
        type: { kind: "catalogue", key: "other" },
        intervalKm: 1_000,
        intervalMonths: null,
        notes: null,
        baselineOn: "2026-07-01",
        baselineKm: null
      })
    ).toEqual({ ok: false, error: "future_date" });
    expect(spies.createEvent).not.toHaveBeenCalled();
    expect(service.today()).toBe("2026-06-15");
  });

  it("offers the setup link on Overview when there are no schedules", async () => {
    const { service } = setup(vehicle());
    expect(await service.overview(principal, "vehicle-a")).toEqual({
      maintenance: { kind: "setup" },
      openActionItems: [],
      recentHistory: []
    });
  });
});

describe("MaintenanceService attachment cleanup", () => {
  it("removes stored files only after the repository delete returned and never exposes keys", async () => {
    const order: string[] = [];
    const garage = {
      find: vi.fn(async () => vehicle())
    } as unknown as GarageRepositoryPort;
    const odometer = {
      latestApplicable: vi.fn(async () => null)
    } as unknown as OdometerRepositoryPort;
    const repository = {
      deleteEvent: vi.fn(async () => {
        order.push("committed");
        return {
          ok: true as const,
          value: {
            deletedExpenses: 1,
            unlinkedActionItems: 0,
            deletedAttachments: 2,
            removedStorageKeys: ["key-1", "key-2"]
          }
        };
      }),
      deleteActionItem: vi.fn(async () => ({
        ok: false as const,
        error: "attachment_deletion_confirmation_required" as const
      }))
    } as unknown as MaintenanceRepositoryPort;
    const removed: string[] = [];
    const service = new MaintenanceService(
      garage,
      odometer,
      repository,
      () => new Date("2026-06-15T09:00:00Z"),
      async (keys) => {
        order.push("removed");
        removed.push(...keys);
      }
    );
    expect(await service.deleteEvent(principal, "vehicle-a", "event-x", true, true)).toEqual({
      ok: true,
      value: { deletedExpenses: 1, unlinkedActionItems: 0, deletedAttachments: 2 }
    });
    expect(repository.deleteEvent).toHaveBeenCalledWith(
      "owner-a",
      "vehicle-a",
      "event-x",
      true,
      true
    );
    expect(order).toEqual(["committed", "removed"]);
    expect(removed).toEqual(["key-1", "key-2"]);
    expect(await service.deleteActionItem(principal, "vehicle-a", "item-x")).toEqual({
      ok: false,
      error: "attachment_deletion_confirmation_required"
    });
    expect(repository.deleteActionItem).toHaveBeenCalledWith(
      "owner-a",
      "vehicle-a",
      "item-x",
      false
    );
    expect(removed).toHaveLength(2);
  });
});

describe("MaintenanceService M5c field rules", () => {
  it("rejects invalid ranges, precision, source references and previous-owner costs before the repository", async () => {
    const { service, spies } = setup(vehicle());
    const cases: Array<[Partial<ServiceEventCreateInput>, string]> = [
      [{ occurredOn: "2026-06-10", occurredOnLatest: "2026-06-01" }, "invalid_date_range"],
      [{ odometerKm: 1_000, odometerPrecision: null }, "invalid_precision"],
      [{ odometerKm: null, odometerPrecision: "exact" }, "invalid_precision"],
      [{ sourceReference: "x".repeat(121) }, "invalid_source_reference"],
      [
        {
          ownershipScope: "previous_owner",
          expense: {
            category: "maintenance",
            amountCents: 100,
            amountPrecision: "exact",
            description: null
          }
        },
        "previous_owner_costs"
      ],
      [
        {
          expense: {
            category: "maintenance",
            amountCents: null,
            amountPrecision: "approximate",
            description: null
          }
        },
        "invalid_precision"
      ],
      // The latest possible date may not be in the future either (Tallinn today 2026-06-15).
      [{ occurredOn: "2026-06-01", occurredOnLatest: "2026-06-16" }, "future_date"]
    ];
    for (const [overrides, error] of cases)
      expect(await service.createEvent(principal, "vehicle-a", { ...event, ...overrides })).toEqual(
        {
          ok: false,
          error
        }
      );
    expect(
      await service.createExpense(principal, "vehicle-a", {
        occurredOn: "2026-06-01",
        occurredOnLatest: "2026-05-01",
        category: "other",
        amountCents: 1,
        amountPrecision: "exact",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: null,
        source: "app",
        sourceReference: null,
        idempotencyKey: event.idempotencyKey
      })
    ).toEqual({ ok: false, error: "invalid_date_range" });
    expect(
      await service.updateExpense(principal, "vehicle-a", "expense-a", {
        occurredOn: "2026-06-01",
        occurredOnLatest: null,
        category: "other",
        amountCents: null,
        amountPrecision: "approximate",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: null
      })
    ).toEqual({ ok: false, error: "invalid_precision" });
    expect(spies.createEvent).not.toHaveBeenCalled();
    expect(spies.createExpense).not.toHaveBeenCalled();
    expect(spies.updateExpense).not.toHaveBeenCalled();
  });

  it("looks up idempotency keys only within the principal's vehicle", async () => {
    const { service, spies } = setup(vehicle());
    spies.findEventByIdempotencyKey?.mockResolvedValueOnce({ id: "e1", vehicleId: "vehicle-b" });
    expect(await service.eventByIdempotencyKey(principal, "vehicle-a", "key")).toBe("conflict");
    spies.findEventByIdempotencyKey?.mockResolvedValueOnce({ id: "e1", vehicleId: "vehicle-a" });
    expect(await service.eventByIdempotencyKey(principal, "vehicle-a", "key")).toEqual({
      id: "e1",
      vehicleId: "vehicle-a"
    });
    expect(spies.findEventByIdempotencyKey).toHaveBeenLastCalledWith("owner-a", "key");
    const foreign = setup(null);
    expect(await foreign.service.expenseByIdempotencyKey(principal, "vehicle-a", "key")).toBeNull();
    expect(foreign.spies.findExpenseByIdempotencyKey).not.toHaveBeenCalled();
  });
});

describe("MaintenanceService History pages (M5d)", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const record = (n: number, occurredOn: string) => ({
    ownerId: "owner-a",
    vehicleId: "vehicle-a",
    occurredOn,
    occurredOnLatest: null,
    source: "app" as const,
    sourceReference: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n))
  });
  const ownerEvent = (n: number, occurredOn: string, ownershipScope = "owner") => ({
    ...record(n, occurredOn),
    id: id(n),
    ownershipScope,
    odometerKm: null,
    odometerPrecision: null,
    performer: null,
    notes: null,
    coverage: "none",
    workItems: [],
    expenses: []
  });
  const standalone = (n: number, occurredOn: string, amountCents: number | null) => ({
    ...record(n, occurredOn),
    id: id(n),
    category: "maintenance",
    amountCents,
    amountPrecision: "exact",
    description: null,
    eventId: null
  });

  function seeded() {
    const context = setup(vehicle());
    const events = [
      ...Array.from({ length: 22 }, (_, n) => ownerEvent(n + 1, `2025-0${(n % 9) + 1}-10`)),
      ownerEvent(90, "2019-05-14", "previous_owner")
    ];
    const expenses = Array.from({ length: 5 }, (_, n) =>
      standalone(n + 50, "2026-02-01", n === 0 ? null : 1_000)
    );
    context.spies.listEvents?.mockResolvedValue(events);
    context.spies.listExpenses?.mockResolvedValue(expenses);
    return context;
  }

  it("returns one page while the costs, count and version describe the whole filtered set", async () => {
    const { service, spies } = seeded();
    const first = await service.historyPage(
      principal,
      "vehicle-a",
      { type: "all", category: null, from: null, to: null },
      { after: null, limit: 20 }
    );
    expect(spies.listEvents).toHaveBeenCalledWith("owner-a", "vehicle-a");
    expect(first?.entries).toHaveLength(20);
    expect(first?.totalCount).toBe(27);
    expect(first?.costs).toEqual({
      recordedCents: 4_000,
      knownCount: 4,
      approximateCount: 0,
      unknownCount: 1
    });
    expect(first?.nextCursor).toMatch(/^h1_/);
    expect(first?.previousOwnerEvents.map((event) => event.id)).toEqual([id(90)]);
    expect(first?.entries.some((entry) => entry.key === `event:${id(90)}`)).toBe(false);
    expect(first?.selected).toBeNull();
  });

  it("resolves a deep-linked entry beyond the first page and a previous owner's job", async () => {
    const { service } = seeded();
    const filter = { type: "all", category: null, from: null, to: null } as const;
    const page = { after: null, limit: 20 };
    const all = await service.historyPage(principal, "vehicle-a", filter, {
      after: null,
      limit: 100
    });
    const last = all?.entries.at(-1);
    if (!last) throw new Error("fixture");
    const deep = await service.historyPage(principal, "vehicle-a", filter, page, last.key);
    expect(deep?.entries.some((entry) => entry.key === last.key)).toBe(false);
    expect(deep?.selected?.key).toBe(last.key);
    const previous = await service.historyPage(
      principal,
      "vehicle-a",
      filter,
      page,
      `event:${id(90)}`
    );
    expect(previous?.selected).toMatchObject({ kind: "event", key: `event:${id(90)}` });
    expect(
      (await service.historyPage(principal, "vehicle-a", filter, page, "event:unknown"))?.selected
    ).toBeNull();
    // A selection the filter excludes is not resolved from the timeline.
    const expensesOnly = await service.historyPage(
      principal,
      "vehicle-a",
      { ...filter, type: "expenses" },
      page,
      last.key
    );
    expect(expensesOnly?.selected).toBeNull();
  });

  it("treats a foreign vehicle as nonexistent without reading its records", async () => {
    const { service, spies } = setup(vehicle({ ownerId: "owner-b" }));
    expect(
      await service.historyPage(
        principal,
        "vehicle-a",
        { type: "all", category: null, from: null, to: null },
        { after: null, limit: 20 }
      )
    ).toBeNull();
    expect(spies.listEvents).not.toHaveBeenCalled();
    expect(spies.listExpenses).not.toHaveBeenCalled();
  });
});
