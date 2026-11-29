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

/** The single status line carries any disconnected state, so subtitles never repeat it. */
export function overviewSubtitle(model: Pick<OverviewVehicleModel, "mode" | "health">): string {
  if (model.health === "none") return "Vehicle identity and the latest recorded odometer reading.";
  if (model.mode === "mock")
    return "Synthetic mock measurements for development. These are not BMW data.";
  if (model.health === "disconnected")
    return "BMW measurements and the canonical odometer reading.";
  return "Latest BMW measurements and the canonical odometer reading.";
}

function inactiveLabel(model: OverviewVehicleModel): string {
  const connection = model.connection;
  const since = connection?.historicalSince ? formatAbsoluteTime(connection.historicalSince) : null;
  if (connection?.inactiveReason === "link_inactive") {
    const subject = model.mode === "mock" ? "Synthetic mock link inactive" : "BMW link inactive";
    return since ? `${subject} since ${since}` : subject;
  }
  return since ? `Disconnected ${since}` : "Disconnected";
}

/** Any retained value, including an available BMW-reported fuel percentage. */
export function hasAnyTelemetryValue(model: OverviewVehicleModel): boolean {
  const { fuelLitres, rangeKm, batteryVoltage, batteryStateOfCharge, batteryCondition } =
    model.telemetry;
  return (
    model.telemetry.fuelPercentage.kind === "reported" ||
    [fuelLitres, rangeKm, batteryVoltage, batteryStateOfCharge, batteryCondition].some(
      (field) => field.state === "available"
    )
  );
}

/**
 * Health (or the inactive state) and last successful sync in one compact line, for example
 * "Disconnected 28 Nov 2026, 14:56 · last successful sync 28 Nov 2026, 13:45 · showing last
 * received values". Unknown times fall back to wording without a time.
 */
export function connectionStatusLine(model: OverviewVehicleModel): string | null {
  if (!model.connection) return null;
  const sync = model.connection.lastSuccessfulSyncAt
    ? `last successful sync ${formatAbsoluteTime(model.connection.lastSuccessfulSyncAt)}`
    : "no successful sync recorded";
  if (model.health !== "disconnected")
    return `${connectionHealthLabel(model.health, model.mode)} · ${sync}`;
  const values = hasAnyTelemetryValue(model)
    ? "showing last received values"
    : "no values were received";
  return `${inactiveLabel(model)} · ${sync} · ${values}`;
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

/**
 * Sub-line for the fuel card; never shows both a reported and an estimated percentage. With
 * `now`, a reported percentage also shows its own age and measurement time, which can differ
 * from the litres measurement shown on the card.
 */
export function fuelPercentageLine(percentage: FuelPercentage, now?: Date): string | null {
  switch (percentage.kind) {
    case "reported": {
      const reported = `${numberFormatters[1].format(percentage.percent)} % · ${
        percentage.provenance === "mock" ? "reported by synthetic mock" : "BMW-reported"
      }`;
      return now
        ? `${reported} · ${formatAge(percentage.measuredAt, now)} · ${formatAbsoluteTime(percentage.measuredAt)}`
        : reported;
    }
    case "estimated":
      return `≈ ${percentage.percent} % · estimated from tank capacity`;
    case "none":
      return null;
  }
}
