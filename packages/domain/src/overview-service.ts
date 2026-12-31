import type { SafeBmwConnection } from "./bmw-service";
import type {
  ApplicationPrincipal,
  GarageRepositoryPort,
  OdometerRepositoryPort,
  VehicleRecord
} from "./vehicle-service";

/**
 * Domain-owned mapping from Overview fields to BMW CarData technical descriptors. The provider
 * registry in `@mboard/integrations` remains the normalization authority; a drift test there
 * asserts these strings equal its `BMW_DESCRIPTORS`. Domain must not import integrations.
 */
export const OVERVIEW_TELEMETRY_DESCRIPTORS = {
  fuelLitres: "vehicle.drivetrain.fuelSystem.remainingFuel",
  fuelPercent: "vehicle.drivetrain.fuelSystem.level",
  rangeKm: "vehicle.drivetrain.lastRemainingRange",
  batteryVoltage: "vehicle.electricalSystem.battery.voltage",
  batteryStateOfCharge: "vehicle.electricalSystem.battery.stateOfCharge",
  batteryCondition: "vehicle.electricalSystem.battery.serviceDemand.replace"
} as const;

export type OverviewTelemetryField = keyof typeof OVERVIEW_TELEMETRY_DESCRIPTORS;

const NUMERIC_FIELD_UNITS = {
  fuelLitres: "litres",
  fuelPercent: "percent",
  rangeKm: "km",
  batteryVoltage: "volts",
  batteryStateOfCharge: "percent"
} as const satisfies Partial<Record<OverviewTelemetryField, string>>;

type NumericOverviewField = keyof typeof NUMERIC_FIELD_UNITS;

export type ProviderMode = SafeBmwConnection["providerMode"];
export type TelemetryProvenance = "bmw" | "mock";

/** A vehicle's provider link as stored, including a retained disabled link after disconnect. */
export type OverviewLinkRecord = {
  providerMode: ProviderMode;
  linkEnabled: boolean;
  connectionStatus: SafeBmwConnection["status"];
  streamStatus: SafeBmwConnection["streamStatus"];
  /** `lease_expires_at > now()` evaluated by PostgreSQL, never by the web process clock. */
  leaseActive: boolean;
  /** This car's own link is the one the connection's stream belongs to. */
  streamed: boolean;
  /**
   * When new data last arrived for the vehicle in this provider mode, through the stream or a REST
   * snapshot: the newest `telemetry_latest.updated_at`, which is the receipt time of a stored
   * measurement newer than the one before (M12b follow-up, ADR-014 amendment). `null` before any.
   */
  lastDataReceivedAt: Date | null;
  /** Connection disconnect time, or the time a link was disabled for another reason. */
  historicalSince: Date | null;
};

export type OverviewTelemetryValue =
  { kind: "numeric"; value: number } | { kind: "status"; code: string } | { kind: "structured" };

export type OverviewTelemetryRecord = {
  descriptor: string;
  /** Projection row from `telemetry_latest`; only accepted available samples ever enter it. */
  latest: {
    value: OverviewTelemetryValue;
    canonicalUnit: string | null;
    measuredAt: Date;
    source: "mock" | "bmw_rest" | "bmw_mqtt";
    /** A conflicting sample exists at exactly this source timestamp. */
    disputed: boolean;
  } | null;
  availability: {
    state: "available" | "unavailable" | "quarantined" | "conflict";
    observedAt: Date;
    sourceMeasuredAt: Date | null;
  } | null;
};

export type OverviewReadSnapshot = {
  link: OverviewLinkRecord | null;
  telemetry: OverviewTelemetryRecord[];
};

export interface OverviewReadPort {
  /** The vehicle's link alone, enabled or not. */
  link(ownerId: string, vehicleId: string): Promise<OverviewLinkRecord | null>;
  /** Reads the vehicle's link and the telemetry partition of that link's provider mode. */
  read(
    ownerId: string,
    vehicleId: string,
    descriptors: readonly string[]
  ): Promise<OverviewReadSnapshot>;
}

export type TelemetryFieldState<T> =
  | {
      state: "available";
      value: T;
      unit: string | null;
      measuredAt: Date;
      provenance: TelemetryProvenance;
    }
  /** The provider reported the field without a value and no valid value has been retained. */
  | { state: "unavailable"; observedAt: Date; provenance: TelemetryProvenance }
  /** Conflicting reports exist for the latest source timestamp; the value is withheld. */
  | { state: "under_review"; measuredAt: Date; provenance: TelemetryProvenance }
  /** Only reports that failed validation (quarantined) exist; nothing valid can be shown. */
  | { state: "invalid"; observedAt: Date; provenance: TelemetryProvenance }
  | { state: "no_data" }
  | { state: "not_applicable" };

export type FuelPercentage =
  | {
      kind: "reported";
      percent: number;
      measuredAt: Date;
      provenance: TelemetryProvenance;
    }
  | { kind: "estimated"; percent: number }
  | { kind: "none" };

export type ConnectionHealth =
  "none" | "live" | "connected_not_streaming" | "action_needed" | "disconnected";

export type BmwDataState = {
  /**
   * The car has a BMW link that is neither missing nor disconnected. A connection that needs
   * attention counts, because it is meant to come back, and so does the mock.
   */
  receivesData: boolean;
  /** The car has a link row, also a disabled one. */
  hadLink: boolean;
};

/**
 * `connection_disconnected`: the owner disconnected the connection. `link_inactive`: the vehicle
 * link was disabled while the connection itself was not disconnected (for example after a VIN
 * change or archive). Both keep the `disconnected` health and show retained history.
 */
export type InactiveReason = "connection_disconnected" | "link_inactive";

export type OverviewVehicleModel = {
  kind: "vehicle";
  vehicle: Pick<VehicleRecord, "id" | "model" | "chassis" | "modelYear" | "engine">;
  mode: "manual" | ProviderMode;
  health: ConnectionHealth;
  /** The shared rule of M12i (ADR-033): what a car without BMW data sees differently. */
  bmwData: BmwDataState;
  odometer: { km: number; measuredAt: Date; provenance: "manual" | "bmw" } | null;
  connection: {
    providerMode: ProviderMode;
    lastDataReceivedAt: Date | null;
    historicalSince: Date | null;
    /** Why health is `disconnected`; `null` for any other health. */
    inactiveReason: InactiveReason | null;
  } | null;
  telemetry: {
    fuelLitres: TelemetryFieldState<number>;
    fuelPercentage: FuelPercentage;
    rangeKm: TelemetryFieldState<number>;
    batteryVoltage: TelemetryFieldState<number>;
    batteryStateOfCharge: TelemetryFieldState<number>;
    batteryCondition: TelemetryFieldState<string>;
  };
};

export type OverviewModel = { kind: "empty" } | OverviewVehicleModel;

export const FUEL_ESTIMATE_SUPPRESS_ABOVE_PERCENT = 105;

export function classifyConnectionHealth(link: OverviewLinkRecord | null): ConnectionHealth {
  if (!link) return "none";
  if (!link.linkEnabled || link.connectionStatus === "disconnected") return "disconnected";
  if (link.connectionStatus !== "ready") return "action_needed";
  if (link.streamStatus === "authorization_failed" || link.streamStatus === "error")
    return "action_needed";
  // The deterministic mock is snapshot-only: it never holds a stream lease, so it is never live.
  if (link.providerMode === "mock") return "connected_not_streaming";
  return link.streamStatus === "subscribed" && link.leaseActive && link.streamed
    ? "live"
    : "connected_not_streaming";
}

/**
 * Whether a car gets its data from BMW (M12i, ADR-033): the one definition behind everything that
 * a car without BMW data sees differently. No component decides this for itself.
 */
export function bmwDataState(link: OverviewLinkRecord | null): BmwDataState {
  const health = classifyConnectionHealth(link);
  return { receivesData: health !== "none" && health !== "disconnected", hadLink: link !== null };
}

export function classifyInactiveReason(link: OverviewLinkRecord | null): InactiveReason | null {
  if (classifyConnectionHealth(link) !== "disconnected" || !link) return null;
  return link.connectionStatus === "disconnected" ? "connection_disconnected" : "link_inactive";
}

function provenanceOf(mode: ProviderMode): TelemetryProvenance {
  return mode === "mock" ? "mock" : "bmw";
}

function fieldFromRecord<T>(
  record: OverviewTelemetryRecord | undefined,
  mode: ProviderMode,
  accept: (
    latest: NonNullable<OverviewTelemetryRecord["latest"]>
  ) => { value: T; unit: string | null } | null
): TelemetryFieldState<T> {
  const provenance = provenanceOf(mode);
  if (record?.latest) {
    const latestProvenance: TelemetryProvenance = record.latest.source === "mock" ? "mock" : "bmw";
    // The partition guarantees this; refuse rather than relabel if it is ever violated.
    if (latestProvenance !== provenance) return { state: "no_data" };
    if (record.latest.disputed)
      return { state: "under_review", measuredAt: record.latest.measuredAt, provenance };
    const accepted = accept(record.latest);
    if (!accepted) return { state: "invalid", observedAt: record.latest.measuredAt, provenance };
    return {
      state: "available",
      value: accepted.value,
      unit: accepted.unit,
      measuredAt: record.latest.measuredAt,
      provenance
    };
  }
  const availability = record?.availability;
  if (!availability) return { state: "no_data" };
  switch (availability.state) {
    case "unavailable":
      return { state: "unavailable", observedAt: availability.observedAt, provenance };
    case "quarantined":
      return { state: "invalid", observedAt: availability.observedAt, provenance };
    case "conflict":
      return {
        state: "under_review",
        measuredAt: availability.sourceMeasuredAt ?? availability.observedAt,
        provenance
      };
    case "available":
      // Availability without a latest projection cannot be presented as a value.
      return { state: "no_data" };
  }
}

export function numericFieldState(
  field: NumericOverviewField,
  record: OverviewTelemetryRecord | undefined,
  mode: ProviderMode
): TelemetryFieldState<number> {
  const expectedUnit = NUMERIC_FIELD_UNITS[field];
  return fieldFromRecord(record, mode, (latest) =>
    latest.value.kind === "numeric" &&
    Number.isFinite(latest.value.value) &&
    latest.canonicalUnit === expectedUnit
      ? { value: latest.value.value, unit: expectedUnit }
      : null
  );
}

export function statusFieldState(
  record: OverviewTelemetryRecord | undefined,
  mode: ProviderMode
): TelemetryFieldState<string> {
  return fieldFromRecord(record, mode, (latest) =>
    latest.value.kind === "status" && latest.value.code.length > 0
      ? { value: latest.value.code, unit: null }
      : null
  );
}

/**
 * BMW-reported percentage wins when an available value exists. Otherwise estimate from litres
 * and a known tank capacity, rounded to a whole percent, capped at 100 between 100 and 105 and
 * suppressed above 105. Never returns both.
 */
export function deriveFuelPercentage(input: {
  reported: TelemetryFieldState<number>;
  litres: TelemetryFieldState<number>;
  tankLitres: number | null;
}): FuelPercentage {
  if (input.reported.state === "available")
    return {
      kind: "reported",
      percent: input.reported.value,
      measuredAt: input.reported.measuredAt,
      provenance: input.reported.provenance
    };
  if (input.litres.state !== "available") return { kind: "none" };
  if (input.tankLitres === null || !Number.isFinite(input.tankLitres) || input.tankLitres <= 0)
    return { kind: "none" };
  if (input.litres.value < 0) return { kind: "none" };
  const raw = (input.litres.value / input.tankLitres) * 100;
  if (!Number.isFinite(raw) || raw > FUEL_ESTIMATE_SUPPRESS_ABOVE_PERCENT) return { kind: "none" };
  return { kind: "estimated", percent: Math.min(100, Math.round(raw)) };
}

export function parseTankLitres(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

const NOT_APPLICABLE = { state: "not_applicable" } as const;

export function buildOverviewModel(input: {
  vehicle: VehicleRecord;
  odometer: OverviewVehicleModel["odometer"];
  snapshot: OverviewReadSnapshot;
}): OverviewVehicleModel {
  const { link, telemetry } = input.snapshot;
  const vehicle = {
    id: input.vehicle.id,
    model: input.vehicle.model,
    chassis: input.vehicle.chassis,
    modelYear: input.vehicle.modelYear,
    engine: input.vehicle.engine
  };
  const health = classifyConnectionHealth(link);
  if (!link)
    return {
      kind: "vehicle",
      vehicle,
      mode: "manual",
      health,
      bmwData: bmwDataState(link),
      odometer: input.odometer,
      connection: null,
      telemetry: {
        fuelLitres: NOT_APPLICABLE,
        fuelPercentage: { kind: "none" },
        rangeKm: NOT_APPLICABLE,
        batteryVoltage: NOT_APPLICABLE,
        batteryStateOfCharge: NOT_APPLICABLE,
        batteryCondition: NOT_APPLICABLE
      }
    };
  const byDescriptor = new Map(telemetry.map((record) => [record.descriptor, record]));
  const record = (field: OverviewTelemetryField) =>
    byDescriptor.get(OVERVIEW_TELEMETRY_DESCRIPTORS[field]);
  const mode = link.providerMode;
  const fuelLitres = numericFieldState("fuelLitres", record("fuelLitres"), mode);
  const fuelPercent = numericFieldState("fuelPercent", record("fuelPercent"), mode);
  return {
    kind: "vehicle",
    vehicle,
    mode,
    health,
    bmwData: bmwDataState(link),
    odometer: input.odometer,
    connection: {
      providerMode: mode,
      lastDataReceivedAt: link.lastDataReceivedAt,
      historicalSince: health === "disconnected" ? link.historicalSince : null,
      inactiveReason: classifyInactiveReason(link)
    },
    telemetry: {
      fuelLitres,
      fuelPercentage: deriveFuelPercentage({
        reported: fuelPercent,
        litres: fuelLitres,
        tankLitres: parseTankLitres(input.vehicle.fuelTankLiters)
      }),
      rangeKm: numericFieldState("rangeKm", record("rangeKm"), mode),
      batteryVoltage: numericFieldState("batteryVoltage", record("batteryVoltage"), mode),
      batteryStateOfCharge: numericFieldState(
        "batteryStateOfCharge",
        record("batteryStateOfCharge"),
        mode
      ),
      batteryCondition: statusFieldState(record("batteryCondition"), mode)
    }
  };
}

export class OverviewService {
  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly odometer: OdometerRepositoryPort,
    private readonly overview: OverviewReadPort
  ) {}

  /** Overview for the principal's selected, non-archived vehicle. */
  async selected(principal: ApplicationPrincipal): Promise<OverviewModel> {
    const vehicle = await this.garage.selected(principal.userId);
    if (!vehicle) return { kind: "empty" };
    return (await this.forVehicle(principal, vehicle.id)) ?? { kind: "empty" };
  }

  /** Whether an owned vehicle gets BMW data; foreign and unknown vehicles return `null`. */
  async bmwData(principal: ApplicationPrincipal, vehicleId: string): Promise<BmwDataState | null> {
    const vehicle = await this.garage.find(principal.userId, vehicleId);
    if (!vehicle || vehicle.ownerId !== principal.userId) return null;
    return bmwDataState(await this.overview.link(principal.userId, vehicle.id));
  }

  /** Owner-scoped Overview; foreign, unknown or archived vehicles return `null`. */
  async forVehicle(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<OverviewVehicleModel | null> {
    const vehicle = await this.garage.find(principal.userId, vehicleId);
    if (!vehicle || vehicle.ownerId !== principal.userId || vehicle.archivedAt !== null)
      return null;
    const [reading, snapshot] = await Promise.all([
      this.odometer.latestApplicable(principal.userId, vehicle.id),
      this.overview.read(
        principal.userId,
        vehicle.id,
        Object.values(OVERVIEW_TELEMETRY_DESCRIPTORS)
      )
    ]);
    return buildOverviewModel({
      vehicle,
      odometer: reading
        ? { km: reading.km, measuredAt: reading.measuredAt, provenance: reading.provenance }
        : null,
      snapshot
    });
  }
}
