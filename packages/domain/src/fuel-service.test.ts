import { describe, expect, it, vi } from "vitest";

import type { FuelStationRecord } from "./fuel";
import {
  FuelService,
  type FuelRepositoryPort,
  type RefuelCreateInput,
  type RefuelWithStation
} from "./fuel-service";
import type { ApplicationPrincipal, GarageRepositoryPort, VehicleRecord } from "./vehicle-service";
import type { OverviewLinkRecord } from "./overview-service";

// Synthetic values only.

const principal: ApplicationPrincipal = {
  userId: "owner-a",
  role: "member",
  email: "a@example.invalid"
};
const NOW = new Date("2026-06-15T09:00:00Z");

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
    fuelType: "gasoline",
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

const station: FuelStationRecord = {
  id: "station-1",
  ownerId: "owner-a",
  chain: "neste",
  location: "Synthetic",
  createdAt: NOW,
  updatedAt: NOW
};

let sequence = 0;
function stored(overrides: Partial<RefuelWithStation> = {}): RefuelWithStation {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    ownerId: "owner-a",
    vehicleId: "vehicle-a",
    stationId: station.id,
    refuelledAt: new Date("2026-05-01T10:00:00Z"),
    grade: "98",
    litres: 40,
    totalCents: 7200,
    expenseId: `expense-${sequence}`,
    createdAt: NOW,
    updatedAt: NOW,
    station,
    ...overrides
  };
}

function setup(
  found: VehicleRecord | null,
  refuels: RefuelWithStation[] = [],
  link: OverviewLinkRecord | null = null
) {
  const garage = { find: vi.fn(async () => found) } as unknown as GarageRepositoryPort;
  const repository = {
    bmwLink: vi.fn(async () => link),
    listStations: vi.fn(async () => [
      { station, refuelCount: refuels.length, lastRefuelledAt: refuels[0]?.refuelledAt ?? null }
    ]),
    listRefuels: vi.fn(async () => refuels),
    createRefuel: vi.fn(async () => ({
      ok: true as const,
      value: { record: stored(), created: true, odometer: null }
    })),
    updateRefuel: vi.fn(async () => ({ ok: true as const, value: stored() })),
    deleteRefuel: vi.fn(async () => ({ ok: true as const, value: true as const })),
    renameStation: vi.fn(async () => ({ ok: true as const, value: station }))
  } satisfies FuelRepositoryPort;
  return { service: new FuelService(garage, repository, () => NOW), repository };
}

function input(overrides: Partial<RefuelCreateInput> = {}): RefuelCreateInput {
  return {
    station: { kind: "new", chain: "circle_k", location: "  Synthetic   Road " },
    refuelledAt: new Date("2026-06-15T08:30:00Z"),
    grade: "98",
    litres: 45.32,
    totalCents: 8108,
    idempotencyKey: "00000000-0000-4000-8000-000000000999",
    ...overrides
  };
}

describe("FuelService validation", () => {
  it("normalizes a new station's location before saving and returns the derived price", async () => {
    const { service, repository } = setup(vehicle());
    const result = await service.createRefuel(principal, "vehicle-a", input());
    expect(result.ok).toBe(true);
    expect(repository.createRefuel).toHaveBeenCalledWith(
      "owner-a",
      "vehicle-a",
      expect.objectContaining({
        station: { kind: "new", chain: "circle_k", location: "Synthetic Road" }
      })
    );
    if (result.ok) expect(result.value.record.priceMilli).toBe(1800);
  });

  it("refuses invalid fields before reaching the repository", async () => {
    const { service, repository } = setup(vehicle());
    const cases: Array<[Partial<RefuelCreateInput>, string]> = [
      [{ refuelledAt: new Date("2026-06-15T09:06:00Z") }, "future_time"],
      [{ refuelledAt: new Date("1899-12-31T00:00:00Z") }, "invalid_time"],
      [{ refuelledAt: new Date("invalid") }, "invalid_time"],
      [{ litres: 0 }, "invalid_litres"],
      [{ litres: 200.5 }, "invalid_litres"],
      [{ litres: 10.123 }, "invalid_litres"],
      [{ totalCents: 0 }, "invalid_total"],
      [{ totalCents: 100_001 }, "invalid_total"],
      [{ station: { kind: "new", chain: "neste", location: "   " } }, "invalid_location"],
      [{ grade: "diesel" }, "invalid_grade"],
      [{ odometer: { km: 1.5, confirmJump: false } }, "invalid_odometer"],
      [{ odometer: { km: -1, confirmJump: true } }, "invalid_odometer"],
      [{ odometer: { km: 10_000_000, confirmJump: true } }, "invalid_odometer"]
    ];
    for (const [overrides, error] of cases)
      expect(await service.createRefuel(principal, "vehicle-a", input(overrides))).toEqual({
        ok: false,
        error
      });
    expect(repository.createRefuel).not.toHaveBeenCalled();
  });

  it("accepts a time within the five-minute clock skew", async () => {
    const { service } = setup(vehicle());
    const result = await service.createRefuel(
      principal,
      "vehicle-a",
      input({ refuelledAt: new Date("2026-06-15T09:04:00Z") })
    );
    expect(result.ok).toBe(true);
  });

  it("refuses refuels for vehicles whose fuel type has none, and the wrong grade for diesel", async () => {
    for (const fuelType of ["electric", "other", null] as const) {
      const { service } = setup(vehicle({ fuelType }));
      expect(await service.createRefuel(principal, "vehicle-a", input())).toEqual({
        ok: false,
        error: "refuels_unsupported"
      });
    }
    const { service } = setup(vehicle({ fuelType: "diesel" }));
    expect(await service.createRefuel(principal, "vehicle-a", input({ grade: "95" }))).toEqual({
      ok: false,
      error: "invalid_grade"
    });
    expect(
      (await service.createRefuel(principal, "vehicle-a", input({ grade: "diesel" }))).ok
    ).toBe(true);
  });

  it("treats another owner's and archived vehicles as not found", async () => {
    const foreign = setup(vehicle({ ownerId: "owner-b" }));
    expect(await foreign.service.createRefuel(principal, "vehicle-a", input())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await foreign.service.view(principal, "vehicle-a", null, 20)).toBeNull();
    expect(await foreign.service.deleteRefuel(principal, "vehicle-a", "x")).toEqual({
      ok: false,
      error: "not_found"
    });
    const archived = setup(vehicle({ archivedAt: NOW }));
    expect(await archived.service.updateRefuel(principal, "vehicle-a", "x", input())).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(archived.repository.updateRefuel).not.toHaveBeenCalled();
  });

  it("validates and normalizes a station rename", async () => {
    const { service, repository } = setup(vehicle());
    expect(
      await service.renameStation(principal, "station-1", { chain: "neste", location: " " })
    ).toEqual({ ok: false, error: "invalid_location" });
    await service.renameStation(principal, "station-1", { chain: "olerex", location: " A   B " });
    expect(repository.renameStation).toHaveBeenCalledWith("owner-a", "station-1", {
      chain: "olerex",
      location: "A B"
    });
  });
});

describe("FuelService views", () => {
  it("filters by year and shows charts only when meaningful", async () => {
    const refuels = [
      stored({ refuelledAt: new Date("2026-05-01T10:00:00Z"), totalCents: 7200, litres: 40 }),
      stored({ refuelledAt: new Date("2026-03-01T10:00:00Z"), totalCents: 6800, litres: 40 }),
      stored({ refuelledAt: new Date("2025-11-01T10:00:00Z"), totalCents: 7000, litres: 40 })
    ];
    const { service } = setup(vehicle({ preferredFuelGrade: "95" }), refuels);
    const all = await service.view(principal, "vehicle-a", null, 20);
    expect(all?.years).toEqual([2026, 2025]);
    expect(all?.summary).toEqual({
      totalCents: 21000,
      centilitres: 12000,
      count: 3,
      averageMilli: 1750
    });
    expect(all?.options).toMatchObject({ supported: true, defaultGrade: "95" });
    // Only months with refuels carry a value; the chart builds the continuous axis.
    expect(all?.monthly?.map((entry) => entry.month)).toEqual(["2025-11", "2026-03", "2026-05"]);
    expect(all?.prices).toHaveLength(3);
    expect(all?.topStations).toEqual([
      expect.objectContaining({ stationId: station.id, refuelCount: 3, station })
    ]);

    const year2025 = await service.view(principal, "vehicle-a", 2025, 20);
    expect(year2025?.summary.count).toBe(1);
    expect(year2025?.monthly).toBeNull();
    expect(year2025?.prices).toBeNull();
    expect(year2025?.years).toEqual([2026, 2025]);
    expect(year2025?.list.totalCount).toBe(1);

    const page = await service.refuelPage(principal, "vehicle-a", null, { after: null, limit: 2 });
    expect(page?.entries).toHaveLength(2);
    expect(page?.nextCursor).not.toBeNull();
    expect(page?.entries[0]?.priceMilli).toBe(1800);
  });

  it("gives the form the grade options, Tallinn now and the station chips", async () => {
    const { service } = setup(vehicle({ fuelType: "diesel" }), [stored()]);
    const form = await service.formContext(principal, "vehicle-a");
    expect(form).toEqual({
      vehicleId: "vehicle-a",
      options: { supported: true, grades: ["diesel"], defaultGrade: "diesel" },
      now: "2026-06-15T12:00",
      chips: [station],
      stations: [station],
      asksOdometer: true
    });
  });

  it("asks for the odometer only when the car gets no BMW data (M12i)", async () => {
    const link: OverviewLinkRecord = {
      providerMode: "personal",
      linkEnabled: true,
      connectionStatus: "ready",
      streamStatus: "subscribed",
      leaseActive: true,
      streamed: true,
      lastDataReceivedAt: null,
      historicalSince: null
    };
    for (const [state, asks] of [
      [null, true],
      [link, false],
      [{ ...link, connectionStatus: "reauthorization_required" }, false],
      [{ ...link, connectionStatus: "disconnected" }, true],
      [{ ...link, linkEnabled: false }, true]
    ] as Array<[OverviewLinkRecord | null, boolean]>) {
      const { service } = setup(vehicle(), [], state);
      expect((await service.formContext(principal, "vehicle-a"))?.asksOdometer).toBe(asks);
    }
  });
});
