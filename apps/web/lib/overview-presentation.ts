import type {
  ConnectionHealth,
  FuelPercentage,
  OverviewVehicleModel,
  TelemetryFieldState,
  TelemetryProvenance
} from "@mboard/domain";

import {
  accessibleStamp,
  formatAbsoluteTime,
  measurementStamp,
  type MeasurementStamp
} from "./time-format";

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

/**
 * One visible detail line of an Overview card. A line with `stamp` is exactly the stamp's text and
 * renders as `<time>` with the exact time as its tooltip. The Overview cards use no " · "
 * separators (M6): each fact gets its own line.
 */
export type DetailLine = { text: string; stamp?: MeasurementStamp | undefined };

export type FieldPresentation = {
  value: string;
  /** Visible detail lines, for example ["BMW", "2 h ago"]. */
  lines: DetailLine[];
  stamp?: MeasurementStamp | undefined;
  /** Screen-reader detail; always states the exact Europe/Tallinn time of a measurement. */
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
): Pick<FieldPresentation, "lines" | "accessibleDetail" | "stamp"> {
  return stampedDetail(telemetryProvenanceLabel(provenance), "measurement", measuredAt, now);
}

/**
 * The source and the age on their own lines: ["BMW", "2 h ago"] (relative while newer than seven
 * days) or ["BMW", "21 Nov 2026"] (date only), with the stamp for the <time> element; the
 * accessible text keeps the exact time (M5d).
 */
export function stampedDetail(
  source: string,
  noun: string,
  at: Date,
  now: Date
): Pick<FieldPresentation, "lines" | "accessibleDetail" | "stamp"> {
  const stamp = measurementStamp(at, now);
  if (!stamp)
    return {
      lines: [{ text: source }, { text: "Invalid time" }],
      accessibleDetail: `${source} ${noun}`
    };
  return {
    lines: [{ text: source }, { text: stamp.text, stamp }],
    stamp,
    accessibleDetail: `${source} ${noun}, ${accessibleStamp(stamp)}`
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
      const source = telemetryProvenanceLabel(field.provenance);
      const stamp = measurementStamp(field.observedAt, now);
      return {
        value: "Not reported",
        hasValue: false,
        lines: [
          { text: `${source} reported no value` },
          stamp ? { text: stamp.text, stamp } : { text: "Invalid time" }
        ],
        stamp: stamp ?? undefined,
        accessibleDetail: stamp
          ? `${source} reported no value, ${accessibleStamp(stamp)}`
          : `${source} reported no value`
      };
    }
    case "under_review": {
      const detail = `Conflicting reports at ${formatAbsoluteTime(field.measuredAt)}`;
      return {
        value: "Under review",
        hasValue: false,
        lines: [{ text: detail }],
        accessibleDetail: detail
      };
    }
    case "invalid": {
      const detail = "The latest report failed validation";
      return {
        value: "Not shown",
        hasValue: false,
        lines: [{ text: detail }],
        accessibleDetail: detail
      };
    }
    case "no_data":
      return {
        value: "No data yet",
        hasValue: false,
        lines: [{ text: "No measurement received" }],
        accessibleDetail: "No measurement received"
      };
    case "not_applicable":
      return {
        value: "Not applicable",
        hasValue: false,
        lines: [{ text: "Manual vehicle" }],
        accessibleDetail: "Manual vehicle"
      };
  }
}

/** The fuel percentage in the card's main value, following the existing "52.4 %"/"≈ 25 %" style. */
export function fuelPercentageText(percentage: FuelPercentage): string | null {
  switch (percentage.kind) {
    case "reported":
      return `${numberFormatters[1].format(percentage.percent)} %`;
    case "estimated":
      return `≈ ${percentage.percent} %`;
    case "none":
      return null;
  }
}

export type FuelCardPresentation = {
  /** "27 L (≈ 52 %)": litres with the percentage in brackets (the same quantity). */
  value: string;
  /** "226 km range", only when a range is available. */
  rangeLine: string | null;
  /** Source and age lines; a percentage or range measured at another time adds its own line. */
  lines: DetailLine[];
  accessibleDetail: string;
};

/**
 * The merged Fuel card (M6): fuel and range in one card. Only what is known is shown; nothing
 * becomes zero. A reported percentage or a range with a different age than the litres gets its
 * own age line ("Percentage 3 h ago", "Range 3 h ago").
 */
export function fuelCardPresentation(
  telemetry: Pick<OverviewVehicleModel["telemetry"], "fuelLitres" | "fuelPercentage" | "rangeKm">,
  now: Date
): FuelCardPresentation {
  const litres = presentField(telemetry.fuelLitres, (value) => formatQuantity(value, "L", 1), now);
  const percentage = telemetry.fuelPercentage;
  const percentText = fuelPercentageText(percentage);
  let value: string;
  let lines: DetailLine[];
  const accessible: string[] = [];
  if (litres.hasValue) {
    value = percentText ? `${litres.value} (${percentText})` : litres.value;
    lines = [...litres.lines];
    accessible.push(`Fuel ${litres.accessibleDetail}`);
  } else if (percentage.kind === "reported" && percentText) {
    const stamped = stampedDetail(
      telemetryProvenanceLabel(percentage.provenance),
      "measurement",
      percentage.measuredAt,
      now
    );
    value = percentText;
    lines = [...stamped.lines];
    accessible.push(`Fuel percentage ${stamped.accessibleDetail}`);
  } else {
    value = litres.value;
    lines = [...litres.lines];
    accessible.push(litres.accessibleDetail);
  }
  const shownAge = lines.find((line) => line.stamp)?.stamp?.text ?? null;
  if (percentage.kind === "estimated") accessible.push("Percentage estimated from tank capacity");
  if (percentage.kind === "reported" && litres.hasValue) {
    const stamp = measurementStamp(percentage.measuredAt, now);
    const source = percentage.provenance === "mock" ? "reported by synthetic mock" : "BMW-reported";
    if (stamp && stamp.text !== shownAge) lines.push({ text: `Percentage ${stamp.text}`, stamp });
    accessible.push(
      stamp ? `Percentage ${source}, ${accessibleStamp(stamp)}` : `Percentage ${source}`
    );
  }
  let rangeLine: string | null = null;
  if (telemetry.rangeKm.state === "available") {
    const range = presentField(telemetry.rangeKm, (km) => formatQuantity(km, "km", 0), now);
    rangeLine = `${range.value} range`;
    if (range.stamp && range.stamp.text !== shownAge)
      lines.push({ text: `Range ${range.stamp.text}`, stamp: range.stamp });
    accessible.push(`Range ${range.value}, ${range.accessibleDetail}`);
  }
  return { value, rangeLine, lines, accessibleDetail: accessible.join(". ") };
}
