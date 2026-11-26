export type ApplicationPrincipal = {
  userId: string;
  role: "member" | "administrator";
  email: string;
};

export type VehicleWrite = {
  registrationNumber: string | null;
  vin: string | null;
  model: string;
  chassis: string | null;
  modelYear: number | null;
  engine: string | null;
  fuelType: "gasoline" | "diesel" | "electric" | "hybrid" | "other" | null;
  preferredFuelGrade: string | null;
  fuelTankLiters: string | null;
  acquiredOn: string | null;
  acquisitionKm: number | null;
  acquisitionPriceEurCents: number | null;
};

export function vehicleSelectorLabel(
  vehicle: Pick<VehicleRecord, "id" | "model" | "registrationNumber" | "modelYear">
): string {
  const distinction =
    vehicle.registrationNumber ??
    (vehicle.modelYear === null ? `vehicle ${vehicle.id.slice(0, 6)}` : String(vehicle.modelYear));
  return `${vehicle.model} · ${distinction}`;
}

export type VehicleRecord = VehicleWrite & {
  id: string;
  ownerId: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type OdometerRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  km: number;
  measuredAt: Date;
  provenance: "manual" | "bmw";
  precision: string;
  reviewStatus: "accepted" | "needs_review";
  createdByUserId: string;
  createdAt: Date;
};

export type OdometerWriteResult = {
  reading: OdometerRecord;
  created: boolean;
};

export interface GarageRepositoryPort {
  list(ownerId: string, includeArchived?: boolean): Promise<VehicleRecord[]>;
  find(ownerId: string, vehicleId: string): Promise<VehicleRecord | null>;
  create(ownerId: string, input: VehicleWrite): Promise<VehicleRecord>;
  update(ownerId: string, vehicleId: string, input: VehicleWrite): Promise<VehicleRecord | null>;
  archive(ownerId: string, vehicleId: string, now?: Date): Promise<boolean>;
  select(ownerId: string, vehicleId: string): Promise<boolean>;
  selected(ownerId: string): Promise<VehicleRecord | null>;
}

export interface OdometerRepositoryPort {
  addManual(input: {
    ownerId: string;
    vehicleId: string;
    km: number;
    measuredAt: Date;
  }): Promise<OdometerWriteResult | null>;
  history(ownerId: string, vehicleId: string): Promise<OdometerRecord[]>;
  latestApplicable(ownerId: string, vehicleId: string): Promise<OdometerRecord | null>;
}

export class VehicleService {
  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly odometer: OdometerRepositoryPort
  ) {}

  list(principal: ApplicationPrincipal, includeArchived = false) {
    return this.garage.list(principal.userId, includeArchived);
  }

  selected(principal: ApplicationPrincipal) {
    return this.garage.selected(principal.userId);
  }

  create(principal: ApplicationPrincipal, input: VehicleWrite) {
    return this.garage.create(principal.userId, input);
  }

  update(principal: ApplicationPrincipal, vehicleId: string, input: VehicleWrite) {
    return this.garage.update(principal.userId, vehicleId, input);
  }

  archive(principal: ApplicationPrincipal, vehicleId: string) {
    return this.garage.archive(principal.userId, vehicleId);
  }

  select(principal: ApplicationPrincipal, vehicleId: string) {
    return this.garage.select(principal.userId, vehicleId);
  }

  addManualOdometer(
    principal: ApplicationPrincipal,
    input: { vehicleId: string; km: number; measuredAt: Date }
  ) {
    return this.odometer.addManual({ ownerId: principal.userId, ...input });
  }

  odometerHistory(principal: ApplicationPrincipal, vehicleId: string) {
    return this.odometer.history(principal.userId, vehicleId);
  }

  latestOdometer(principal: ApplicationPrincipal, vehicleId: string) {
    return this.odometer.latestApplicable(principal.userId, vehicleId);
  }
}
