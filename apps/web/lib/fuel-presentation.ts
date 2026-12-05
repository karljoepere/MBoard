/**
 * Fuel page presentation (M7): chain badges, amounts, litres, months and the chart palette. Times
 * are shown in Europe/Tallinn like everywhere else.
 */
import {
  FUEL_GRADES,
  monthAxis,
  formatPricePerLitre,
  fuelChainInitials,
  fuelChainLabel,
  fuelGradeLabel,
  fuelStationName,
  type FuelChain,
  type FuelGrade
} from "@mboard/domain";

import { formatEuroCents } from "./maintenance-presentation";
import { DISPLAY_TIME_ZONE, formatAbsoluteTime } from "./time-format";

/**
 * Chain badge fills (coloured initials, never logos). Each fill carries near-black ink
 * (`BADGE_INK`) at 5.5:1 or more; Other is a neutral outlined badge with the fuel icon.
 */
export const CHAIN_BADGE_FILLS: Record<Exclude<FuelChain, "other">, string> = {
  circle_k: "#EB6263",
  neste: "#338CED",
  olerex: "#E76624",
  alexela: "#9887EF",
  terminal: "#00A888"
};

export const BADGE_INK = "#0D0F13";

export type ChainBadgeView =
  | { kind: "initials"; initials: string; fill: string; label: string }
  | { kind: "neutral"; label: string };

export function chainBadge(chain: FuelChain): ChainBadgeView {
  const initials = fuelChainInitials(chain);
  return chain === "other" || initials === null
    ? { kind: "neutral", label: fuelChainLabel(chain) }
    : { kind: "initials", initials, fill: CHAIN_BADGE_FILLS[chain], label: fuelChainLabel(chain) };
}

/**
 * Grade series colours for the price chart: the first three dark categorical slots, validated
 * all-pairs on the card surface (#171A21) for colour-vision deficiency and contrast. The colour
 * follows the grade, never its position in the legend.
 */
export const GRADE_COLOURS: Record<FuelGrade, string> = {
  "98": "#338CED",
  "95": "#E76624",
  diesel: "#00A888"
};

/** The single-series colour of the monthly bars (the MBoard accent). */
export const SPENDING_COLOUR = "#67B9EC";

export const GRADE_ORDER: FuelGrade[] = FUEL_GRADES.map((grade) => grade.key);

export { formatEuroCents, formatPricePerLitre, fuelGradeLabel, fuelStationName };

const litresFormat = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

/** "1,234.56 L" from centilitres or litres. */
export function formatLitresTotal(centilitres: number): string {
  return `${litresFormat.format(centilitres / 100)} L`;
}

export function formatRefuelLitres(litres: number): string {
  return `${litresFormat.format(litres)} L`;
}

/** "5 Jun 2026, 10:30" in Europe/Tallinn. */
export function formatRefuelTime(value: Date | string): string {
  return formatAbsoluteTime(value);
}

const monthLong = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC"
});
const monthShort = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC"
});

function monthDate(month: string): Date {
  return new Date(`${month}-01T00:00:00Z`);
}

/** "March 2026". */
export function formatMonthLong(month: string): string {
  return monthLong.format(monthDate(month));
}

/** "Mar 26" for a chart axis. */
export function formatMonthShort(month: string): string {
  return monthShort.format(monthDate(month));
}

const dayShort = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "2-digit",
  timeZone: DISPLAY_TIME_ZONE
});

/** "5 Jun 26" for a chart axis (Europe/Tallinn). */
export function formatDayShort(value: Date | string | number): string {
  return dayShort.format(new Date(value));
}

/** "€1.79" on a price axis (two decimals keep the ticks short). */
export function formatPriceTick(milli: number): string {
  return `€${(milli / 1000).toFixed(2)}`;
}

/** "€120" on a spending axis. */
export function formatEuroTick(cents: number): string {
  return `€${Math.round(cents / 100).toLocaleString("en-GB")}`;
}

/** "3 refuels" / "1 refuel". */
export function refuelCountLabel(count: number): string {
  return `${count.toLocaleString("en-GB")} refuel${count === 1 ? "" : "s"}`;
}

/** The year filter's options: All time, then each year with refuels (newest first). */
export function yearFilterOptions(
  years: readonly number[]
): Array<{ value: string; label: string }> {
  return [
    { value: "", label: "All time" },
    ...years.map((year) => ({ value: String(year), label: String(year) }))
  ];
}

/** `/fuel-consumption` with the year filter (All time has no parameter). */
export function fuelHref(year: number | null): string {
  return year === null ? "/fuel-consumption" : `/fuel-consumption?year=${year}`;
}

/** The refuel list API path with the year filter, cursor and page size. */
export function refuelListApiPath(
  vehicleId: string,
  year: number | null,
  cursor: string,
  limit: number
): string {
  const params = new URLSearchParams();
  if (year !== null) params.set("year", String(year));
  params.set("cursor", cursor);
  params.set("limit", String(limit));
  return `/api/v1/vehicles/${encodeURIComponent(vehicleId)}/refuels?${params.toString()}`;
}

const PRICE_STEPS = [10, 20, 50, 100, 200, 500, 1000];

/**
 * The price axis in thousandths of a euro: whole-cent steps (10, 20, 50 … milli) so every tick
 * label ("€1.78") is exact, about four intervals, and some room above and below the data.
 */
export function priceAxis(values: readonly number[]): {
  domain: [number, number];
  ticks: number[];
} {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const step = PRICE_STEPS.find((candidate) => (high - low) / candidate <= 3) ?? 1000;
  const start = Math.max(0, Math.floor((low - step / 2) / step) * step);
  const end = Math.ceil((high + step / 2) / step) * step;
  const ticks: number[] = [];
  for (let tick = start; tick <= end; tick += step) ticks.push(tick);
  return { domain: [start, end], ticks };
}

/**
 * The time axis of the price chart: the data range with a little room at both ends and `count`
 * evenly spaced ticks inside it (labelled by day), never one tick per refuel.
 */
export function timeAxis(
  times: readonly number[],
  count = 4
): { domain: [number, number]; ticks: number[] } {
  const first = Math.min(...times);
  const last = Math.max(...times);
  const pad = Math.max((last - first) * 0.04, 12 * 3_600_000);
  const domain: [number, number] = [first - pad, last + pad];
  if (last === first) return { domain, ticks: [first] };
  const ticks = Array.from(
    { length: count },
    (_, index) => first + ((last - first) * index) / (count - 1)
  );
  return { domain, ticks };
}

/** A month of spending as the chart and its table receive it (months with refuels only). */
export type MonthlyBar = { month: string; totalCents: number; count: number };

/** A month on the chart axis; a month without refuels has no value (no bar, never €0). */
export type MonthSlot = { month: string; totalCents: number | null; count: number | null };

/** The continuous month axis with each recorded month's values; other months stay empty. */
export function monthSlots(months: readonly MonthlyBar[]): MonthSlot[] {
  const byMonth = new Map(months.map((row) => [row.month, row]));
  return monthAxis(months).map((month) => {
    const row = byMonth.get(month);
    return row ? { ...row } : { month, totalCents: null, count: null };
  });
}

/**
 * A refuel's name for labels and accessible names: its Tallinn time and station, for example
 * "2 Apr 2026, 18:40, Circle K Kvissentali" (the time keeps two refuels on one day apart).
 */
export function refuelName(
  refuelledAt: Date | string,
  station: { chain: FuelChain; location: string }
): string {
  return `${formatRefuelTime(refuelledAt)}, ${fuelStationName(station)}`;
}
