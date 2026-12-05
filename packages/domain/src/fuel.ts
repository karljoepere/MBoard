/**
 * Milestone 7 — fuel log domain rules (owner decisions of 5 Dec 2026, ADR-019). Everything here is
 * pure. A refuel stores what was paid and how many litres were bought; the price per litre and
 * every statistic are derived on read and never stored. Totals are the totals of what the owner
 * tracked: no consumption, full-to-full or €/km figures are derived from this log.
 */
import { MAINTENANCE_TIME_ZONE, localCalendarDate } from "./maintenance";
import type { VehicleWrite } from "./vehicle-service";

// ---------------------------------------------------------------------------------------------
// Chains, grades and stations

/** The five main Estonian chains plus Other. Badges are coloured initials, never logos. */
export const FUEL_CHAINS = [
  { key: "circle_k", label: "Circle K", initials: "CK" },
  { key: "neste", label: "Neste", initials: "N" },
  { key: "olerex", label: "Olerex", initials: "O" },
  { key: "alexela", label: "Alexela", initials: "A" },
  { key: "terminal", label: "Terminal", initials: "T" },
  { key: "other", label: "Other", initials: null }
] as const;

export type FuelChain = (typeof FUEL_CHAINS)[number]["key"];

export const FUEL_CHAIN_KEYS = FUEL_CHAINS.map(({ key }) => key) as [FuelChain, ...FuelChain[]];

export function fuelChainLabel(chain: FuelChain): string {
  return FUEL_CHAINS.find((entry) => entry.key === chain)?.label ?? chain;
}

/** "CK", "N", "O", "A", "T"; `null` for Other (a neutral badge). */
export function fuelChainInitials(chain: FuelChain): string | null {
  return FUEL_CHAINS.find((entry) => entry.key === chain)?.initials ?? null;
}

export const FUEL_GRADES = [
  { key: "98", label: "98" },
  { key: "95", label: "95" },
  { key: "diesel", label: "Diesel" }
] as const;

export type FuelGrade = (typeof FUEL_GRADES)[number]["key"];

export const FUEL_GRADE_KEYS = FUEL_GRADES.map(({ key }) => key) as [FuelGrade, ...FuelGrade[]];

export function fuelGradeLabel(grade: FuelGrade): string {
  return FUEL_GRADES.find((entry) => entry.key === grade)?.label ?? grade;
}

export type RefuelGradeOptions =
  | { supported: true; grades: FuelGrade[]; defaultGrade: FuelGrade }
  | { supported: false; reason: string };

/**
 * Grades offered for a vehicle's fuel type: gasoline and hybrid offer 98 and 95 (default the
 * preferred grade when it names one of them, else 98); diesel offers Diesel. Electric, other and
 * unset fuel types record no refuels, with the reason shown instead of a form.
 */
export function refuelGradeOptions(
  fuelType: VehicleWrite["fuelType"],
  preferredFuelGrade: string | null
): RefuelGradeOptions {
  if (fuelType === "gasoline" || fuelType === "hybrid") {
    const preferred = (preferredFuelGrade ?? "").replace(/\s+/g, " ");
    const defaultGrade: FuelGrade = /(^|\D)95(\D|$)/.test(preferred) ? "95" : "98";
    return { supported: true, grades: ["98", "95"], defaultGrade };
  }
  if (fuelType === "diesel") return { supported: true, grades: ["diesel"], defaultGrade: "diesel" };
  if (fuelType === "electric")
    return { supported: false, reason: "This vehicle is electric, so it has no refuels." };
  if (fuelType === "other")
    return {
      supported: false,
      reason: "Refuels need a petrol, hybrid or diesel vehicle. This vehicle's fuel type is Other."
    };
  return {
    supported: false,
    reason: "Set the vehicle's fuel type in Settings to record refuels."
  };
}

export function gradeAllowed(options: RefuelGradeOptions, grade: FuelGrade): boolean {
  return options.supported && options.grades.includes(grade);
}

export const FUEL_STATION_LOCATION_MAX = 60;

/** Trims and collapses inner whitespace: the stored form of a station location. */
export function normalizeStationLocation(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** The comparison key of a location: normalized and case-insensitive. */
export function stationLocationKey(text: string): string {
  return normalizeStationLocation(text).toLowerCase();
}

/** A normalized location of 1–60 characters without control characters. */
export function isValidStationLocation(text: string): boolean {
  const normalized = normalizeStationLocation(text);
  return (
    normalized.length >= 1 &&
    normalized.length <= FUEL_STATION_LOCATION_MAX &&
    !/[\u0000-\u001f\u007f]/.test(normalized)
  );
}

export type FuelStationRef = { chain: FuelChain; location: string };

/** "Circle K Kvissentali"; an Other station is named by its location alone. */
export function fuelStationName(station: FuelStationRef): string {
  return station.chain === "other"
    ? station.location
    : `${fuelChainLabel(station.chain)} ${station.location}`;
}

// ---------------------------------------------------------------------------------------------
// Litres, totals and the price per litre

export const REFUEL_LITRES_MAX = 200;
/** €1,000: 200 L at €5/L. A larger total is a typing error, not a refuel. */
export const REFUEL_TOTAL_MAX_CENTS = 100_000;

/** Whole centilitres of a litre amount with at most two decimals; `null` when not representable. */
export function litresToCentilitres(litres: number): number | null {
  if (!Number.isFinite(litres)) return null;
  const centilitres = Math.round(litres * 100);
  return Math.abs(litres * 100 - centilitres) < 1e-6 ? centilitres : null;
}

/** More than 0 and at most 200 litres, with at most two decimals. */
export function isValidRefuelLitres(litres: number): boolean {
  const centilitres = litresToCentilitres(litres);
  return centilitres !== null && centilitres > 0 && centilitres <= REFUEL_LITRES_MAX * 100;
}

export function isValidRefuelTotal(totalCents: number): boolean {
  return Number.isInteger(totalCents) && totalCents > 0 && totalCents <= REFUEL_TOTAL_MAX_CENTS;
}

/**
 * The price paid per litre in thousandths of a euro, rounded half up: cents per centilitre are
 * euros per litre, so the exact ratio is `totalCents / centilitres` and only the final rounding
 * happens. Never stored.
 */
export function pricePerLitreMilli(totalCents: number, centilitres: number): number | null {
  if (!(centilitres > 0) || !(totalCents >= 0)) return null;
  return Math.round((totalCents * 1000) / centilitres);
}

/** "€1.789/L". */
export function formatPricePerLitre(milli: number): string {
  return `€${Math.floor(milli / 1000)}.${String(milli % 1000).padStart(3, "0")}/L`;
}

/** "45.32 L". */
export function formatLitres(litres: number): string {
  return `${litres.toFixed(2)} L`;
}

/** The plain description of a refuel's expense, for example "Circle K Kvissentali, 98, 45.32 L". */
export function refuelExpenseDescription(
  station: FuelStationRef,
  grade: FuelGrade,
  litres: number
): string {
  return `${fuelStationName(station)}, ${fuelGradeLabel(grade)}, ${formatLitres(litres)}`;
}

// ---------------------------------------------------------------------------------------------
// Europe/Tallinn wall time

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** "YYYY-MM-DDTHH:mm" of an instant in `timeZone` (a `datetime-local` value). */
export function zonedDateTimeInputValue(instant: Date, timeZone = MAINTENANCE_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function zoneOffsetMs(instant: number, timeZone: string): number {
  const local = zonedDateTimeInputValue(new Date(instant), timeZone);
  const match = LOCAL_DATE_TIME.exec(local);
  if (!match) return 0;
  const [, y, mo, d, h, mi] = match.map(Number) as [number, number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  return wall - Math.floor(instant / 60_000) * 60_000;
}

/**
 * The instant of a wall time in `timeZone` ("YYYY-MM-DDTHH:mm"). An ambiguous time (the repeated
 * hour when clocks go back) resolves to the earlier instant; a time in the skipped hour (clocks go
 * forward) is read with the offset before the change, so it lands one hour later on the clock.
 */
export function zonedDateTimeToInstant(
  local: string,
  timeZone = MAINTENANCE_TIME_ZONE
): Date | null {
  const match = LOCAL_DATE_TIME.exec(local);
  if (!match) return null;
  const [, y, mo, d, h, mi] = match.map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(wall).getUTCDate() !== d) return null;
  const day = 86_400_000;
  const before = zoneOffsetMs(wall - day, timeZone);
  const after = zoneOffsetMs(wall + day, timeZone);
  const candidates = [...new Set([before, after])]
    .map((offset) => wall - offset)
    .filter((instant) => zonedDateTimeInputValue(new Date(instant), timeZone) === local)
    .sort((a, b) => a - b);
  return new Date(candidates[0] ?? wall - before);
}

// ---------------------------------------------------------------------------------------------
// Records and derived statistics

export type FuelStationRecord = FuelStationRef & {
  id: string;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
};

/** A station with the owner's refuel count over all vehicles and the latest refuel time. */
export type FuelStationUsage = {
  station: FuelStationRecord;
  refuelCount: number;
  lastRefuelledAt: Date | null;
};

export type RefuelRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  stationId: string;
  /** UTC instant; local dates and months are Europe/Tallinn. */
  refuelledAt: Date;
  grade: FuelGrade;
  /** At most two decimals. */
  litres: number;
  totalCents: number;
  /** The refuel's own `fuel` expense. */
  expenseId: string;
  createdAt: Date;
  updatedAt: Date;
};

type Amounts = Pick<RefuelRecord, "litres" | "totalCents">;

export type FuelSummary = {
  totalCents: number;
  centilitres: number;
  count: number;
  /** Weighted: Σ totals / Σ litres; `null` without refuels. */
  averageMilli: number | null;
};

export function summarizeRefuels(refuels: readonly Amounts[]): FuelSummary {
  let totalCents = 0;
  let centilitres = 0;
  for (const refuel of refuels) {
    totalCents += refuel.totalCents;
    centilitres += litresToCentilitres(refuel.litres) ?? 0;
  }
  return {
    totalCents,
    centilitres,
    count: refuels.length,
    averageMilli: refuels.length > 0 ? pricePerLitreMilli(totalCents, centilitres) : null
  };
}

export function refuelPriceMilli(refuel: Amounts): number | null {
  const centilitres = litresToCentilitres(refuel.litres);
  return centilitres === null ? null : pricePerLitreMilli(refuel.totalCents, centilitres);
}

/** The Europe/Tallinn calendar year of an instant. */
export function refuelYear(instant: Date): number {
  return Number(localCalendarDate(instant).slice(0, 4));
}

/** The Europe/Tallinn month of an instant, "YYYY-MM". */
export function refuelMonth(instant: Date): string {
  return localCalendarDate(instant).slice(0, 7);
}

/** Years with at least one refuel, newest first. */
export function refuelYears(refuels: readonly Pick<RefuelRecord, "refuelledAt">[]): number[] {
  return [...new Set(refuels.map((refuel) => refuelYear(refuel.refuelledAt)))].sort(
    (a, b) => b - a
  );
}

/** `null` is All time. */
export function filterRefuelsByYear<T extends Pick<RefuelRecord, "refuelledAt">>(
  refuels: readonly T[],
  year: number | null
): T[] {
  return year === null
    ? [...refuels]
    : refuels.filter((refuel) => refuelYear(refuel.refuelledAt) === year);
}

export type StationRanking = {
  stationId: string;
  refuelCount: number;
  totalCents: number;
  lastRefuelledAt: Date;
};

/** Top stations by number of refuels, ties by amount spent, then the most recent refuel. */
export function topStations(
  refuels: readonly Pick<RefuelRecord, "stationId" | "totalCents" | "refuelledAt">[],
  limit = 3
): StationRanking[] {
  const byStation = new Map<string, StationRanking>();
  for (const refuel of refuels) {
    const entry = byStation.get(refuel.stationId);
    if (entry) {
      entry.refuelCount += 1;
      entry.totalCents += refuel.totalCents;
      if (refuel.refuelledAt > entry.lastRefuelledAt) entry.lastRefuelledAt = refuel.refuelledAt;
    } else
      byStation.set(refuel.stationId, {
        stationId: refuel.stationId,
        refuelCount: 1,
        totalCents: refuel.totalCents,
        lastRefuelledAt: refuel.refuelledAt
      });
  }
  return [...byStation.values()]
    .sort(
      (a, b) =>
        b.refuelCount - a.refuelCount ||
        b.totalCents - a.totalCents ||
        b.lastRefuelledAt.getTime() - a.lastRefuelledAt.getTime() ||
        a.stationId.localeCompare(b.stationId)
    )
    .slice(0, limit);
}

/**
 * The form's station chips: up to four of the owner's stations with refuels, by number of refuels,
 * ties by the most recent refuel, then by name.
 */
export function stationChips(usages: readonly FuelStationUsage[], limit = 4): FuelStationRecord[] {
  return usages
    .filter((usage) => usage.refuelCount > 0)
    .sort(
      (a, b) =>
        b.refuelCount - a.refuelCount ||
        (b.lastRefuelledAt?.getTime() ?? 0) - (a.lastRefuelledAt?.getTime() ?? 0) ||
        fuelStationName(a.station).localeCompare(fuelStationName(b.station)) ||
        a.station.id.localeCompare(b.station.id)
    )
    .slice(0, limit)
    .map((usage) => usage.station);
}

export type MonthlySpending = { month: string; totalCents: number; count: number };

function nextMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  return index === 12
    ? `${String(year + 1).padStart(4, "0")}-01`
    : `${month.slice(0, 4)}-${String(index + 1).padStart(2, "0")}`;
}

/**
 * Spending per Europe/Tallinn month, only for months with refuels, oldest first. A month without
 * a recorded refuel has no value at all (never €0); `monthAxis` gives the continuous axis.
 */
export function monthlySpending(
  refuels: readonly Pick<RefuelRecord, "refuelledAt" | "totalCents">[]
): MonthlySpending[] {
  const totals = new Map<string, MonthlySpending>();
  for (const refuel of refuels) {
    const month = refuelMonth(refuel.refuelledAt);
    const entry = totals.get(month) ?? { month, totalCents: 0, count: 0 };
    entry.totalCents += refuel.totalCents;
    entry.count += 1;
    totals.set(month, entry);
  }
  return [...totals.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * Every month ("YYYY-MM") from the first to the last of the given months, so a chart keeps a true
 * time axis; months in between carry no data. Nothing before the first or after the last.
 */
export function monthAxis(months: readonly { month: string }[]): string[] {
  const sorted = months.map((entry) => entry.month).sort();
  const first = sorted[0];
  const last = sorted.at(-1);
  if (first === undefined || last === undefined) return [];
  const axis: string[] = [];
  for (let month = first; month <= last; month = nextMonth(month)) axis.push(month);
  return axis;
}

export type PricePoint = {
  refuelId: string;
  refuelledAt: Date;
  grade: FuelGrade;
  priceMilli: number;
};

/** The price paid per refuel, oldest first. */
export function pricePoints(
  refuels: readonly Pick<RefuelRecord, "id" | "refuelledAt" | "grade" | "litres" | "totalCents">[]
): PricePoint[] {
  return refuels
    .map((refuel) => ({
      refuelId: refuel.id,
      refuelledAt: refuel.refuelledAt,
      grade: refuel.grade,
      priceMilli: refuelPriceMilli(refuel) ?? 0
    }))
    .sort(
      (a, b) =>
        a.refuelledAt.getTime() - b.refuelledAt.getTime() || a.refuelId.localeCompare(b.refuelId)
    );
}

/** Monthly bars are shown only across at least two months; one month is already the summary. */
export function monthlyChartMeaningful(months: readonly MonthlySpending[]): boolean {
  // At least two months with refuels.
  return months.length >= 2;
}

/** A price line needs at least two refuels. */
export function priceChartMeaningful(points: readonly PricePoint[]): boolean {
  return points.length >= 2;
}

// ---------------------------------------------------------------------------------------------
// Refuel list paging (newest first)

export const REFUEL_PAGE_SIZE = 20;
export const REFUEL_PAGE_MAX = 100;

export type RefuelSortKey = { refuelledAtMs: number; id: string };

/** Newest refuel first; the id (descending) breaks ties at the same instant. */
export function compareRefuelsNewestFirst(
  a: Pick<RefuelRecord, "refuelledAt" | "id">,
  b: Pick<RefuelRecord, "refuelledAt" | "id">
): number {
  return (
    b.refuelledAt.getTime() - a.refuelledAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}

const REFUEL_CURSOR = /^r1_(\d{1,15})_([0-9a-f-]{36})$/;

export function encodeRefuelCursor(refuel: Pick<RefuelRecord, "refuelledAt" | "id">): string {
  return `r1_${refuel.refuelledAt.getTime()}_${refuel.id}`;
}

export function decodeRefuelCursor(cursor: string): RefuelSortKey | null {
  const match = REFUEL_CURSOR.exec(cursor);
  if (!match) return null;
  return { refuelledAtMs: Number(match[1]), id: match[2] as string };
}

export function paginateRefuels<T extends Pick<RefuelRecord, "refuelledAt" | "id">>(
  sorted: readonly T[],
  after: RefuelSortKey | null,
  limit: number
): { entries: T[]; nextCursor: string | null } {
  const start =
    after === null
      ? 0
      : sorted.findIndex(
          (refuel) =>
            compareRefuelsNewestFirst(refuel, {
              refuelledAt: new Date(after.refuelledAtMs),
              id: after.id
            }) > 0
        );
  if (start === -1) return { entries: [], nextCursor: null };
  const entries = sorted.slice(start, start + limit);
  const last = entries.at(-1);
  return {
    entries,
    nextCursor: last && start + entries.length < sorted.length ? encodeRefuelCursor(last) : null
  };
}

/** A short fingerprint of a refuel list, so loaded pages are refetched after an edit. */
export function refuelListVersion(
  refuels: readonly Pick<RefuelRecord, "id" | "updatedAt">[]
): string {
  let hash = 0x811c9dc5;
  for (const refuel of refuels) {
    const text = `${refuel.id}@${refuel.updatedAt.getTime()}|`;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return `${refuels.length.toString(36)}-${hash.toString(36)}`;
}
