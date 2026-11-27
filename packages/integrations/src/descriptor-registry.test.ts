import { describe, expect, it } from "vitest";

import {
  BMW_DESCRIPTORS,
  batteryReplacementMeaning,
  liveDescriptorAllowlist,
  normalizeMeasurement,
  supportedDescriptorAllowlist
} from "./descriptor-registry";

describe("BMW descriptor normalization", () => {
  it("normalizes REST strings and MQTT numeric values before deduplication", () => {
    const rest = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.ODOMETER,
      measuredAt: "2026-11-26T10:00:00Z",
      unit: "KILOMETER",
      value: "64000"
    });
    const mqtt = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.ODOMETER,
      measuredAt: "2026-11-26T10:00:00.000Z",
      unit: "km",
      value: 64_000
    });
    expect(rest?.normalizedValue).toBe(64_000);
    expect(rest?.canonicalUnit).toBe("km");
    expect(mqtt?.dedupKey).toBe(rest?.dedupKey);
  });

  it("ignores receipt and envelope time for timestamped canonical identity", () => {
    const rest = normalizeMeasurement(
      {
        descriptor: BMW_DESCRIPTORS.FUEL_LITERS,
        measuredAt: "2026-11-26T10:00:00Z",
        providerEnvelopeAt: "2026-11-26T10:00:01Z",
        unit: "litres",
        value: "31.0"
      },
      new Date("2026-11-26T10:00:02Z")
    );
    const mqtt = normalizeMeasurement(
      {
        descriptor: BMW_DESCRIPTORS.FUEL_LITERS,
        measuredAt: "2026-11-26T10:00:00.000Z",
        providerEnvelopeAt: "2026-11-26T10:00:10Z",
        unit: "L",
        value: 31
      },
      new Date("2026-11-26T10:00:30Z")
    );
    const unavailable = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.FUEL_LITERS,
      measuredAt: "2026-11-26T10:00:00Z",
      unit: "l",
      value: null
    });
    expect(rest?.dedupKey).toBe(mqtt?.dedupKey);
    expect(unavailable?.dedupKey).not.toBe(rest?.dedupKey);
  });

  it("keeps null unavailable and does not infer unconfirmed CBS units", () => {
    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.FUEL_PERCENT,
        measuredAt: "2026-11-26T10:00:00Z",
        unit: "%",
        value: null
      })?.availability
    ).toBe("unavailable");
    const cbs = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.NEXT_SERVICE_DISTANCE,
      measuredAt: "2026-11-26T10:00:00Z",
      unit: null,
      value: "16000"
    });
    expect(cbs).toMatchObject({ availability: "available", canonicalUnit: null });
  });

  it("keeps timestamp-less unavailability separate from observation time", () => {
    const receivedAt = new Date("2026-11-26T10:05:00Z");
    const unavailable = normalizeMeasurement(
      {
        descriptor: BMW_DESCRIPTORS.FUEL_PERCENT,
        measuredAt: null,
        providerEnvelopeAt: "2026-11-26T10:04:59Z",
        unit: "%",
        value: null
      },
      receivedAt
    );
    expect(unavailable).toMatchObject({
      availability: "unavailable",
      measuredAt: null,
      observedAt: new Date("2026-11-26T10:04:59Z"),
      normalizedValue: null
    });
    expect(unavailable?.measuredAt?.getTime()).not.toBe(0);
    expect(
      normalizeMeasurement(
        {
          descriptor: BMW_DESCRIPTORS.FUEL_PERCENT,
          measuredAt: null,
          unit: "%",
          value: "52"
        },
        receivedAt
      )
    ).toMatchObject({ availability: "quarantined", reason: "missing_measurement_timestamp" });
  });

  it("rejects unknown, malformed, unsupported-unit, and implausible measurements", () => {
    expect(
      normalizeMeasurement({
        descriptor: "vehicle.location.latitude",
        measuredAt: "2026-11-26T10:00:00Z",
        unit: "degrees",
        value: 1
      })
    ).toBeNull();
    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.BATTERY_VOLTAGE,
        measuredAt: "not-a-date",
        unit: "V",
        value: 12.4
      })?.availability
    ).toBe("quarantined");
    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.REMAINING_RANGE,
        measuredAt: "2026-11-26T10:00:00Z",
        unit: null,
        value: 250
      })
    ).toMatchObject({ availability: "quarantined", reason: "unsupported_unit" });
    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.BATTERY_VOLTAGE,
        measuredAt: "2026-11-26T10:00:00Z",
        unit: "V",
        value: 5_000
      })?.availability
    ).toBe("quarantined");
    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.ODOMETER,
        measuredAt: "2026-11-26T10:00:00Z",
        unit: "km",
        value: { arbitrary: "provider payload" }
      })
    ).toMatchObject({
      availability: "quarantined",
      originalValue: null,
      reason: "unsupported_value_type"
    });
  });

  it("quarantines future timestamps and keeps blank numeric text unavailable", () => {
    expect(
      normalizeMeasurement(
        {
          descriptor: BMW_DESCRIPTORS.ODOMETER,
          measuredAt: "2026-11-26T10:06:00Z",
          unit: "km",
          value: 64_000
        },
        new Date("2026-11-26T10:00:00Z")
      )
    ).toMatchObject({ availability: "quarantined", reason: "future_measurement_timestamp" });
    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.ODOMETER,
        measuredAt: "2026-11-26T10:00:00Z",
        unit: "km",
        value: "   "
      })
    ).toMatchObject({
      availability: "quarantined",
      normalizedValue: null,
      reason: "malformed_numeric_value"
    });
    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.ODOMETER,
        measuredAt: "2026-11-26T10:00:00Z",
        unit: "km",
        value: "0x100"
      })
    ).toMatchObject({ availability: "quarantined", reason: "invalid_or_implausible_value" });
  });

  it("keeps candidate descriptors typed but outside the verified live request allowlist", () => {
    expect(supportedDescriptorAllowlist()).toHaveLength(11);
    expect(liveDescriptorAllowlist()).toHaveLength(7);
    expect(liveDescriptorAllowlist()).not.toContain(BMW_DESCRIPTORS.CONDITION_BASED_SERVICES);

    const battery = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.BATTERY_REPLACEMENT_DEMAND,
      measuredAt: "2026-11-26T10:00:00Z",
      unit: null,
      value: "200"
    });
    expect(battery).toMatchObject({
      availability: "available",
      normalizedValue: null,
      normalizedStatusCode: "200"
    });
    expect(batteryReplacementMeaning("200")).toBe("unknown");
    expect(batteryReplacementMeaning("future-provider-code")).toBe("unknown");

    const shortTerm = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.AVERAGE_WEEKLY_DISTANCE_SHORT_TERM,
      measuredAt: "2026-11-26T10:00:00Z",
      unit: "provider-unit-not-yet-verified",
      value: "125.5"
    });
    const longTerm = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.AVERAGE_WEEKLY_DISTANCE_LONG_TERM,
      measuredAt: "2026-11-25T10:00:00Z",
      unit: "provider-unit-not-yet-verified",
      value: 125.5
    });
    expect(shortTerm).toMatchObject({ availability: "available", normalizedValue: 125.5 });
    expect(longTerm).toMatchObject({ availability: "available", normalizedValue: 125.5 });
    expect(shortTerm?.descriptor).not.toBe(longTerm?.descriptor);
  });

  it("validates bounded canonical CBS observations without inventing date precision", () => {
    const cbs = normalizeMeasurement({
      descriptor: BMW_DESCRIPTORS.CONDITION_BASED_SERVICES,
      measuredAt: "2026-11-26T10:00:00Z",
      unit: null,
      value: {
        schemaVersion: 1,
        items: [
          {
            serviceTypeCode: "engine_oil",
            statusCode: "provider-status",
            remainingDistance: { value: 14_000, unit: "km" },
            due: { precision: "month", year: 2027, month: 6 },
            sourceTimestamp: "2026-11-23T11:46:57.788Z"
          },
          {
            serviceTypeCode: "brake_fluid",
            statusCode: null,
            remainingDistance: null,
            due: { precision: "month", year: 2028, month: 2 },
            sourceTimestamp: null
          }
        ]
      }
    });
    expect(cbs).toMatchObject({ availability: "available", normalizedValue: null });
    expect(cbs?.structuredValue?.items[1]?.remainingDistance).toBeNull();
    expect(cbs?.structuredValue?.items[0]?.due).toEqual({
      precision: "month",
      year: 2027,
      month: 6
    });

    expect(
      normalizeMeasurement({
        descriptor: BMW_DESCRIPTORS.CONDITION_BASED_SERVICES,
        measuredAt: "2026-11-26T10:00:00Z",
        unit: null,
        value: {
          schemaVersion: 1,
          items: [
            {
              serviceTypeCode: "engine_oil",
              statusCode: "status",
              remainingDistance: { value: 1, unit: "km", arbitrary: "rejected" },
              due: null,
              sourceTimestamp: null
            }
          ]
        }
      })
    ).toMatchObject({
      availability: "quarantined",
      reason: "unsupported_structured_provider_shape"
    });
  });
});
