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
  occurredOn: "2026-06-15",
  odometerKm: null,
  performer: null,
  notes: null,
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
        category: "other",
        amountCents: null,
        description: null,
        eventId: null,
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
