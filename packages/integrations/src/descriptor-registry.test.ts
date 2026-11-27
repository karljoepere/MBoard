import { describe, expect, it } from "vitest";

import { BMW_DESCRIPTORS, normalizeMeasurement } from "./descriptor-registry";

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
  });
});
