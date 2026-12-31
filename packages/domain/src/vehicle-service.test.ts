import { describe, expect, it, vi } from "vitest";

import type {
  ApplicationPrincipal,
  GarageRepositoryPort,
  OdometerRepositoryPort,
  VehicleWrite
} from "./vehicle-service";
import { VehicleService } from "./vehicle-service";

const principal: ApplicationPrincipal = {
  userId: "owner-a",
  role: "administrator",
  email: "owner-a@example.invalid"
};

const vehicle: VehicleWrite = {
  registrationNumber: null,
  vin: null,
  model: "Track car",
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: null,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
};

function createService() {
  const garage = {
    list: vi.fn(),
    find: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    archive: vi.fn(),
    restore: vi.fn(),
    select: vi.fn(),
    selected: vi.fn(),
    vinLockedVehicleIds: vi.fn(async () => ["vehicle-a", "vehicle-a"])
  } satisfies GarageRepositoryPort;
  const odometer = {
    addManual: vi.fn(),
    review: vi.fn(),
    history: vi.fn(),
    latestApplicable: vi.fn()
  } satisfies OdometerRepositoryPort;
  return { garage, odometer, service: new VehicleService(garage, odometer) };
}

describe("VehicleService tenant scope", () => {
  it("derives garage ownership from the authenticated principal", async () => {
    const { garage, service } = createService();

    await service.list(principal, true);
    await service.create(principal, vehicle);
    await service.update(principal, "vehicle-a", vehicle);
    await service.archive(principal, "vehicle-a");
    await service.select(principal, "vehicle-a");
    await service.selected(principal);

    expect(garage.list).toHaveBeenCalledWith("owner-a", true);
    expect(garage.create).toHaveBeenCalledWith("owner-a", vehicle);
    expect(garage.update).toHaveBeenCalledWith("owner-a", "vehicle-a", vehicle);
    expect(garage.archive).toHaveBeenCalledWith("owner-a", "vehicle-a");
    expect(garage.select).toHaveBeenCalledWith("owner-a", "vehicle-a");
    expect(garage.selected).toHaveBeenCalledWith("owner-a");
  });

  it("derives the VIN-lock status from the authenticated principal", async () => {
    const { garage, service } = createService();

    const locked = await service.vinLockedVehicleIds(principal);

    expect(garage.vinLockedVehicleIds).toHaveBeenCalledWith("owner-a");
    expect([...locked]).toEqual(["vehicle-a"]);
    expect(locked.has("vehicle-b")).toBe(false);
  });

  it("derives odometer ownership from the authenticated principal", async () => {
    const { odometer, service } = createService();
    const measuredAt = new Date("2026-11-26T10:00:00.000Z");

    await service.addManualOdometer(principal, { vehicleId: "vehicle-a", km: 0, measuredAt });
    await service.odometerHistory(principal, "vehicle-a");
    await service.latestOdometer(principal, "vehicle-a");

    expect(odometer.addManual).toHaveBeenCalledWith({
      ownerId: "owner-a",
      vehicleId: "vehicle-a",
      km: 0,
      measuredAt
    });
    expect(odometer.history).toHaveBeenCalledWith("owner-a", "vehicle-a");
    expect(odometer.latestApplicable).toHaveBeenCalledWith("owner-a", "vehicle-a");
  });
});
