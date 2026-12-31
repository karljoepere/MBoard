import type { OverviewVehicleModel } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import {
  connectionHealthLabel,
  connectionStatusLine,
  heroModeLabel,
  fuelCardPresentation,
  hasAnyTelemetryValue,
  presentField,
  primaryGridClassName,
  batteryCardPresentation,
  shouldAutoRefresh,
  sourceAgeText,
  stampedDetail,
  telemetryProvenanceLabel,
  vehicleMetaLine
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
    // M6 follow-up: the source and the age share one line, the age in brackets; no " · ".
    expect(presentation.lines.map((line) => line.text)).toEqual(["BMW (2 h ago)"]);
    expect(presentation.lines[0]?.stamp).toEqual(presentation.stamp);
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

  it("labels only mock vehicles in the hero (M12c: no Personal CarData or Manual chip)", () => {
    expect(heroModeLabel("mock")).toBe("Synthetic mock");
    expect(heroModeLabel("personal")).toBeNull();
    expect(heroModeLabel("manual")).toBeNull();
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
    bmwData: { receivesData: true, hadLink: true },
    odometer: null,
    connection:
      connection === null
        ? null
        : {
            providerMode: "personal",
            lastDataReceivedAt: measuredAt,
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
/** Days after the times above, so the status line shows their dates (M12c "today" rule). */
const lineNow = new Date("2026-12-10T12:00:00Z");
const receivedAt = new Date("2026-11-28T11:45:00Z");

describe("subtitle, vehicle metadata and connection health text", () => {
  it("puts the known model metadata on one dotted line (M6 follow-up)", () => {
    expect(vehicleMetaLine({ chassis: "F87", modelYear: 2020, engine: "S55" })).toBe(
      "F87 · 2020 · S55"
    );
    expect(vehicleMetaLine({ chassis: "F87", modelYear: null, engine: "S55" })).toBe("F87 · S55");
    expect(vehicleMetaLine({ chassis: " ", modelYear: 2020, engine: null })).toBe("2020");
    expect(vehicleMetaLine({ chassis: null, modelYear: null, engine: null })).toBeNull();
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

  it("combines health and when data last arrived in one line", () => {
    const model = vehicleModel();
    expect(connectionStatusLine(model, lineNow)).toBe(
      "Live · last data received 28 Nov 2026, 14:09"
    );
    expect(
      connectionStatusLine(vehicleModel({ connection: { lastDataReceivedAt: null } }), lineNow)
    ).toBe("Live · no data received yet");
    expect(
      connectionStatusLine(
        vehicleModel({ mode: "mock", health: "connected_not_streaming" }),
        lineNow
      )
    ).toBe("Synthetic mock · snapshots only · last data received 28 Nov 2026, 14:09");
    expect(connectionStatusLine(vehicleModel({ health: "connected_not_streaming" }), lineNow)).toBe(
      "Connected · not streaming · last data received 28 Nov 2026, 14:09"
    );
    expect(connectionStatusLine(vehicleModel({ health: "action_needed" }), lineNow)).toBe(
      "Action needed · check BMW CarData in Settings · last data received 28 Nov 2026, 14:09"
    );
    expect(connectionStatusLine(vehicleModel({ connection: null }), lineNow)).toBeNull();
    // The REST time is gone from the line: it names only when data arrived.
    expect(connectionStatusLine(model, lineNow)).not.toMatch(/sync/);
  });

  it("says today and yesterday in Tallinn for every time in the line (M12c)", () => {
    const evening = new Date("2026-11-28T18:00:00Z"); // 20:00 in Tallinn
    expect(connectionStatusLine(vehicleModel(), evening)).toBe(
      "Live · last data received today, 14:09"
    );
    const nextDay = new Date("2026-11-29T08:00:00Z");
    expect(connectionStatusLine(vehicleModel(), nextDay)).toBe(
      "Live · last data received yesterday, 14:09"
    );
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: {
            lastDataReceivedAt: receivedAt,
            historicalSince: disconnectedAt,
            inactiveReason: "connection_disconnected"
          }
        }),
        nextDay
      )
    ).toBe(
      "Disconnected yesterday, 14:56 · last data received yesterday, 13:45 · showing last received values"
    );
    // Two days later both are dates again.
    expect(connectionStatusLine(vehicleModel(), new Date("2026-11-30T08:00:00Z"))).toBe(
      "Live · last data received 28 Nov 2026, 14:09"
    );
  });

  it("states a disconnect once, with its time, the last data and the retained values", () => {
    const line = connectionStatusLine(
      vehicleModel({
        health: "disconnected",
        connection: {
          lastDataReceivedAt: receivedAt,
          historicalSince: disconnectedAt,
          inactiveReason: "connection_disconnected"
        }
      }),
      lineNow
    );
    expect(line).toBe(
      "Disconnected 28 Nov 2026, 14:56 · last data received 28 Nov 2026, 13:45 · showing last received values"
    );
    expect(line?.match(/Disconnected/g)).toHaveLength(1);
  });

  it("says once that nothing arrived, and claims no values it doesn't show", () => {
    const noValues = {
      fuelLitres: { state: "no_data" },
      fuelPercentage: { kind: "none" },
      rangeKm: { state: "no_data" },
      batteryVoltage: { state: "unavailable", observedAt: measuredAt, provenance: "bmw" },
      batteryStateOfCharge: { state: "no_data" },
      batteryCondition: { state: "no_data" }
    } as const;
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: {
            lastDataReceivedAt: null,
            historicalSince: null,
            inactiveReason: "connection_disconnected"
          },
          telemetry: noValues
        }),
        lineNow
      )
    ).toBe("Disconnected · no data received yet");
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: {
            lastDataReceivedAt: null,
            historicalSince: disconnectedAt,
            inactiveReason: "connection_disconnected"
          },
          telemetry: noValues
        }),
        lineNow
      )
    ).toBe("Disconnected 28 Nov 2026, 14:56 · no data received yet");
    // Data arrived (for example the odometer) but none of these fields has a value.
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: {
            historicalSince: disconnectedAt,
            inactiveReason: "connection_disconnected"
          },
          telemetry: noValues
        }),
        lineNow
      )
    ).toBe("Disconnected 28 Nov 2026, 14:56 · last data received 28 Nov 2026, 14:09");
  });

  it("labels an inactive link accurately instead of calling it disconnected", () => {
    const line = connectionStatusLine(
      vehicleModel({
        health: "disconnected",
        connection: {
          lastDataReceivedAt: receivedAt,
          historicalSince: disconnectedAt,
          inactiveReason: "link_inactive"
        }
      }),
      lineNow
    );
    expect(line).toBe(
      "BMW link inactive since 28 Nov 2026, 14:56 · last data received 28 Nov 2026, 13:45 · showing last received values"
    );
    expect(line).not.toMatch(/Disconnected/);
    expect(
      connectionStatusLine(
        vehicleModel({
          health: "disconnected",
          connection: { historicalSince: null, inactiveReason: "link_inactive" }
        }),
        lineNow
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
        }),
        lineNow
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
    expect(estimated.lines.map((line) => line.text)).toEqual(["BMW (2 h ago)"]);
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
      "BMW (2 h ago)",
      "Percentage (5 h ago)",
      "Range (5 h ago)"
    ]);
    // The exact time moves to the <time> stamp (tooltip and screen-reader text).
    expect(card.lines[1]?.stamp).toMatchObject({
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
    expect(percentOnly.lines.map((line) => line.text)).toEqual(["BMW (5 h ago)"]);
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
    expect(presentation.lines.map((line) => line.text)).toEqual(["BMW (21 Nov 2026)"]);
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
      "Synthetic mock reported no value (6 d ago)"
    ]);
    expect(unavailable.accessibleDetail).toBe(
      "Synthetic mock reported no value, 6 d ago, at 21 Nov 2026, 09:30 Tallinn time"
    );
    expect(
      stampedDetail("Manual", "reading", weekOld, new Date("2026-12-30T00:00:00Z")).lines.map(
        (line) => line.text
      )
    ).toEqual(["Manual (21 Nov 2026)"]);
  });

  it("formats the source with its age in brackets and keeps the stamp inside the line", () => {
    expect(sourceAgeText("Manual", "3 d ago")).toBe("Manual (3 d ago)");
    const detail = stampedDetail("Manual", "reading", measuredAt, now);
    const [line] = detail.lines;
    expect(line?.text).toBe("Manual (2 h ago)");
    // The <time> element replaces exactly the stamp text inside the brackets.
    expect(line?.text.lastIndexOf(line.stamp?.text ?? "?")).toBe("Manual (".length);
    expect(detail.accessibleDetail).toBe(
      "Manual reading, 2 h ago, at 28 Nov 2026, 14:09 Tallinn time"
    );
    expect(stampedDetail("BMW", "measurement", new Date("invalid"), now).lines).toEqual([
      { text: "BMW (Invalid time)" }
    ]);
  });
});

describe("12 V battery primary card (M6 follow-up)", () => {
  const voltage = {
    state: "available",
    value: 12.47,
    unit: "volts",
    measuredAt,
    provenance: "bmw"
  } as const;
  const none = {
    batteryVoltage: { state: "no_data" },
    batteryStateOfCharge: { state: "no_data" },
    batteryCondition: { state: "no_data" }
  } as const;

  it("is omitted when no battery value exists, so manual vehicles never get it", () => {
    expect(batteryCardPresentation(none, now)).toBeNull();
    expect(
      batteryCardPresentation(
        {
          ...none,
          batteryVoltage: { state: "unavailable", observedAt: measuredAt, provenance: "bmw" }
        },
        now
      )
    ).toBeNull();
    expect(
      batteryCardPresentation({ ...none, batteryVoltage: { state: "not_applicable" } }, now)
    ).toBeNull();
  });

  it("shows only the values that exist, each age once, with the exact times for screen readers", () => {
    const card = batteryCardPresentation(
      {
        batteryVoltage: voltage,
        batteryStateOfCharge: {
          state: "available",
          value: 81.5,
          unit: "percent",
          measuredAt: new Date("2026-11-28T09:09:31Z"),
          provenance: "bmw"
        },
        batteryCondition: { state: "no_data" }
      },
      now
    );
    expect(card?.value).toBe("12.47 V");
    expect(card?.sublines).toEqual(["81.5 % state of charge"]);
    expect(card?.lines.map((line) => line.text)).toEqual([
      "BMW (2 h ago)",
      "State of charge (5 h ago)"
    ]);
    expect(card?.accessibleDetail).toContain(
      "Voltage 12.47 V, BMW measurement, 2 h ago, at 28 Nov 2026, 14:09 Tallinn time"
    );
    expect(card?.accessibleDetail).toContain("at 28 Nov 2026, 11:09 Tallinn time");
    const sameAge = batteryCardPresentation(
      {
        ...none,
        batteryVoltage: voltage,
        batteryCondition: {
          state: "available",
          value: "3",
          unit: null,
          measuredAt,
          provenance: "bmw"
        }
      },
      now
    );
    expect(sameAge?.lines.map((line) => line.text)).toEqual(["BMW (2 h ago)"]);
    expect(sameAge?.sublines).toEqual(["Condition code 3 (unmapped)"]);
    expect(sameAge?.accessibleDetail).toContain("no verified status mapping");
  });

  it("uses the state of charge as the main value without a voltage", () => {
    const card = batteryCardPresentation(
      {
        ...none,
        batteryStateOfCharge: {
          state: "available",
          value: 64,
          unit: "percent",
          measuredAt,
          provenance: "mock"
        }
      },
      now
    );
    expect(card?.value).toBe("64 %");
    expect(card?.sublines).toEqual([]);
    expect(card?.lines.map((line) => line.text)).toEqual(["Synthetic mock (2 h ago)"]);
  });
});

describe("Overview primary grid (M6 follow-up)", () => {
  it("is one column on phones, 2 × 2 from 768 px and four across from 1280 px", () => {
    expect(primaryGridClassName(4)).toBe("grid gap-2 md:grid-cols-2 xl:grid-cols-4");
    expect(primaryGridClassName(3)).toBe("grid gap-2 md:grid-cols-2 xl:grid-cols-3");
    // Manual vehicles: Odometer and Current tire setup.
    expect(primaryGridClassName(2)).toBe("grid gap-2 md:grid-cols-2");
    for (const count of [2, 3, 4])
      expect(primaryGridClassName(count)).not.toMatch(/(^| )grid-cols/);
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
        }),
        lineNow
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
