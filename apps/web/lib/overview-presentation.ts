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
  formatRecentTime,
  measurementStamp,
  type MeasurementStamp
} from "./time-format";

export function telemetryProvenanceLabel(
  provenance: TelemetryProvenance
): "BMW" | "Synthetic mock" {
  return provenance === "mock" ? "Synthetic mock" : "BMW";
}

/**
 * The hero's mode label (M12c, owner's site sweep): only mock vehicles keep one, "Synthetic mock",
 * because synthetic data must never look real. The status line below the hero already states a
 * personal connection, and manual vehicles need no label.
 */
export function heroModeLabel(mode: OverviewVehicleModel["mode"]): string | null {
  return mode === "mock" ? "Synthetic mock" : null;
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

/**
 * The vehicle card's model metadata on one line, only the known parts: "F87 · 2020 · S55". The
 * dots are allowed here (M6 follow-up): it is a dense metadata line, not a card fact list.
 */
export function vehicleMetaLine(vehicle: {
  chassis: string | null;
  modelYear: number | null;
  engine: string | null;
}): string | null {
  const parts = [vehicle.chassis, vehicle.modelYear, vehicle.engine]
    .map((value) => (value === null ? "" : String(value).trim()))
    .filter((value) => value !== "");
  return parts.length > 0 ? parts.join(" · ") : null;
}

function inactiveLabel(model: OverviewVehicleModel, now: Date): string {
  const connection = model.connection;
  const since = connection?.historicalSince
    ? formatRecentTime(connection.historicalSince, now)
    : null;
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
 * Health (or the inactive state) and when new data last arrived, in one compact line, for example
 * "Live · last data received today, 19:24" or "Disconnected 28 Nov 2026, 14:56 · last data
 * received 28 Nov 2026, 13:45 · showing last received values". The time is the newest arrival
 * through the stream or a REST snapshot (M12b follow-up, ADR-014 amendment); a snapshot that
 * brings nothing new doesn't move it. Without data: "no data received yet", said once. Every time
 * in the line reads "today, 19:24" or "yesterday, 23:25" on those Europe/Tallinn days and the date
 * otherwise (M12c).
 */
export function connectionStatusLine(model: OverviewVehicleModel, now: Date): string | null {
  if (!model.connection) return null;
  const receivedAt = model.connection.lastDataReceivedAt;
  const received = receivedAt
    ? `last data received ${formatRecentTime(receivedAt, now)}`
    : "no data received yet";
  if (model.health !== "disconnected")
    return `${connectionHealthLabel(model.health, model.mode)} · ${received}`;
  const parts = [inactiveLabel(model, now), received];
  if (receivedAt && hasAnyTelemetryValue(model)) parts.push("showing last received values");
  return parts.join(" · ");
}

export function shouldAutoRefresh(health: ConnectionHealth): boolean {
  return health === "live" || health === "connected_not_streaming";
}

/**
 * One visible detail line of an Overview card. A line with `stamp` contains the stamp's text once
 * (for example "BMW (2 h ago)"), and that part renders as `<time>` with the exact time as its
 * tooltip. The Overview cards use no " · " separators (M6).
 */
export type DetailLine = { text: string; stamp?: MeasurementStamp | undefined };

/** "BMW (2 h ago)", "Manual (21 Nov 2026)": the source with its age in brackets (M6 follow-up). */
export function sourceAgeText(source: string, age: string): string {
  return `${source} (${age})`;
}

export type FieldPresentation = {
  value: string;
  /** Visible detail lines, for example ["BMW (2 h ago)"]. */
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
 * The source and the age on one line (M6 follow-up): "BMW (2 h ago)" (relative while newer than
 * seven days) or "BMW (21 Nov 2026)" (date only), with the stamp for the <time> element; the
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
      lines: [{ text: sourceAgeText(source, "Invalid time") }],
      accessibleDetail: `${source} ${noun}`
    };
  return {
    lines: [{ text: sourceAgeText(source, stamp.text), stamp }],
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
          stamp
            ? { text: sourceAgeText(`${source} reported no value`, stamp.text), stamp }
            : { text: sourceAgeText(`${source} reported no value`, "Invalid time") }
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

/** The age text already shown by the first stamped line, so an equal age is not repeated. */
function shownStampText(lines: readonly DetailLine[]): string | null {
  return lines.find((line) => line.stamp)?.stamp?.text ?? null;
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
 * own age line ("Percentage (3 h ago)", "Range (3 h ago)").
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
  const shownAge = shownStampText(lines);
  if (percentage.kind === "estimated") accessible.push("Percentage estimated from tank capacity");
  if (percentage.kind === "reported" && litres.hasValue) {
    const stamp = measurementStamp(percentage.measuredAt, now);
    const source = percentage.provenance === "mock" ? "reported by synthetic mock" : "BMW-reported";
    if (stamp && stamp.text !== shownAge)
      lines.push({ text: sourceAgeText("Percentage", stamp.text), stamp });
    accessible.push(
      stamp ? `Percentage ${source}, ${accessibleStamp(stamp)}` : `Percentage ${source}`
    );
  }
  let rangeLine: string | null = null;
  if (telemetry.rangeKm.state === "available") {
    const range = presentField(telemetry.rangeKm, (km) => formatQuantity(km, "km", 0), now);
    rangeLine = `${range.value} range`;
    if (range.stamp && range.stamp.text !== shownAge)
      lines.push({ text: sourceAgeText("Range", range.stamp.text), stamp: range.stamp });
    accessible.push(`Range ${range.value}, ${range.accessibleDetail}`);
  }
  return { value, rangeLine, lines, accessibleDetail: accessible.join(". ") };
}

export type BatteryCardPresentation = {
  /** The first available value: the voltage, else the state of charge, else the condition. */
  value: string;
  /** The other available values, one per line ("85 % state of charge"). */
  sublines: string[];
  /** The source-and-age line; a value measured at another time adds its own line. */
  lines: DetailLine[];
  accessibleDetail: string;
};

type BatteryEntry = { name: string; main: string; sub: string; field: FieldPresentation };

/**
 * The 12 V battery primary card (M6 follow-up). Only the values that exist are shown, and the card
 * is not rendered at all (`null`) when none has an available value, so manual vehicles never get
 * it. The condition is BMW's code without a verified status mapping and is labelled as such.
 */
export function batteryCardPresentation(
  telemetry: Pick<
    OverviewVehicleModel["telemetry"],
    "batteryVoltage" | "batteryStateOfCharge" | "batteryCondition"
  >,
  now: Date
): BatteryCardPresentation | null {
  const entries: BatteryEntry[] = [];
  if (telemetry.batteryVoltage.state === "available") {
    const field = presentField(
      telemetry.batteryVoltage,
      (value) => formatQuantity(value, "V", 2),
      now
    );
    entries.push({ name: "Voltage", main: field.value, sub: `${field.value} voltage`, field });
  }
  if (telemetry.batteryStateOfCharge.state === "available") {
    const field = presentField(
      telemetry.batteryStateOfCharge,
      (value) => formatQuantity(value, "%", 1),
      now
    );
    entries.push({
      name: "State of charge",
      main: field.value,
      sub: `${field.value} state of charge`,
      field
    });
  }
  if (telemetry.batteryCondition.state === "available") {
    const field = presentField(telemetry.batteryCondition, (code) => String(code), now);
    const text = `Condition code ${field.value} (unmapped)`;
    entries.push({ name: "Condition", main: text, sub: text, field });
  }
  const [first, ...rest] = entries;
  if (!first) return null;
  const lines: DetailLine[] = [...first.field.lines];
  const accessible = [`${first.name} ${first.field.value}, ${first.field.accessibleDetail}`];
  for (const entry of rest) {
    const stamp = entry.field.stamp;
    if (stamp && stamp.text !== shownStampText(lines))
      lines.push({ text: sourceAgeText(entry.name, stamp.text), stamp });
    accessible.push(`${entry.name} ${entry.field.value}, ${entry.field.accessibleDetail}`);
  }
  if (entries.some((entry) => entry.name === "Condition"))
    accessible.push("The condition code has no verified status mapping");
  return {
    value: first.main,
    sublines: rest.map((entry) => entry.sub),
    lines,
    accessibleDetail: accessible.join(". ")
  };
}

/**
 * Column classes for the Overview primary cards (M6 follow-up). One column on phones; from 768 px
 * two columns (2 × 2 with four cards); from 1280 px all cards side by side. With three cards the
 * third spans the 768 px row (the caller adds `md:col-span-2 xl:col-span-1`); two cards (manual
 * vehicles) stay two columns.
 */
export function primaryGridClassName(count: number): string {
  if (count >= 4) return "grid gap-2 md:grid-cols-2 xl:grid-cols-4";
  if (count === 3) return "grid gap-2 md:grid-cols-2 xl:grid-cols-3";
  return "grid gap-2 md:grid-cols-2";
}
