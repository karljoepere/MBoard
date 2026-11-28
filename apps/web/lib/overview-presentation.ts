import type {
  ConnectionHealth,
  FuelPercentage,
  OverviewVehicleModel,
  TelemetryFieldState,
  TelemetryProvenance
} from "@mboard/domain";

import { formatAbsoluteTime, formatAge } from "./time-format";

export function telemetryProvenanceLabel(
  provenance: TelemetryProvenance
): "BMW" | "Synthetic mock" {
  return provenance === "mock" ? "Synthetic mock" : "BMW";
}

export function modeBadgeLabel(mode: OverviewVehicleModel["mode"]): string {
  if (mode === "mock") return "Synthetic mock";
  if (mode === "personal") return "Personal CarData";
  return "Manual";
}

export function connectionHealthLabel(
  health: ConnectionHealth,
  mode: OverviewVehicleModel["mode"]
): string {
  switch (health) {
    case "none":
      return "Manual";
    case "live":
      return "Live";
    case "connected_not_streaming":
      return mode === "mock" ? "Synthetic mock · snapshots only" : "Connected · not streaming";
    case "action_needed":
      return "Action needed · check BMW CarData in Settings";
    case "disconnected":
      return "Disconnected";
  }
}

export function overviewSubtitle(model: Pick<OverviewVehicleModel, "mode" | "health">): string {
  if (model.health === "none") return "Vehicle identity and the latest recorded odometer reading.";
  if (model.health === "disconnected")
    return model.mode === "mock"
      ? "Historical synthetic mock values received before the mock was disconnected."
      : "Historical BMW values received before the connection was disconnected.";
  if (model.mode === "mock")
    return "Synthetic mock measurements for development. These are not BMW data.";
  return "Latest BMW measurements and the canonical odometer reading.";
}

/** Health and last successful sync in one compact line. */
export function connectionStatusLine(model: OverviewVehicleModel): string | null {
  if (!model.connection) return null;
  const sync = model.connection.lastSuccessfulSyncAt
    ? formatAbsoluteTime(model.connection.lastSuccessfulSyncAt)
    : "never";
  return `${connectionHealthLabel(model.health, model.mode)} · Last successful sync ${sync}`;
}

export function historicalLabel(since: Date | null): string {
  return since
    ? `Disconnected · values received before ${formatAbsoluteTime(since)}`
    : "Disconnected · historical values";
}

export function shouldAutoRefresh(health: ConnectionHealth): boolean {
  return health === "live" || health === "connected_not_streaming";
}

export type FieldPresentation = {
  value: string;
  detail: string;
  accessibleDetail: string;
  hasValue: boolean;
};

const numberFormatters = {
  0: new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }),
  1: new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 }),
  2: new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 })
} as const;

export function formatQuantity(value: number, unit: string, fractionDigits: 0 | 1 | 2): string {
  return `${numberFormatters[fractionDigits].format(value)} ${unit}`;
}

function measuredDetail(
  provenance: TelemetryProvenance,
  measuredAt: Date,
  now: Date
): Pick<FieldPresentation, "detail" | "accessibleDetail"> {
  const source = telemetryProvenanceLabel(provenance);
  const age = formatAge(measuredAt, now);
  const absolute = formatAbsoluteTime(measuredAt);
  return {
    detail: `${source} · ${age} · ${absolute}`,
    accessibleDetail: `${source} measurement, ${age}, at ${absolute} Tallinn time`
  };
}

export function presentField<T>(
  field: TelemetryFieldState<T>,
  formatValue: (value: T) => string,
  now: Date
): FieldPresentation {
  switch (field.state) {
    case "available":
      return {
        value: formatValue(field.value),
        hasValue: true,
        ...measuredDetail(field.provenance, field.measuredAt, now)
      };
    case "unavailable": {
      const detail = `${telemetryProvenanceLabel(field.provenance)} reported no value · ${formatAge(field.observedAt, now)}`;
      return { value: "Not reported", hasValue: false, detail, accessibleDetail: detail };
    }
    case "under_review": {
      const detail = `Conflicting reports at ${formatAbsoluteTime(field.measuredAt)}`;
      return { value: "Under review", hasValue: false, detail, accessibleDetail: detail };
    }
    case "invalid": {
      const detail = "The latest report failed validation";
      return { value: "Not shown", hasValue: false, detail, accessibleDetail: detail };
    }
    case "no_data":
      return {
        value: "No data yet",
        hasValue: false,
        detail: "No measurement received",
        accessibleDetail: "No measurement received"
      };
    case "not_applicable":
      return {
        value: "Not applicable",
        hasValue: false,
        detail: "Manual vehicle",
        accessibleDetail: "Manual vehicle"
      };
  }
}

/** Sub-line for the fuel card; never shows both a reported and an estimated percentage. */
export function fuelPercentageLine(percentage: FuelPercentage): string | null {
  switch (percentage.kind) {
    case "reported":
      return `${numberFormatters[1].format(percentage.percent)} % · ${
        percentage.provenance === "mock" ? "reported by synthetic mock" : "BMW-reported"
      }`;
    case "estimated":
      return `≈ ${percentage.percent} % · estimated from tank capacity`;
    case "none":
      return null;
  }
}
