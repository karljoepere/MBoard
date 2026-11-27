import { createHash } from "node:crypto";

export const BMW_DESCRIPTORS = {
  ODOMETER: "vehicle.vehicle.travelledDistance",
  FUEL_LITERS: "vehicle.drivetrain.fuelSystem.remainingFuel",
  FUEL_PERCENT: "vehicle.drivetrain.fuelSystem.level",
  REMAINING_RANGE: "vehicle.drivetrain.lastRemainingRange",
  BATTERY_VOLTAGE: "vehicle.electricalSystem.battery.voltage",
  BATTERY_STATE_OF_CHARGE: "vehicle.electricalSystem.battery.stateOfCharge",
  NEXT_SERVICE_DISTANCE: "vehicle.status.serviceDistance.next"
} as const;

export type SupportedDescriptor = (typeof BMW_DESCRIPTORS)[keyof typeof BMW_DESCRIPTORS];
export type CanonicalUnit = "km" | "litres" | "percent" | "volts";

type DescriptorDefinition = {
  canonicalUnit: CanonicalUnit | null;
  inferMissingUnit: boolean;
  minimum: number;
  maximum: number;
  live: boolean;
};

const registry: Readonly<Record<SupportedDescriptor, DescriptorDefinition>> = {
  [BMW_DESCRIPTORS.ODOMETER]: {
    canonicalUnit: "km",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 9_999_999,
    live: true
  },
  [BMW_DESCRIPTORS.FUEL_LITERS]: {
    canonicalUnit: "litres",
    inferMissingUnit: true,
    minimum: 0,
    maximum: 5_000,
    live: true
  },
  [BMW_DESCRIPTORS.FUEL_PERCENT]: {
    canonicalUnit: "percent",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 100,
    live: true
  },
  [BMW_DESCRIPTORS.REMAINING_RANGE]: {
    canonicalUnit: "km",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 10_000,
    live: true
  },
  [BMW_DESCRIPTORS.BATTERY_VOLTAGE]: {
    canonicalUnit: "volts",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 1_000,
    live: true
  },
  [BMW_DESCRIPTORS.BATTERY_STATE_OF_CHARGE]: {
    canonicalUnit: "percent",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 100,
    live: true
  },
  [BMW_DESCRIPTORS.NEXT_SERVICE_DISTANCE]: {
    canonicalUnit: null,
    inferMissingUnit: false,
    minimum: -1_000_000,
    maximum: 1_000_000,
    live: true
  }
};

const unitAliases: Readonly<Record<CanonicalUnit, ReadonlySet<string>>> = {
  km: new Set(["km", "kilometer", "kilometers", "kilometre", "kilometres"]),
  litres: new Set(["l", "liter", "liters", "litre", "litres"]),
  percent: new Set(["%", "percent", "percentage"]),
  volts: new Set(["v", "volt", "volts"])
};

export type ProviderMeasurement = {
  descriptor: string;
  value: unknown;
  unit: string | null | undefined;
  measuredAt: string;
  providerEnvelopeAt?: string | null;
};

export type NormalizedMeasurement = {
  descriptor: SupportedDescriptor;
  measuredAt: Date;
  providerEnvelopeAt: Date | null;
  normalizedValue: number | null;
  canonicalUnit: CanonicalUnit | null;
  originalValue: string | null;
  originalUnit: string | null;
  availability: "available" | "unavailable" | "quarantined";
  reason: string | null;
  dedupKey: string;
};

function parseTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isSupportedDescriptor(value: string): value is SupportedDescriptor {
  return Object.hasOwn(registry, value);
}

function dedupKey(value: Omit<NormalizedMeasurement, "dedupKey">): string {
  return createHash("sha256")
    .update(
      [
        value.descriptor,
        value.measuredAt.toISOString(),
        value.normalizedValue === null ? "null" : String(value.normalizedValue),
        value.canonicalUnit ?? "unknown"
      ].join("\0")
    )
    .digest("hex");
}

export function normalizeMeasurement(
  input: ProviderMeasurement,
  receivedAt = new Date()
): NormalizedMeasurement | null {
  if (!isSupportedDescriptor(input.descriptor)) return null;
  const definition = registry[input.descriptor];
  const measuredAt = parseTimestamp(input.measuredAt);
  const envelopeAt = parseTimestamp(input.providerEnvelopeAt);
  const supportedValueType =
    input.value === null ||
    input.value === undefined ||
    typeof input.value === "number" ||
    typeof input.value === "string";
  const originalValue =
    supportedValueType && input.value !== null && input.value !== undefined
      ? String(input.value).slice(0, 256)
      : null;
  const originalUnit = input.unit?.trim() || null;

  let result: Omit<NormalizedMeasurement, "dedupKey">;
  if (!measuredAt) {
    result = {
      descriptor: input.descriptor,
      measuredAt: new Date(0),
      providerEnvelopeAt: envelopeAt,
      normalizedValue: null,
      canonicalUnit: definition.canonicalUnit,
      originalValue,
      originalUnit,
      availability: "quarantined",
      reason: "invalid_measurement_timestamp"
    };
  } else if (measuredAt.getTime() > receivedAt.getTime() + 5 * 60_000) {
    result = {
      descriptor: input.descriptor,
      measuredAt,
      providerEnvelopeAt: envelopeAt,
      normalizedValue: null,
      canonicalUnit: definition.canonicalUnit,
      originalValue,
      originalUnit,
      availability: "quarantined",
      reason: "future_measurement_timestamp"
    };
  } else if (!supportedValueType) {
    result = {
      descriptor: input.descriptor,
      measuredAt,
      providerEnvelopeAt: envelopeAt,
      normalizedValue: null,
      canonicalUnit: definition.canonicalUnit,
      originalValue,
      originalUnit,
      availability: "quarantined",
      reason: "unsupported_value_type"
    };
  } else if (typeof input.value === "string" && input.value !== "" && input.value.trim() === "") {
    result = {
      descriptor: input.descriptor,
      measuredAt,
      providerEnvelopeAt: envelopeAt,
      normalizedValue: null,
      canonicalUnit: definition.canonicalUnit,
      originalValue,
      originalUnit,
      availability: "quarantined",
      reason: "malformed_numeric_value"
    };
  } else if (input.value === null || input.value === undefined || input.value === "") {
    result = {
      descriptor: input.descriptor,
      measuredAt,
      providerEnvelopeAt: envelopeAt,
      normalizedValue: null,
      canonicalUnit: definition.canonicalUnit,
      originalValue,
      originalUnit,
      availability: "unavailable",
      reason: "provider_value_unavailable"
    };
  } else {
    const numericValue =
      typeof input.value === "number" ? input.value : Number(String(input.value).trim());
    const normalizedUnit = originalUnit?.toLowerCase() ?? null;
    const unitValid =
      definition.canonicalUnit === null
        ? originalUnit === null
        : normalizedUnit === null
          ? definition.inferMissingUnit
          : unitAliases[definition.canonicalUnit].has(normalizedUnit);
    const valueValid =
      Number.isFinite(numericValue) &&
      numericValue >= definition.minimum &&
      numericValue <= definition.maximum;
    result = {
      descriptor: input.descriptor,
      measuredAt,
      providerEnvelopeAt: envelopeAt,
      normalizedValue: unitValid && valueValid ? numericValue : null,
      canonicalUnit: definition.canonicalUnit,
      originalValue,
      originalUnit,
      availability: unitValid && valueValid ? "available" : "quarantined",
      reason: !valueValid ? "invalid_or_implausible_value" : !unitValid ? "unsupported_unit" : null
    };
  }
  return { ...result, dedupKey: dedupKey(result) };
}

export function liveDescriptorAllowlist(): readonly SupportedDescriptor[] {
  return (Object.entries(registry) as Array<[SupportedDescriptor, DescriptorDefinition]>)
    .filter(([, definition]) => definition.live)
    .map(([descriptor]) => descriptor);
}
