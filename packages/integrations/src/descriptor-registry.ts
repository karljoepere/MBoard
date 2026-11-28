import { createHash } from "node:crypto";

import { z } from "zod";

export const BMW_DESCRIPTORS = {
  ODOMETER: "vehicle.vehicle.travelledDistance",
  FUEL_LITERS: "vehicle.drivetrain.fuelSystem.remainingFuel",
  FUEL_PERCENT: "vehicle.drivetrain.fuelSystem.level",
  REMAINING_RANGE: "vehicle.drivetrain.lastRemainingRange",
  BATTERY_VOLTAGE: "vehicle.electricalSystem.battery.voltage",
  BATTERY_STATE_OF_CHARGE: "vehicle.electricalSystem.battery.stateOfCharge",
  NEXT_SERVICE_DISTANCE: "vehicle.status.serviceDistance.next",
  BATTERY_REPLACEMENT_DEMAND: "vehicle.electricalSystem.battery.serviceDemand.replace",
  CONDITION_BASED_SERVICES: "vehicle.status.conditionBasedServices",
  AVERAGE_WEEKLY_DISTANCE_SHORT_TERM: "vehicle.vehicle.averageWeeklyDistanceShortTerm",
  AVERAGE_WEEKLY_DISTANCE_LONG_TERM: "vehicle.vehicle.averageWeeklyDistanceLongTerm"
} as const;

export type SupportedDescriptor = (typeof BMW_DESCRIPTORS)[keyof typeof BMW_DESCRIPTORS];
export type CanonicalUnit = "km" | "litres" | "percent" | "volts";

export const canonicalCbsPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    items: z
      .array(
        z
          .object({
            serviceTypeCode: z.string().trim().min(1).max(64),
            statusCode: z.string().trim().min(1).max(64).nullable(),
            remainingDistance: z
              .object({
                value: z.number().finite().min(-1_000_000).max(10_000_000),
                unit: z.string().trim().min(1).max(24)
              })
              .strict()
              .nullable(),
            due: z
              .object({
                precision: z.literal("month"),
                year: z.number().int().min(2000).max(2200),
                month: z.number().int().min(1).max(12)
              })
              .strict()
              .nullable(),
            sourceTimestamp: z.iso.datetime({ offset: true }).nullable()
          })
          .strict()
      )
      .max(32)
  })
  .strict()
  .superRefine((payload, context) => {
    const seen = new Set<string>();
    payload.items.forEach((item, index) => {
      if (seen.has(item.serviceTypeCode)) {
        context.addIssue({
          code: "custom",
          message: "CBS service type codes must be unique within an observation.",
          path: ["items", index, "serviceTypeCode"]
        });
      }
      seen.add(item.serviceTypeCode);
    });
  });

export type CanonicalCbsPayload = z.infer<typeof canonicalCbsPayloadSchema>;

type DescriptorDefinition = {
  canonicalUnit: CanonicalUnit | null;
  inferMissingUnit: boolean;
  minimum: number;
  maximum: number;
  valueKind: "numeric" | "status" | "structured";
  liveRequestVerified: boolean;
};

const registry: Readonly<Record<SupportedDescriptor, DescriptorDefinition>> = {
  [BMW_DESCRIPTORS.ODOMETER]: {
    canonicalUnit: "km",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 9_999_999,
    valueKind: "numeric",
    liveRequestVerified: true
  },
  [BMW_DESCRIPTORS.FUEL_LITERS]: {
    canonicalUnit: "litres",
    inferMissingUnit: true,
    minimum: 0,
    maximum: 5_000,
    valueKind: "numeric",
    liveRequestVerified: true
  },
  [BMW_DESCRIPTORS.FUEL_PERCENT]: {
    canonicalUnit: "percent",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 100,
    valueKind: "numeric",
    liveRequestVerified: true
  },
  [BMW_DESCRIPTORS.REMAINING_RANGE]: {
    canonicalUnit: "km",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 10_000,
    valueKind: "numeric",
    liveRequestVerified: true
  },
  [BMW_DESCRIPTORS.BATTERY_VOLTAGE]: {
    canonicalUnit: "volts",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 1_000,
    valueKind: "numeric",
    liveRequestVerified: true
  },
  [BMW_DESCRIPTORS.BATTERY_STATE_OF_CHARGE]: {
    canonicalUnit: "percent",
    inferMissingUnit: false,
    minimum: 0,
    maximum: 100,
    valueKind: "numeric",
    liveRequestVerified: true
  },
  [BMW_DESCRIPTORS.NEXT_SERVICE_DISTANCE]: {
    canonicalUnit: null,
    inferMissingUnit: false,
    minimum: -1_000_000,
    maximum: 1_000_000,
    valueKind: "numeric",
    liveRequestVerified: true
  },
  [BMW_DESCRIPTORS.BATTERY_REPLACEMENT_DEMAND]: {
    canonicalUnit: null,
    inferMissingUnit: false,
    minimum: 0,
    maximum: 0,
    valueKind: "status",
    liveRequestVerified: false
  },
  [BMW_DESCRIPTORS.CONDITION_BASED_SERVICES]: {
    canonicalUnit: null,
    inferMissingUnit: false,
    minimum: 0,
    maximum: 0,
    valueKind: "structured",
    liveRequestVerified: false
  },
  [BMW_DESCRIPTORS.AVERAGE_WEEKLY_DISTANCE_SHORT_TERM]: {
    canonicalUnit: null,
    inferMissingUnit: true,
    minimum: 0,
    maximum: 1_000_000,
    valueKind: "numeric",
    liveRequestVerified: false
  },
  [BMW_DESCRIPTORS.AVERAGE_WEEKLY_DISTANCE_LONG_TERM]: {
    canonicalUnit: null,
    inferMissingUnit: true,
    minimum: 0,
    maximum: 1_000_000,
    valueKind: "numeric",
    liveRequestVerified: false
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
  measuredAt: string | null;
  providerEnvelopeAt?: string | null;
};

export type NormalizedMeasurement = {
  descriptor: SupportedDescriptor;
  measuredAt: Date | null;
  observedAt: Date;
  providerEnvelopeAt: Date | null;
  normalizedValue: number | null;
  normalizedStatusCode: string | null;
  structuredValue: CanonicalCbsPayload | null;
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
  const available = value.availability === "available";
  const unitSemantics =
    value.canonicalUnit ?? value.originalUnit?.trim().toLowerCase() ?? "no-unit";
  return createHash("sha256")
    .update(
      [
        value.descriptor,
        value.measuredAt
          ? `source:${value.measuredAt.toISOString()}`
          : `observation:${value.observedAt.toISOString()}`,
        value.availability,
        value.normalizedValue === null ? "null" : String(value.normalizedValue),
        value.normalizedStatusCode ?? "no-status",
        value.structuredValue ? JSON.stringify(value.structuredValue) : "no-structure",
        unitSemantics,
        available ? "valid" : (value.reason ?? "no-reason"),
        available ? "canonical-value" : (value.originalValue ?? "no-original-value")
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
  const observedAt = measuredAt ?? envelopeAt ?? receivedAt;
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

  const base = {
    descriptor: input.descriptor,
    measuredAt,
    observedAt,
    providerEnvelopeAt: envelopeAt,
    normalizedValue: null,
    normalizedStatusCode: null,
    structuredValue: null,
    canonicalUnit: definition.canonicalUnit,
    originalValue,
    originalUnit
  } satisfies Omit<NormalizedMeasurement, "availability" | "reason" | "dedupKey">;

  let result: Omit<NormalizedMeasurement, "dedupKey">;
  if (input.measuredAt !== null && !measuredAt) {
    result = {
      ...base,
      availability: "quarantined",
      reason: "invalid_measurement_timestamp"
    };
  } else if (measuredAt && measuredAt.getTime() > receivedAt.getTime() + 5 * 60_000) {
    result = {
      ...base,
      availability: "quarantined",
      reason: "future_measurement_timestamp"
    };
  } else if (!supportedValueType) {
    if (definition.valueKind === "structured") {
      const structured = canonicalCbsPayloadSchema.safeParse(input.value);
      result = structured.success
        ? {
            ...base,
            structuredValue: structured.data,
            availability: measuredAt ? "available" : "quarantined",
            reason: measuredAt ? null : "missing_measurement_timestamp"
          }
        : {
            ...base,
            availability: "quarantined",
            reason: "unsupported_structured_provider_shape"
          };
      return { ...result, dedupKey: dedupKey(result) };
    }
    result = {
      ...base,
      availability: "quarantined",
      reason: "unsupported_value_type"
    };
  } else if (typeof input.value === "string" && input.value !== "" && input.value.trim() === "") {
    result = {
      ...base,
      availability: "quarantined",
      reason: "malformed_numeric_value"
    };
  } else if (input.value === null || input.value === undefined || input.value === "") {
    result = {
      ...base,
      availability: "unavailable",
      reason: "provider_value_unavailable"
    };
  } else if (!measuredAt) {
    result = {
      ...base,
      availability: "quarantined",
      reason: "missing_measurement_timestamp"
    };
  } else if (definition.valueKind === "status") {
    const statusCode = String(input.value).trim();
    result = {
      ...base,
      normalizedStatusCode: originalUnit === null && statusCode.length <= 64 ? statusCode : null,
      availability:
        originalUnit === null && statusCode.length > 0 && statusCode.length <= 64
          ? "available"
          : "quarantined",
      reason:
        originalUnit !== null
          ? "unsupported_unit"
          : statusCode.length === 0 || statusCode.length > 64
            ? "invalid_status_code"
            : null
    };
  } else if (definition.valueKind === "structured") {
    result = {
      ...base,
      availability: "quarantined",
      reason: "unsupported_structured_provider_shape"
    };
  } else {
    const numericText = typeof input.value === "string" ? input.value.trim() : null;
    const numericValue =
      typeof input.value === "number"
        ? input.value
        : numericText && /^[+-]?\d+(?:\.\d+)?$/.test(numericText)
          ? Number(numericText)
          : Number.NaN;
    const normalizedUnit = originalUnit?.toLowerCase() ?? null;
    const unitValid =
      definition.canonicalUnit === null
        ? definition.inferMissingUnit || originalUnit === null
        : normalizedUnit === null
          ? definition.inferMissingUnit
          : unitAliases[definition.canonicalUnit].has(normalizedUnit);
    const valueValid =
      Number.isFinite(numericValue) &&
      numericValue >= definition.minimum &&
      numericValue <= definition.maximum;
    result = {
      ...base,
      normalizedValue: unitValid && valueValid ? numericValue : null,
      availability: unitValid && valueValid ? "available" : "quarantined",
      reason: !valueValid ? "invalid_or_implausible_value" : !unitValid ? "unsupported_unit" : null
    };
  }
  return { ...result, dedupKey: dedupKey(result) };
}

export function liveDescriptorAllowlist(): readonly SupportedDescriptor[] {
  return (Object.entries(registry) as Array<[SupportedDescriptor, DescriptorDefinition]>)
    .filter(([, definition]) => definition.liveRequestVerified)
    .map(([descriptor]) => descriptor);
}

export function supportedDescriptorAllowlist(): readonly SupportedDescriptor[] {
  return Object.keys(registry) as SupportedDescriptor[];
}

export function batteryReplacementMeaning(code: string): "unknown" {
  void code;
  // BMW's public personal documentation confirms the descriptor but does not publish a verified
  // status-code mapping. Preserve the code and fail closed until the catalogue is owner-verified.
  return "unknown";
}
