import type { OverviewVehicleModel } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import {
  connectionHealthLabel,
  connectionStatusLine,
  fuelCardPresentation,
  hasAnyTelemetryValue,
  modeBadgeLabel,
  overviewSubtitle,
  presentField,
  shouldAutoRefresh,
  stampedDetail,
  telemetryProvenanceLabel
} from "./overview-presentation";

const now = new Date("2026-11-28T14:09:31Z");
const measuredAt = new Date("2026-11-28T12:09:31Z");

describe("provenance labels", () => {
  it("labels BMW telemetry generically and mock values as synthetic", () => {
    expect(telemetryProvenanceLabel("bmw")).toBe("BMW");
    expect(telemetryProvenanceLabel("mock")).toBe("Synthetic mock");
    const presentation = presentField(
      { state: "available", value: 13, unit: "litres", measuredAt, provenance: "bmw" },
      String,
      now
    );
    // M5d: the visible age is relative only; the exact time is the <time> tooltip and in the
    // screen-reader text.
    // M6: no " · " separator; the source and the age are separate lines.
    expect(presentation.lines.map((line) => line.text)).toEqual(["BMW", "2 h ago"]);
    expect(presentation.lines[1]?.stamp).toEqual(presentation.stamp);
    expect(JSON.stringify(presentation.lines)).not.toMatch(/REST|MQTT| · /);
    expect(presentation.stamp).toEqual({
      dateTime: "2026-11-28T12:09:31.000Z",
      text: "2 h ago",
      exact: "28 Nov 2026, 14:09",
      relative: true
    });
    expect(presentation.accessibleDetail).toBe(
      "BMW measurement, 2 h ago, at 28 Nov 2026, 14:09 Tallinn time"
    );
  });

  it("names the hero mode badges", () => {
    expect(modeBadgeLabel("manual")).toBe("Manual");
    expect(modeBadgeLabel("mock")).toBe("Synthetic mock");
    expect(modeBadgeLabel("personal")).toBe("Personal CarData");
  });
});

function vehicleModel(
  overrides: Partial<Omit<OverviewVehicleModel, "connection">> & {
    connection?: Partial<NonNullable<OverviewVehicleModel["connection"]>> | null;
  } = {}
): OverviewVehicleModel {
  const { connection, ...rest } = overrides;
  return {
    kind: "vehicle",
    vehicle: {
      id: "vehicle-a",
      model: "Synthetic M2",
      chassis: null,
      modelYear: null,
      engine: null
    },
    mode: "personal",
    health: "live",
    odometer: null,
    connection:
      connection === null
        ? null
        : {
            providerMode: "personal",
            lastSuccessfulSyncAt: measuredAt,
            historicalSince: null,
            inactiveReason: null,
            ...connection
          },
    telemetry: {
      fuelLitres: { state: "available", value: 13, unit: "litres", measuredAt, provenance: "bmw" },
      fuelPercentage: { kind: "none" },
      rangeKm: { state: "no_data" },
      batteryVoltage: { state: "no_data" },
      batteryStateOfCharge: { state: "no_data" },
      batteryCondition: { state: "no_data" }
    },
    ...rest
  };
}

const disconnectedAt = new Date("2026-11-28T12:56:00Z");
const syncedAt = new Date("2026-11-28T11:45:00Z");

describe("subtitle and connection health text", () => {
  it("does not mention manual measurements or repeat the disconnect in subtitles", () => {
    const personal = overviewSubtitle({ mode: "personal", health: "live" });
    expect(personal).not.toMatch(/manual/i);
    expect(overviewSubtitle({ mode: "manual", health: "none" })).toMatch(/odometer/);
    const disconnectedPersonal = overviewSubtitle({ mode: "personal", health: "disconnected" });
    expect(disconnectedPersonal).toBe("BMW measurements and the canonical odometer reading.");
    expect(disconnectedPersonal).not.toMatch(/disconnect|historical/i);
  });

  it("keeps the not-BMW-data warning on every mock subtitle", () => {
    for (const health of ["connected_not_streaming", "action_needed", "disconnected"] as const) {
      const subtitle = overviewSubtitle({ mode: "mock", health });
      expect(subtitle).toBe("Synthetic mock measurements for development. These are not BMW data.");
      expect(subtitle).not.toMatch(/disconnect/i);
    }
  });

  it("labels mock health distinctly and never as live BMW data", () => {
    expect(connectionHealthLabel("connected_not_streaming", "mock")).toBe(
      "Synthetic mock · snapshots only"
    );
    expect(connectionHealthLabel("connected_not_streaming", "personal")).toBe(
      "Connected · not streaming"
    );
    expect(connectionHealthLabel("live", "personal")).toBe("Live");
    expect(connectionHealthLabel("disconnected", "mock")).toBe("Disconnected");
  });

  it("combines health and last successful sync in one line", () => {
    const model = vehicleModel();
    expect(connectionStatusLine(model)).toBe("Live · last successful sync 28 Nov 2026, 14:09");
    expect(connectionStatusLine(vehicleModel({ connection: { lastSuccessfulSyncAt: null } }))).toBe(
      "Live · no successful sync recorded"
    );
    expect(
      connectionStatusLine(vehicleModel({ mode: "mock", health: "connected_not_streaming" }))
    ).toBe("Synthetic mock · snapshots only · last successful sync 28 Nov 2026, 14:09");
    expect(connectionStatusLine(vehicleModel({ connection: null }))).toBeNull();
  });

  it("states a disconnect once, with its time, the last sync and the retained values", () => {
    const line = connectionStatusLine(
      vehicleModel({
        health: "disconnected",
        connection: {
          lastSuccessfulSyncAt: syncedAt,
          historicalSince: disconnectedAt,
          inactiveReason: "connection_disconnected"
        }
      })
    );
    expect(line).toBe(
      "Disconnected 28 Nov 2026, 14:56 · last successful sync 28 Nov 2026, 13:45 · showing last received values"
    );
    expect(line?.match(/Disconnected/g)).toHaveLength(1);
  });

  it("falls back sensibly when the disconnect or sync time is unknown or nothing was received", () => {
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: {
            lastSuccessfulSyncAt: null,
            historicalSince: null,
            inactiveReason: "connection_disconnected"
          }
        })
      )
    ).toBe("Disconnected · no successful sync recorded · showing last received values");
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: {
            historicalSince: disconnectedAt,
            inactiveReason: "connection_disconnected"
          },
          telemetry: {
            fuelLitres: { state: "no_data" },
            fuelPercentage: { kind: "none" },
            rangeKm: { state: "no_data" },
            batteryVoltage: { state: "unavailable", observedAt: measuredAt, provenance: "bmw" },
            batteryStateOfCharge: { state: "no_data" },
            batteryCondition: { state: "no_data" }
          }
        })
      )
    ).toBe(
      "Disconnected 28 Nov 2026, 14:56 · last successful sync 28 Nov 2026, 14:09 · no values were received"
    );
  });

  it("labels an inactive link accurately instead of calling it disconnected", () => {
    const line = connectionStatusLine(
      vehicleModel({
        health: "disconnected",
        connection: {
          lastSuccessfulSyncAt: syncedAt,
          historicalSince: disconnectedAt,
          inactiveReason: "link_inactive"
        }
      })
    );
    expect(line).toBe(
      "BMW link inactive since 28 Nov 2026, 14:56 · last successful sync 28 Nov 2026, 13:45 · showing last received values"
    );
    expect(line).not.toMatch(/Disconnected/);
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: { historicalSince: null, inactiveReason: "link_inactive" }
        })
      )
    ).toMatch(/^BMW link inactive · /);
    expect(
      connectionStatusLine(
        vehicleModel({
          mode: "mock",
          health: "disconnected",
          connection: {
            providerMode: "mock",
            historicalSince: disconnectedAt,
            inactiveReason: "link_inactive"
          }
        })
      )
    ).toMatch(/^Synthetic mock link inactive since 28 Nov 2026, 14:56 · /);
  });

  it("auto-refreshes only live or connected-not-streaming health", () => {
    expect(shouldAutoRefresh("live")).toBe(true);
    expect(shouldAutoRefresh("connected_not_streaming")).toBe(true);
    expect(shouldAutoRefresh("action_needed")).toBe(false);
    expect(shouldAutoRefresh("disconnected")).toBe(false);
    expect(shouldAutoRefresh("none")).toBe(false);
  });
});

describe("field and fuel percentage presentation", () => {
  it("never renders unknown states as zero", () => {
    for (const field of [
      { state: "no_data" },
      { state: "unavailable", observedAt: measuredAt, provenance: "bmw" },
      { state: "under_review", measuredAt, provenance: "bmw" },
      { state: "invalid", observedAt: measuredAt, provenance: "bmw" },
      { state: "not_applicable" }
    ] as const) {
      const presentation = presentField(field, (value: number) => `${value} L`, now);
      expect(presentation.hasValue).toBe(false);
      expect(presentation.value).not.toMatch(/\d/);
    }
  });

  it("merges fuel, its percentage and range into one Fuel card without separators (M6)", () => {
    const litres = {
      state: "available",
      value: 27,
      unit: "litres",
      measuredAt,
      provenance: "bmw"
    } as const;
    const range = {
      state: "available",
      value: 226,
      unit: "km",
      measuredAt,
      provenance: "bmw"
    } as const;
    const estimated = fuelCardPresentation(
      { fuelLitres: litres, fuelPercentage: { kind: "estimated", percent: 52 }, rangeKm: range },
      now
    );
    expect(estimated.value).toBe("27 L (≈ 52 %)");
    expect(estimated.rangeLine).toBe("226 km range");
    expect(estimated.lines.map((line) => line.text)).toEqual(["BMW", "2 h ago"]);
    // An estimate has no measurement of its own, so it never gains a time.
    expect(estimated.accessibleDetail).toContain("Percentage estimated from tank capacity");
    const reported = fuelCardPresentation(
      {
        fuelLitres: litres,
        fuelPercentage: { kind: "reported", percent: 42, measuredAt, provenance: "bmw" },
        rangeKm: range
      },
      now
    );
    expect(reported.value).toBe("27 L (42 %)");
    expect(reported.accessibleDetail).toContain("Percentage BMW-reported, 2 h ago");
    const mock = fuelCardPresentation(
      {
        fuelLitres: { ...litres, provenance: "mock" },
        fuelPercentage: { kind: "reported", percent: 42, measuredAt, provenance: "mock" },
        rangeKm: { state: "no_data" }
      },
      now
    );
    expect(mock.accessibleDetail).toContain("reported by synthetic mock");
    // Only what is known: no range line and no percentage when there is none.
    expect(mock.rangeLine).toBeNull();
    const plain = fuelCardPresentation(
      { fuelLitres: litres, fuelPercentage: { kind: "none" }, rangeKm: { state: "no_data" } },
      now
    );
    expect(plain.value).toBe("27 L");
    for (const card of [estimated, reported, mock, plain])
      expect(
        [card.value, card.rangeLine, ...card.lines.map((line) => line.text)].join("\n")
      ).not.toContain(" · ");
  });

  it("gives a reported percentage or range its own age line when measured at another time", () => {
    const percentAt = new Date("2026-11-28T09:09:31Z");
    const card = fuelCardPresentation(
      {
        fuelLitres: {
          state: "available",
          value: 13,
          unit: "litres",
          measuredAt,
          provenance: "bmw"
        },
        fuelPercentage: { kind: "reported", percent: 42, measuredAt: percentAt, provenance: "bmw" },
        rangeKm: {
          state: "available",
          value: 101,
          unit: "km",
          measuredAt: percentAt,
          provenance: "bmw"
        }
      },
      now
    );
    expect(card.lines.map((line) => line.text)).toEqual([
      "BMW",
      "2 h ago",
      "Percentage 5 h ago",
      "Range 5 h ago"
    ]);
    // The exact time moves to the <time> stamp (tooltip and screen-reader text).
    expect(card.lines[2]?.stamp).toMatchObject({
      text: "5 h ago",
      exact: "28 Nov 2026, 11:09",
      relative: true
    });
    expect(card.accessibleDetail).toContain(
      "Percentage BMW-reported, 5 h ago, at 28 Nov 2026, 11:09 Tallinn time"
    );
    // Without litres a reported percentage becomes the main value with its own source and age.
    const percentOnly = fuelCardPresentation(
      {
        fuelLitres: { state: "no_data" },
        fuelPercentage: { kind: "reported", percent: 42, measuredAt: percentAt, provenance: "bmw" },
        rangeKm: { state: "no_data" }
      },
      now
    );
    expect(percentOnly.value).toBe("42 %");
    expect(percentOnly.lines.map((line) => line.text)).toEqual(["BMW", "5 h ago"]);
    // Nothing known: the field state, never zero.
    const nothing = fuelCardPresentation(
      {
        fuelLitres: { state: "no_data" },
        fuelPercentage: { kind: "none" },
        rangeKm: { state: "no_data" }
      },
      now
    );
    expect(nothing.value).toBe("No data yet");
    expect(nothing.value).not.toMatch(/\d/);
  });

  it("shows only the date for measurements seven days or older (M5d)", () => {
    const weekOld = new Date("2026-11-21T07:30:00Z");
    const presentation = presentField(
      { state: "available", value: 13, unit: "litres", measuredAt: weekOld, provenance: "bmw" },
      String,
      new Date("2026-11-28T07:30:00Z")
    );
    expect(presentation.lines.map((line) => line.text)).toEqual(["BMW", "21 Nov 2026"]);
    expect(presentation.stamp).toMatchObject({ relative: false, exact: "21 Nov 2026, 09:30" });
    expect(presentation.accessibleDetail).toBe(
      "BMW measurement, at 21 Nov 2026, 09:30 Tallinn time"
    );
    const unavailable = presentField(
      { state: "unavailable", observedAt: weekOld, provenance: "mock" },
      String,
      new Date("2026-11-28T07:29:59Z")
    );
    expect(unavailable.lines.map((line) => line.text)).toEqual([
      "Synthetic mock reported no value",
      "6 d ago"
    ]);
    expect(unavailable.accessibleDetail).toBe(
      "Synthetic mock reported no value, 6 d ago, at 21 Nov 2026, 09:30 Tallinn time"
    );
    expect(
      stampedDetail("Manual", "reading", weekOld, new Date("2026-12-30T00:00:00Z")).lines.map(
        (line) => line.text
      )
    ).toEqual(["Manual", "21 Nov 2026"]);
  });
});

describe("retained telemetry values", () => {
  const empty = {
    fuelLitres: { state: "no_data" },
    fuelPercentage: { kind: "none" },
    rangeKm: { state: "no_data" },
    batteryVoltage: { state: "no_data" },
    batteryStateOfCharge: { state: "no_data" },
    batteryCondition: { state: "no_data" }
  } as const;

  it("counts an available reported fuel percentage as a retained value", () => {
    expect(hasAnyTelemetryValue(vehicleModel({ telemetry: empty }))).toBe(false);
    const withPercent = vehicleModel({
      telemetry: {
        ...empty,
        fuelPercentage: { kind: "reported", percent: 30, measuredAt, provenance: "bmw" }
      }
    });
    expect(hasAnyTelemetryValue(withPercent)).toBe(true);
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: {
            historicalSince: disconnectedAt,
            inactiveReason: "connection_disconnected"
          },
          telemetry: withPercent.telemetry
        })
      )
    ).toMatch(/showing last received values$/);
    // An estimate is derived from litres, not received, so on its own it does not count.
    expect(
      hasAnyTelemetryValue(
        vehicleModel({
          telemetry: { ...empty, fuelPercentage: { kind: "estimated", percent: 20 } }
        })
      )
    ).toBe(false);
  });
});
