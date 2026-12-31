/**
 * Milestone 6 — wheels and tires. Pure rules shared by the service, the repository (inside its
 * locked transaction) and the presentation: tire types, sizes, usage-period placement, the
 * distance on a tire set and the nearest known odometer reading. Nothing here reads a database.
 *
 * Model (ADR-018): wheels and tires are separate records. Distance follows the tire set (the part
 * that wears); a usage period records the wheels the tires were on as a snapshot.
 */
import {
  compareCalendarDates,
  daysBetween,
  isCalendarDate,
  type RecordPrecision
} from "./maintenance";

// ---------------------------------------------------------------------------------------------
// Types and labels

export const TIRE_TYPES = [
  { key: "summer", label: "Summer" },
  { key: "winter_friction", label: "Winter – friction" },
  { key: "winter_studded", label: "Winter – studded" },
  { key: "all_season", label: "All-season" },
  { key: "track", label: "Track" },
  { key: "other", label: "Other" }
] as const;

export type TireType = (typeof TIRE_TYPES)[number]["key"];

export const TIRE_TYPE_KEYS = TIRE_TYPES.map(({ key }) => key) as [TireType, ...TireType[]];

export function tireTypeLabel(type: TireType): string {
  return TIRE_TYPES.find((entry) => entry.key === type)?.label ?? "Other";
}

/** How much the tires had been driven before MBoard tracked them. */
export const DISTANCE_BEFORE_KINDS = ["new", "exact", "approximate", "unknown"] as const;
export type DistanceBeforeKind = (typeof DISTANCE_BEFORE_KINDS)[number];

export type DistanceBefore = { kind: DistanceBeforeKind; km: number | null };

/** Usage-period dates are an exact day or a whole month (stored as the month's first day). */
export const TIRE_DATE_PRECISIONS = ["exact", "month"] as const;
export type TireDatePrecision = (typeof TIRE_DATE_PRECISIONS)[number];

export const TIRE_KM_MAX = 9_999_999;
export const TIRE_NAME_MAX_LENGTH = 60;
export const TIRE_NOTES_MAX_LENGTH = 2000;
/** Load index and speed rating, for example "94V", "92Y XL" or "(94Y)". */
export const TIRE_MARKING_PATTERN = /^[0-9A-Za-z/() ]{1,16}$/;

export function isValidTireMarking(value: string): boolean {
  return value === value.trim() && TIRE_MARKING_PATTERN.test(value);
}

// ---------------------------------------------------------------------------------------------
// Records

export type WheelAxleSpec = {
  /** Rim diameter in inches, for example 18 or 18.5. */
  diameterIn: number | null;
  /** Rim width in inches, in 0.5 steps, for example 9.5. */
  widthIn: number | null;
  /** Offset (ET) in millimetres; may be negative. */
  offsetMm: number | null;
};

export type WheelSetFields = {
  brand: string | null;
  model: string | null;
  front: WheelAxleSpec;
  rear: WheelAxleSpec;
  /** Spacer thickness per side in millimetres; 0 means none. */
  frontSpacerMm: number;
  rearSpacerMm: number;
  notes: string | null;
};

export type WheelSetRecord = WheelSetFields & {
  id: string;
  ownerId: string;
  vehicleId: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type TireSize = {
  widthMm: number;
  aspectRatio: number;
  rimDiameterIn: number;
  /** Optional load index / speed rating text, for example "94V". */
  marking: string | null;
};

export type TireSetFields = {
  brand: string;
  model: string;
  type: TireType;
  front: TireSize;
  rear: TireSize;
  /** The wheels the tires are currently mounted on; `null` = not mounted on wheels. */
  wheelSetId: string | null;
  distanceBefore: DistanceBefore;
  notes: string | null;
};

export type TireSetRecord = TireSetFields & {
  id: string;
  ownerId: string;
  vehicleId: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** One end (start or finish) of a usage period. */
export type PeriodBoundary = {
  /** `YYYY-MM-DD`; a month-precision date is the month's first day. */
  on: string;
  precision: TireDatePrecision;
  km: number | null;
  /** Set exactly when `km` is set. */
  kmPrecision: RecordPrecision | null;
};

export type TireUsagePeriodRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  tireSetId: string;
  /** The wheels the tires were on during this period (a snapshot). */
  wheelSetId: string;
  start: PeriodBoundary;
  /** `null` = the open period: these tires are on the car now. */
  end: PeriodBoundary | null;
  createdAt: Date;
  updatedAt: Date;
};

export type TireSetStatus = "on_car" | "stored" | "archived";

export function tireSetStatus(
  set: Pick<TireSetRecord, "id" | "archivedAt">,
  openPeriod: Pick<TireUsagePeriodRecord, "tireSetId"> | null
): TireSetStatus {
  if (set.archivedAt !== null) return "archived";
  return openPeriod?.tireSetId === set.id ? "on_car" : "stored";
}

// ---------------------------------------------------------------------------------------------
// Display names and sizes

/** "Brand Model" from whichever parts are set. */
export function wheelSetName(wheels: Pick<WheelSetFields, "brand" | "model">): string {
  return [wheels.brand, wheels.model].filter((part) => part && part.trim()).join(" ") || "Wheels";
}

export function tireSetName(tires: Pick<TireSetFields, "brand" | "model">): string {
  return `${tires.brand} ${tires.model}`.trim();
}

const decimal = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });

/** "255/35 R18" (no marking). */
export function formatTireSize(size: Pick<TireSize, "widthMm" | "aspectRatio" | "rimDiameterIn">) {
  return `${size.widthMm}/${size.aspectRatio} R${decimal.format(size.rimDiameterIn)}`;
}

/** "255/35 R18 94Y" with the marking when one is recorded. */
export function formatTireSizeWithMarking(size: TireSize): string {
  return size.marking ? `${formatTireSize(size)} ${size.marking}` : formatTireSize(size);
}

export function sameTireSize(a: TireSize, b: TireSize): boolean {
  return (
    a.widthMm === b.widthMm &&
    a.aspectRatio === b.aspectRatio &&
    a.rimDiameterIn === b.rimDiameterIn &&
    a.marking === b.marking
  );
}

export function sameWheelSpec(a: WheelAxleSpec, b: WheelAxleSpec): boolean {
  return a.diameterIn === b.diameterIn && a.widthIn === b.widthIn && a.offsetMm === b.offsetMm;
}

/**
 * Wheel spec such as "18×9.5 ET35"; unknown parts are omitted ("18 in ET35", "9.5 in wide",
 * "ET-5"). Returns `null` when nothing is known.
 */
export function formatWheelSpec(spec: WheelAxleSpec): string | null {
  const size =
    spec.diameterIn !== null && spec.widthIn !== null
      ? `${decimal.format(spec.diameterIn)}×${decimal.format(spec.widthIn)}`
      : spec.diameterIn !== null
        ? `${decimal.format(spec.diameterIn)} in`
        : spec.widthIn !== null
          ? `${decimal.format(spec.widthIn)} in wide`
          : null;
  const offset = spec.offsetMm === null ? null : `ET${spec.offsetMm}`;
  const text = [size, offset].filter(Boolean).join(" ");
  return text === "" ? null : text;
}

/** "12 mm" or "None". */
export function formatSpacer(mm: number): string {
  return mm > 0 ? `${mm} mm` : "None";
}

/** Axles whose tire rim diameter differs from its wheels' known diameter (a warning, not a block). */
export function rimDiameterMismatches(
  tires: Record<"front" | "rear", Pick<TireSize, "rimDiameterIn">>,
  wheels: Pick<WheelSetFields, "front" | "rear"> | null
): Array<"front" | "rear"> {
  if (!wheels) return [];
  const axles: Array<"front" | "rear"> = [];
  for (const axle of ["front", "rear"] as const) {
    const diameter = wheels[axle].diameterIn;
    if (diameter !== null && diameter !== tires[axle].rimDiameterIn) axles.push(axle);
  }
  return axles;
}

/**
 * The wheels a switch puts a stored set on: its own, or, for a set without wheels, the ones on the
 * car (M12i: one wheel set, its tires changed each season). `null` when there are neither.
 */
export function switchWheels(
  target: { wheelSetId: string | null },
  open: { wheelSetId: string } | null
): { wheelSetId: string; carWheels: boolean } | null {
  if (target.wheelSetId !== null) return { wheelSetId: target.wheelSetId, carWheels: false };
  return open ? { wheelSetId: open.wheelSetId, carWheels: true } : null;
}

// ---------------------------------------------------------------------------------------------
// Calendar boundaries of usage periods

function lastDayOfMonth(date: string): string {
  const [year, month] = date.split("-").map(Number) as [number, number];
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${date.slice(0, 8)}${String(day).padStart(2, "0")}`;
}

/** The first possible day of a boundary date. */
export function earliestDay(on: string, precision: TireDatePrecision): string {
  return precision === "month" ? `${on.slice(0, 8)}01` : on;
}

/** The last possible day of a boundary date (the month's last day for month precision). */
export function latestDay(on: string, precision: TireDatePrecision): string {
  return precision === "month" ? lastDayOfMonth(on) : on;
}

/** A month-precision date must be stored as the month's first day. */
export function isNormalizedBoundaryDate(on: string, precision: TireDatePrecision): boolean {
  return isCalendarDate(on) && (precision === "exact" || on.endsWith("-01"));
}

type Span = {
  start: Pick<PeriodBoundary, "on" | "precision">;
  end: Pick<PeriodBoundary, "on" | "precision"> | null;
};

/** `a` can have ended no later than `b` started (a closed period's end may equal the next start). */
function canPrecede(a: Span, b: Span): boolean {
  if (a.end === null) return false;
  return (
    compareCalendarDates(
      earliestDay(a.end.on, a.end.precision),
      latestDay(b.start.on, b.start.precision)
    ) <= 0
  );
}

/**
 * Two periods overlap when neither can have ended before the other started. Month-precision
 * dates compare by their earliest/latest day, so only a definite overlap is reported.
 */
export function periodsOverlap(a: Span, b: Span): boolean {
  return !canPrecede(a, b) && !canPrecede(b, a);
}

/**
 * The time order of two non-overlapping periods for the km chronology: the one that can have
 * ended before the other started comes first. Only when either order is possible (for example
 * two short periods within the same month) do the earliest start day and then the smaller known
 * km decide, so a same-day swap (closed period [D, D], new open period from D) is never reversed.
 */
function chronologicalPair<T extends Span & PeriodCandidate>(a: T, b: T): [T, T] {
  const aFirst = canPrecede(a, b);
  const bFirst = canPrecede(b, a);
  if (aFirst && !bFirst) return [a, b];
  if (bFirst && !aFirst) return [b, a];
  const byStart = compareCalendarDates(
    earliestDay(a.start.on, a.start.precision),
    earliestDay(b.start.on, b.start.precision)
  );
  if (byStart !== 0) return byStart < 0 ? [a, b] : [b, a];
  return (firstKnownKm(b) ?? Infinity) < (firstKnownKm(a) ?? Infinity) ? [b, a] : [a, b];
}

export type PeriodPlacementError =
  | "invalid_date"
  | "invalid_date_range"
  | "invalid_km_range"
  | "invalid_precision"
  | "future_date"
  | "period_overlap"
  | "km_chronology";

export type PeriodCandidate = {
  start: PeriodBoundary;
  end: PeriodBoundary | null;
};

/** Field rules of one period on its own (dates, precision, end not before start). */
export function periodFieldsError(
  period: PeriodCandidate,
  today: string
): PeriodPlacementError | null {
  const boundaries = period.end ? [period.start, period.end] : [period.start];
  for (const boundary of boundaries) {
    if (!isNormalizedBoundaryDate(boundary.on, boundary.precision)) return "invalid_date";
    if (compareCalendarDates(boundary.on, "1900-01-01") < 0) return "invalid_date";
    if ((boundary.km === null) !== (boundary.kmPrecision === null)) return "invalid_precision";
    if (boundary.km !== null && (boundary.km < 0 || boundary.km > TIRE_KM_MAX))
      return "invalid_precision";
    if (compareCalendarDates(earliestDay(boundary.on, boundary.precision), today) > 0)
      return "future_date";
  }
  if (period.end) {
    if (
      compareCalendarDates(
        latestDay(period.end.on, period.end.precision),
        earliestDay(period.start.on, period.start.precision)
      ) < 0
    )
      return "invalid_date_range";
    if (period.start.km !== null && period.end.km !== null && period.end.km < period.start.km)
      return "invalid_km_range";
  }
  return null;
}

function lastKnownKm(period: PeriodCandidate): number | null {
  return period.end?.km ?? period.start.km;
}

function firstKnownKm(period: PeriodCandidate): number | null {
  return period.start.km ?? period.end?.km ?? null;
}

/**
 * Places a new or edited period among the vehicle's other periods: no overlap (a closed period's
 * end may equal the next start) and a km chronology that never runs backwards between periods
 * (the vehicle has one odometer whatever tires it wears). `others` excludes the period itself.
 */
export function periodPlacementError(
  candidate: PeriodCandidate,
  others: readonly PeriodCandidate[],
  today: string
): PeriodPlacementError | null {
  const fields = periodFieldsError(candidate, today);
  if (fields) return fields;
  if (others.some((other) => periodsOverlap(candidate, other))) return "period_overlap";
  for (const other of others) {
    const [before, after] = chronologicalPair(candidate, other);
    const earlierKm = lastKnownKm(before);
    const laterKm = firstKnownKm(after);
    if (earlierKm !== null && laterKm !== null && laterKm < earlierKm) return "km_chronology";
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Distance on a tire set

/** The canonical latest odometer reading, with its Europe/Tallinn local date. */
export type LatestReading = { km: number; localDate: string };

export type TireDistance =
  | { state: "exact"; km: number }
  | { state: "approximate"; km: number }
  /** Some distance is known but not all: earlier use or a period's km is not recorded. */
  | { state: "lower_bound"; km: number; approximate: boolean }
  | { state: "unknown" };

export type PeriodDistanceNote =
  /** The open period has no odometer reading after its start: it contributes 0 for now. */
  | "no_reading_since_swap"
  /** The latest reading is below the open period's start km: excluded until corrected. */
  | "reading_conflict"
  /** A start or end km is not recorded. */
  | "unknown_km";

export type PeriodDistance = {
  periodId: string;
  open: boolean;
  /** `null` = unknown (never zero). */
  km: number | null;
  approximate: boolean;
  note: PeriodDistanceNote | null;
};

export type TireDistanceBreakdown = {
  distance: TireDistance;
  before: DistanceBefore;
  periods: PeriodDistance[];
  /** The sum of the periods whose distance is known. */
  trackedKm: number;
  /** A reading conflicts with the open period (surface it in the set detail). */
  conflict: boolean;
};

type DistancePeriod = Pick<TireUsagePeriodRecord, "id" | "start" | "end">;

function periodDistance(period: DistancePeriod, latest: LatestReading | null): PeriodDistance {
  const base = { periodId: period.id, open: period.end === null };
  const startKm = period.start.km;
  if (startKm === null) return { ...base, km: null, approximate: false, note: "unknown_km" };
  const startApproximate = period.start.kmPrecision === "approximate";
  if (period.end) {
    if (period.end.km === null)
      return { ...base, km: null, approximate: false, note: "unknown_km" };
    return {
      ...base,
      km: period.end.km - startKm,
      approximate: startApproximate || period.end.kmPrecision === "approximate",
      note: null
    };
  }
  // The open period runs until the latest canonical reading taken on or after its start.
  const startDay = earliestDay(period.start.on, period.start.precision);
  if (latest === null || compareCalendarDates(latest.localDate, startDay) < 0)
    return { ...base, km: 0, approximate: false, note: "no_reading_since_swap" };
  if (latest.km < startKm)
    return { ...base, km: null, approximate: false, note: "reading_conflict" };
  return { ...base, km: latest.km - startKm, approximate: startApproximate, note: null };
}

/**
 * Distance on a tire set = distance before tracking + Σ closed periods (end − start) + the open
 * period (latest canonical reading − start). Unknown is never presented as zero:
 * - exact: everything known and exact;
 * - approximate: everything known, some part approximate;
 * - lower bound: something unknown (earlier use, a period's km, a conflicting reading) but a
 *   known part is greater than zero;
 * - unknown: nothing known.
 */
export function tireSetDistance(input: {
  distanceBefore: DistanceBefore;
  periods: readonly DistancePeriod[];
  latestReading: LatestReading | null;
}): TireDistanceBreakdown {
  const periods = input.periods.map((period) => periodDistance(period, input.latestReading));
  const before = input.distanceBefore;
  const beforeKm = before.kind === "new" ? 0 : before.kind === "unknown" ? null : before.km;
  const beforeApproximate = before.kind === "approximate";
  const trackedKm = periods.reduce((sum, period) => sum + (period.km ?? 0), 0);
  const unknownPart = beforeKm === null || periods.some((period) => period.km === null);
  const approximate =
    beforeApproximate || periods.some((period) => period.km !== null && period.approximate);
  const knownKm = (beforeKm ?? 0) + trackedKm;
  const conflict = periods.some((period) => period.note === "reading_conflict");
  let distance: TireDistance;
  if (!unknownPart)
    distance = approximate
      ? { state: "approximate", km: knownKm }
      : { state: "exact", km: knownKm };
  else if (knownKm > 0) distance = { state: "lower_bound", km: knownKm, approximate };
  else distance = { state: "unknown" };
  return { distance, before, periods, trackedKm, conflict };
}

// ---------------------------------------------------------------------------------------------
// Nearest known reading

export const NEAREST_READING_WINDOW_DAYS = 60;

export type KnownReadingSource =
  | { kind: "odometer"; provenance: "manual" | "bmw" }
  | { kind: "service"; performer: string | null };

export type KnownReading = {
  km: number;
  precision: RecordPrecision;
  /** The Europe/Tallinn local date of the reading (an event's earliest possible date). */
  date: string;
  /** False for an event recorded with a date range. */
  dateExact: boolean;
  source: KnownReadingSource;
};

function readingRank(reading: KnownReading): number {
  // Prefer exact values, then canonical odometer readings over service events.
  return (reading.precision === "exact" ? 0 : 2) + (reading.source.kind === "odometer" ? 0 : 1);
}

/**
 * The known reading closest by date to `date`, within ±60 days, or `null`. Ties (same distance in
 * days) prefer an exact value, then an odometer reading over a service event, then the later date
 * and finally the higher km, so the choice is deterministic.
 */
export function nearestKnownReading(
  date: string,
  readings: readonly KnownReading[]
): KnownReading | null {
  let best: { reading: KnownReading; days: number } | null = null;
  for (const reading of readings) {
    const days = Math.abs(daysBetween(date, reading.date));
    if (days > NEAREST_READING_WINDOW_DAYS) continue;
    if (!best) {
      best = { reading, days };
      continue;
    }
    const order =
      days - best.days ||
      readingRank(reading) - readingRank(best.reading) ||
      compareCalendarDates(best.reading.date, reading.date) ||
      best.reading.km - reading.km;
    if (order < 0) best = { reading, days };
  }
  return best?.reading ?? null;
}

/** "Use" fills the km and marks it approximate unless the reading is exact and on that date. */
export function nearestReadingUsePrecision(reading: KnownReading, date: string): RecordPrecision {
  return reading.precision === "exact" && reading.dateExact && reading.date === date
    ? "exact"
    : "approximate";
}
