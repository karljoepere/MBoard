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

export type VinChangeDecision =
  /** No VIN change: allowed. */
  | "unchanged"
  /** Setting a VIN on a vehicle that has none: allowed without confirmation. */
  | "set"
  /** Correcting an existing unverified VIN with explicit confirmation: allowed. */
  | "corrected"
  /** The vehicle has a personal BMW link row (enabled or disabled): the VIN is verified and locked. */
  | "locked"
  /** Changing or clearing an existing unverified VIN without `confirmVinCorrection`: rejected. */
  | "confirmation_required";

function normalizeVin(vin: string | null): string | null {
  const trimmed = vin?.trim().toUpperCase() ?? "";
  return trimmed === "" ? null : trimmed;
}

/**
 * Vehicle identity integrity. A VIN verified by a personal BMW link is locked; mock links never
 * lock. An unverified VIN can be corrected only with explicit confirmation, because a different
 * car must be added as a new vehicle so maintenance, expense and odometer histories never mix.
 */
export function decideVinChange(input: {
  currentVin: string | null;
  requestedVin: string | null;
  hasPersonalBmwLink: boolean;
  confirmVinCorrection: boolean;
}): VinChangeDecision {
  const current = normalizeVin(input.currentVin);
  const requested = normalizeVin(input.requestedVin);
  if (current === requested) return "unchanged";
  if (input.hasPersonalBmwLink) return "locked";
  if (current === null) return "set";
  return input.confirmVinCorrection ? "corrected" : "confirmation_required";
}

export const VIN_LOCKED_MESSAGE =
  "This VIN was verified by BMW. To track a different car, add it as a new vehicle.";

/** Raised by the garage update when the VIN policy rejects a change. */
export class VinPolicyError extends Error {
  constructor(readonly decision: "locked" | "confirmation_required") {
    super(
      decision === "locked"
        ? VIN_LOCKED_MESSAGE
        : "Changing an existing VIN requires explicit confirmation that this is the same car."
    );
    this.name = "VinPolicyError";
  }
}

export type VehicleUpdateOptions = { confirmVinCorrection?: boolean };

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
  /** Throws `VinPolicyError` when the VIN policy rejects the change. */
  update(
    ownerId: string,
    vehicleId: string,
    input: VehicleWrite,
    options?: VehicleUpdateOptions
  ): Promise<VehicleRecord | null>;
  archive(ownerId: string, vehicleId: string, now?: Date): Promise<boolean>;
  select(ownerId: string, vehicleId: string): Promise<boolean>;
  selected(ownerId: string): Promise<VehicleRecord | null>;
  /**
   * The owner's vehicles whose VIN is locked (any personal BMW link row, enabled or disabled), for
   * presentation only; `update` enforces the same rule authoritatively.
   */
  vinLockedVehicleIds(ownerId: string): Promise<string[]>;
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

  /** Vehicle IDs whose VIN is BMW-verified and therefore shown read-only. */
  async vinLockedVehicleIds(principal: ApplicationPrincipal): Promise<Set<string>> {
    return new Set(await this.garage.vinLockedVehicleIds(principal.userId));
  }

  create(principal: ApplicationPrincipal, input: VehicleWrite) {
    return this.garage.create(principal.userId, input);
  }

  update(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: VehicleWrite,
    options?: VehicleUpdateOptions
  ) {
    return options === undefined
      ? this.garage.update(principal.userId, vehicleId, input)
      : this.garage.update(principal.userId, vehicleId, input, options);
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
