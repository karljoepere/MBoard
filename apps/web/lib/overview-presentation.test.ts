import type { OverviewVehicleModel } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import {
  connectionHealthLabel,
  connectionStatusLine,
  fuelPercentageLine,
  historicalLabel,
  modeBadgeLabel,
  overviewSubtitle,
  presentField,
  shouldAutoRefresh,
  telemetryProvenanceLabel
} from "./overview-presentation";

const now = new Date("2026-11-28T14:09:31Z");
const measuredAt = new Date("2026-11-28T12:09:31Z");

describe("provenance labels", () => {
  it("labels BMW telemetry generically and mock values as synthetic", () => {
    expect(telemetryProvenanceLabel("bmw")).toBe("BMW");
    expect(telemetryProvenanceLabel("mock")).toBe("Synthetic mock");
    const detail = presentField(
      { state: "available", value: 13, unit: "litres", measuredAt, provenance: "bmw" },
      String,
      now
    ).detail;
    expect(detail).toBe("BMW · 2 h ago · 28 Nov 2026, 14:09");
    expect(detail).not.toMatch(/REST|MQTT/);
  });

  it("names the hero mode badges", () => {
    expect(modeBadgeLabel("manual")).toBe("Manual");
    expect(modeBadgeLabel("mock")).toBe("Synthetic mock");
    expect(modeBadgeLabel("personal")).toBe("Personal CarData");
  });
});

describe("subtitle and connection health text", () => {
  it("does not mention manual measurements when BMW data is shown", () => {
    const personal = overviewSubtitle({ mode: "personal", health: "live" });
    expect(personal).not.toMatch(/manual/i);
    expect(overviewSubtitle({ mode: "mock", health: "connected_not_streaming" })).toMatch(
      /not BMW data/
    );
    expect(overviewSubtitle({ mode: "personal", health: "disconnected" })).toMatch(/Historical/);
    expect(overviewSubtitle({ mode: "manual", health: "none" })).toMatch(/odometer/);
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
    const model = {
      health: "live",
      mode: "personal",
      connection: {
        providerMode: "personal",
        lastSuccessfulSyncAt: measuredAt,
        historicalSince: null
      }
    } as Pick<OverviewVehicleModel, "health" | "mode" | "connection"> as OverviewVehicleModel;
    expect(connectionStatusLine(model)).toBe("Live · Last successful sync 28 Nov 2026, 14:09");
    expect(
      connectionStatusLine({
        ...model,
        connection: { ...model.connection!, lastSuccessfulSyncAt: null }
      })
    ).toBe("Live · Last successful sync never");
    expect(connectionStatusLine({ ...model, connection: null })).toBeNull();
  });

  it("labels disconnected values as historical with the disconnect time", () => {
    expect(historicalLabel(measuredAt)).toBe(
      "Disconnected · values received before 28 Nov 2026, 14:09"
    );
    expect(historicalLabel(null)).toBe("Disconnected · historical values");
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

  it("labels reported and estimated percentages and shows nothing otherwise", () => {
    expect(
      fuelPercentageLine({ kind: "reported", percent: 42, measuredAt, provenance: "bmw" })
    ).toBe("42 % · BMW-reported");
    expect(
      fuelPercentageLine({ kind: "reported", percent: 42, measuredAt, provenance: "mock" })
    ).toBe("42 % · reported by synthetic mock");
    expect(fuelPercentageLine({ kind: "estimated", percent: 25 })).toBe(
      "≈ 25 % · estimated from tank capacity"
    );
    expect(fuelPercentageLine({ kind: "none" })).toBeNull();
  });
});
