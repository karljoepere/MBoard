/**
 * Text for the Wheels & Tires page, its forms and the Overview "Current tire setup" card. No
 * " · " separators: each fact gets its own line, or brackets when two values describe the same
 * quantity (M6 owner rule).
 */
import {
  formatSpacer,
  formatTireSize,
  formatWheelSpec,
  tireTypeLabel,
  wheelSetName,
  type KnownReading,
  type PeriodBoundary,
  type PeriodDistance,
  type RecordPrecision,
  type TireDistance,
  type TireSetStatus,
  type TireSize,
  type TireType,
  type WheelAxleSpec
} from "@mboard/domain";

import { odometerProvenanceLabel } from "./client/odometer-provenance";
import { APPROXIMATE_MARK, formatCalendarDate, formatKm } from "./maintenance-presentation";

const monthYear = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC"
});

/** "8,420 km", "≈12,640 km", "≥ 1,240 km" (with ≈ when approximate parts count) or "Unknown". */
export function formatTireDistance(distance: TireDistance): string {
  switch (distance.state) {
    case "exact":
      return formatKm(distance.km);
    case "approximate":
      return `${APPROXIMATE_MARK}${formatKm(distance.km)}`;
    case "lower_bound":
      return `≥ ${distance.approximate ? APPROXIMATE_MARK : ""}${formatKm(distance.km)}`;
    case "unknown":
      return "Unknown";
  }
}

/** "≈1,140 km on these tires", or "Distance on these tires unknown" (never zero). */
export function distanceOnTiresLine(distance: TireDistance): string {
  return distance.state === "unknown"
    ? "Distance on these tires unknown"
    : `${formatTireDistance(distance)} on these tires`;
}

/** Secondary text for a lower bound. */
export function distanceNote(distance: TireDistance): string | null {
  return distance.state === "lower_bound" ? "Earlier use not recorded" : null;
}

export function tireStatusLabel(status: TireSetStatus): string {
  return status === "on_car" ? "On car" : status === "stored" ? "Stored" : "Archived";
}

export function tireTypeText(type: TireType): string {
  return tireTypeLabel(type);
}

/** "Pirelli P Zero Winter II 255/35 R18" (no marking: the detail view shows markings). */
export function tiresBoxLine(tires: { brand: string; model: string }, size: TireSize): string {
  return `${tires.brand} ${tires.model} ${formatTireSize(size)}`;
}

/** "Apex VS-5 18×9.5 ET35" with unknown spec parts omitted, or "Not mounted on wheels". */
export function wheelsBoxLine(
  wheels: { brand: string | null; model: string | null } | null,
  spec: WheelAxleSpec | null
): string {
  if (!wheels) return "Not mounted on wheels";
  const detail = spec ? formatWheelSpec(spec) : null;
  return detail ? `${wheelSetName(wheels)} ${detail}` : wheelSetName(wheels);
}

export function spacerLine(mm: number): string {
  return formatSpacer(mm);
}

/**
 * Both spacers of a wheel set in one cell (M6 follow-up): "12 mm" when front and rear match,
 * "F 12 mm / R 15 mm" when they differ (a missing spacer then reads "0 mm"), "None" when both
 * are 0.
 */
export function spacersLine(frontMm: number, rearMm: number): string {
  if (frontMm === rearMm) return formatSpacer(frontMm);
  return `F ${frontMm} mm / R ${rearMm} mm`;
}

/**
 * The "Used by" text of a wheel set: every tire set whose current wheels these are, with its
 * status ("Pirelli P Zero (on car)", "Michelin X-Ice Snow (archived)"); "No tire set" only when
 * no set references them.
 */
export function wheelUsedByLines(
  sets: ReadonlyArray<{ name: string; status: TireSetStatus }>
): string[] {
  if (sets.length === 0) return ["No tire set"];
  return sets.map((set) => `${set.name} (${tireStatusLabel(set.status).toLowerCase()})`);
}

/** A boundary date: "6 Nov 2024" or, for month precision, "Nov 2024". */
export function formatBoundaryDate(boundary: Pick<PeriodBoundary, "on" | "precision">): string {
  if (boundary.precision === "month") {
    const date = new Date(`${boundary.on}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? boundary.on : monthYear.format(date);
  }
  return formatCalendarDate(boundary.on);
}

/** A boundary odometer: "61,500 km", "≈61,500 km" or "km not recorded". */
export function formatBoundaryKm(boundary: Pick<PeriodBoundary, "km" | "kmPrecision">): string {
  if (boundary.km === null) return "km not recorded";
  return `${boundary.kmPrecision === "approximate" ? APPROXIMATE_MARK : ""}${formatKm(boundary.km)}`;
}

/** "6 Nov 2024 – 3 Apr 2025" or "Since 3 Apr 2025" for the open period. */
export function periodDatesText(period: {
  start: Pick<PeriodBoundary, "on" | "precision">;
  end: Pick<PeriodBoundary, "on" | "precision"> | null;
}): string {
  return period.end
    ? `${formatBoundaryDate(period.start)} – ${formatBoundaryDate(period.end)}`
    : `Since ${formatBoundaryDate(period.start)}`;
}

/** "61,500 km – 64,200 km" or "From ≈61,500 km" for the open period. */
export function periodKmText(period: {
  start: Pick<PeriodBoundary, "km" | "kmPrecision">;
  end: Pick<PeriodBoundary, "km" | "kmPrecision"> | null;
}): string {
  return period.end
    ? `${formatBoundaryKm(period.start)} – ${formatBoundaryKm(period.end)}`
    : `From ${formatBoundaryKm(period.start)}`;
}

/** One period's distance for the breakdown: "2,700 km", "≈2,700 km" or the reason it is unknown. */
export function periodDistanceText(distance: PeriodDistance): string {
  if (distance.note === "reading_conflict")
    return "Not counted: the latest odometer reading is lower than the start";
  if (distance.note === "no_reading_since_swap") return "No reading since the swap (0 km so far)";
  if (distance.km === null) return "Unknown (km not recorded)";
  return `${distance.approximate ? APPROXIMATE_MARK : ""}${formatKm(distance.km)}`;
}

/** The distance-before-tracking line of the breakdown. */
export function distanceBeforeText(before: { kind: string; km: number | null }): string {
  switch (before.kind) {
    case "new":
      return "New (0 km)";
    case "exact":
      return formatKm(before.km ?? 0);
    case "approximate":
      return `${APPROXIMATE_MARK}${formatKm(before.km ?? 0)}`;
    default:
      return "Not recorded";
  }
}

/** The JSON form of a nearest reading (dates as strings), as the API returns it. */
export type NearestReadingLike = Pick<KnownReading, "km" | "precision" | "date" | "dateExact"> & {
  source: KnownReading["source"];
};

/**
 * "Nearest known reading: ≈68,500 km on 23 Sep 2025 (service, Kungla Auto)". The source is in
 * brackets: "(BMW)", "(manual reading)", "(service)" or "(service, <performer>)".
 */
export function nearestReadingLine(reading: NearestReadingLike): string {
  const km = `${reading.precision === "approximate" ? APPROXIMATE_MARK : ""}${formatKm(reading.km)}`;
  const source =
    reading.source.kind === "odometer"
      ? reading.source.provenance === "bmw"
        ? "BMW"
        : "manual reading"
      : reading.source.performer
        ? `service, ${reading.source.performer}`
        : "service";
  return `Nearest known reading: ${km} on ${formatCalendarDate(reading.date)} (${source})`;
}

/** Text form of the odometer precision choice. */
export function kmPrecisionLabel(precision: RecordPrecision): "About" | "Exactly" {
  return precision === "approximate" ? "About" : "Exactly";
}

/** "68,500 km (BMW, 28 Nov 2026, 14:09)" for the prefilled-odometer hint. */
export function latestReadingHint(
  reading: { km: number; provenance: "manual" | "bmw" },
  formattedTime: string
): string {
  return `Prefilled from the latest reading: ${formatKm(reading.km)} (${odometerProvenanceLabel(
    reading.provenance
  )}, ${formattedTime})`;
}

const euro = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" });

/**
 * The linked-expense total of a tire set, derived from canonical expense rows only: "€250.00
 * (2 expenses)", "≈€250.00 (2 expenses, 1 approximate)", with unknown amounts counted separately
 * and never as zero.
 */
export function tireSetCostsLine(costs: {
  recordedCents: number;
  knownCount: number;
  approximateCount: number;
  unknownCount: number;
}): string {
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const unknown =
    costs.unknownCount > 0 ? `${plural(costs.unknownCount, "expense")} with unknown amount` : null;
  if (costs.knownCount === 0)
    return unknown ? `No recorded amounts (${unknown})` : "No linked expenses";
  const parts = [
    plural(costs.knownCount, "expense"),
    costs.approximateCount > 0 ? `${costs.approximateCount} approximate` : null,
    unknown
  ].filter(Boolean);
  return `${costs.approximateCount > 0 ? APPROXIMATE_MARK : ""}${euro.format(
    costs.recordedCents / 100
  )} (${parts.join(", ")})`;
}

/**
 * The Overview "Current tire setup" card values; the card labels them "Tires" and "Wheels" (muted
 * labels, primary-colour values, as in the setup boxes). Sizes stay on the Wheels & Tires page.
 */
export function currentSetupCardLines(setup: {
  set: { brand: string; model: string };
  wheels: { brand: string | null; model: string | null } | null;
  distance: TireDistance;
}): { tires: string; wheels: string; distance: string; note: string | null } {
  return {
    tires: `${setup.set.brand} ${setup.set.model}`,
    wheels: setup.wheels ? wheelSetName(setup.wheels) : "Not mounted on wheels",
    distance: distanceOnTiresLine(setup.distance),
    note: distanceNote(setup.distance)
  };
}
