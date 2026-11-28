import { OVERVIEW_TELEMETRY_DESCRIPTORS } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import { BMW_DESCRIPTORS, supportedDescriptorAllowlist } from "./descriptor-registry";

describe("domain Overview descriptor contract", () => {
  it("matches the provider registry exactly so the read model cannot drift", () => {
    expect(OVERVIEW_TELEMETRY_DESCRIPTORS).toEqual({
      fuelLitres: BMW_DESCRIPTORS.FUEL_LITERS,
      fuelPercent: BMW_DESCRIPTORS.FUEL_PERCENT,
      rangeKm: BMW_DESCRIPTORS.REMAINING_RANGE,
      batteryVoltage: BMW_DESCRIPTORS.BATTERY_VOLTAGE,
      batteryStateOfCharge: BMW_DESCRIPTORS.BATTERY_STATE_OF_CHARGE,
      batteryCondition: BMW_DESCRIPTORS.BATTERY_REPLACEMENT_DEMAND
    });
    const supported = new Set<string>(supportedDescriptorAllowlist());
    for (const descriptor of Object.values(OVERVIEW_TELEMETRY_DESCRIPTORS))
      expect(supported.has(descriptor)).toBe(true);
  });
});
