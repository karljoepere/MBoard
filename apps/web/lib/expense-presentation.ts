/**
 * Expenses page presentation (M8, ADR-020). Pure and client-safe. Amounts are EUR cents; an
 * approximate sum carries "≈" and an unknown one is never shown as €0.
 */
import {
  expenseCategoryLabel,
  type AmountSummary,
  type CostPerKm,
  type ExpenseCategory,
  type StatisticsExpense,
  type YearToDateComparison
} from "@mboard/domain";

import { SPENDING_COLOUR, fuelHref } from "./fuel-presentation";
import { historyHref } from "./history-presentation";
import { APPROXIMATE_MARK, formatCalendarDate, formatEuroCents } from "./maintenance-presentation";

export const EXPENSES_PATH = "/statistics-expenses";

export { formatEuroCents };

/** `/statistics-expenses` with the year filter (All time has no parameter). */
export function expensesHref(year: number | null): string {
  return year === null ? EXPENSES_PATH : `${EXPENSES_PATH}?year=${year}`;
}

/** "€1,250.00" or "≈€1,250.00". */
export function formatApproximateEuro(cents: number, approximate: boolean): string {
  return `${approximate ? APPROXIMATE_MARK : ""}${formatEuroCents(cents)}`;
}

/** A sum of known amounts; "Unknown" when the set has no known amount at all. */
export function formatAmountSummary(
  summary: Pick<AmountSummary, "cents" | "knownCount" | "approximate">
): string {
  return summary.knownCount === 0
    ? "Unknown"
    : formatApproximateEuro(summary.cents, summary.approximate);
}

const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

/** "1 expense" / "12 expenses". */
export function expenseCountLabel(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "expense" : "expenses"}`;
}

/** "1 amount unknown, not included" / "3 amounts unknown, not included"; `null` when none. */
export function unknownAmountsLine(unknownCount: number): string | null {
  if (unknownCount === 0) return null;
  return `${integer.format(unknownCount)} ${unknownCount === 1 ? "amount" : "amounts"} unknown, not included`;
}

/**
 * "€610.00 less than by 5 Dec 2025", "≈€20.00 more than by …", "The same as by …"; with
 * "(1 amount unknown, not included)" when either side has unknown amounts (M12h).
 */
export function yearToDateLine(comparison: YearToDateComparison): string {
  const by = `by ${formatCalendarDate(comparison.previousEnd)}`;
  const unknown = unknownAmountsLine(comparison.unknownCount);
  const note = unknown ? ` (${unknown})` : "";
  if (comparison.differenceCents === 0)
    return `${comparison.approximate ? `${APPROXIMATE_MARK}the` : "The"} same as ${by}${note}`;
  const amount = formatApproximateEuro(
    Math.abs(comparison.differenceCents),
    comparison.approximate
  );
  return `${amount} ${comparison.differenceCents < 0 ? "less" : "more"} than ${by}${note}`;
}

/** "45%", or "<1%" for a share that rounds to zero; `null` without a share. */
export function formatShare(sharePercent: number | null, cents: number): string | null {
  if (sharePercent === null) return null;
  return sharePercent === 0 && cents > 0 ? "<1%" : `${sharePercent}%`;
}

/** Bar width in percent of the period total; tiny shares stay visible. */
export function shareBarWidth(cents: number, totalCents: number): number {
  if (totalCents <= 0 || cents <= 0) return 0;
  return Math.max(1, Math.min(100, (cents / totalCents) * 100));
}

function yearRange(year: number | null) {
  return year === null ? { from: null, to: null } : { from: `${year}-01-01`, to: `${year}-12-31` };
}

/**
 * Where a category opens: refuels are listed only on the Fuel page, so a fuel category with
 * refuels goes there (same year); every other category opens History filtered by category and
 * the year's dates.
 */
export function categoryHref(
  category: ExpenseCategory,
  year: number | null,
  hasRefuels: boolean
): string {
  if (category === "fuel" && hasRefuels) return fuelHref(year);
  return historyHref({ type: "all", category, ...yearRange(year) });
}

/**
 * Where one expense opens: a refuel's expense goes to the Fuel page of its year; an expense
 * linked to a service event opens that event in History, a standalone one its own History entry.
 */
export function expenseHref(
  expense: Pick<StatisticsExpense, "id" | "eventId" | "refuelId" | "occurredOn">
): string {
  if (expense.refuelId !== null) return fuelHref(Number(expense.occurredOn.slice(0, 4)));
  return historyHref(
    { type: "all", category: null, from: null, to: null },
    expense.eventId !== null ? `event:${expense.eventId}` : `expense:${expense.id}`
  );
}

/** The expense's own description, or its category. */
export function expenseTitle(expense: Pick<StatisticsExpense, "description" | "category">): string {
  return expense.description?.trim() || expenseCategoryLabel(expense.category);
}

/** Cost of ownership split: the purchase price in a neutral grey, expenses in the page accent. */
export const PURCHASE_COLOUR = "#7A7F8A";
export const EXPENSES_COLOUR = SPENDING_COLOUR;

/**
 * The muted line under a cost-of-ownership amount: its share and context, for example
 * "93% · 1 Jan 2024" or "7% · 6 expenses"; without a share (a €0 total) only the context.
 */
export function ownershipShareLine(
  sharePercent: number | null,
  cents: number,
  context: string | null
): string | null {
  const parts = [formatShare(sharePercent, cents), context].filter(
    (part): part is string => part !== null
  );
  return parts.length ? parts.join(" · ") : null;
}

export type YearBar = {
  year: number;
  /** `null` when every amount of the year is unknown. */
  totalCents: number | null;
  count: number;
  approximate: boolean;
};

export type YearSlot = {
  year: string;
  totalCents: number | null;
  count: number | null;
  approximate: boolean;
};

/**
 * A continuous year axis from the first to the last year with expenses. A year without expenses
 * keeps its place on the axis but has no bar and no value: an untracked year is not a €0 year.
 */
export function yearSlots(years: readonly YearBar[]): YearSlot[] {
  if (years.length === 0) return [];
  const byYear = new Map(years.map((year) => [year.year, year]));
  const first = Math.min(...years.map((year) => year.year));
  const last = Math.max(...years.map((year) => year.year));
  const slots: YearSlot[] = [];
  for (let year = first; year <= last; year += 1) {
    const entry = byYear.get(year);
    slots.push({
      year: String(year),
      totalCents: entry?.totalCents ?? null,
      count: entry?.count ?? null,
      approximate: entry?.approximate ?? false
    });
  }
  return slots;
}

const perKmEuro = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const UNKNOWN_COST_PER_KM_REASON: Record<
  Extract<CostPerKm, { kind: "unknown" }>["reason"],
  string
> = {
  no_acquisition_odometer: "Add the odometer at purchase in My Garage",
  no_reading: "No odometer reading yet",
  no_distance: "No distance recorded since purchase yet",
  no_known_amounts: "No known amounts yet"
};

/**
 * The Cost per km card (M12c), All time only: "€0.35" (or "≈€0.35") with "Recorded costs ÷
 * ≈35,555 km since 8 Jul 2024", or "Unknown" with a short reason. Never €0: below one cent it
 * reads "Less than €0.01". A second line counts the unknown amounts that are left out (M12h).
 */
export function costPerKmPresentation(cost: CostPerKm): { value: string; sublines: string[] } {
  if (cost.kind === "unknown")
    return { value: "Unknown", sublines: [UNKNOWN_COST_PER_KM_REASON[cost.reason]] };
  const euros = cost.centsPerKm / 100;
  const mark = cost.approximate ? APPROXIMATE_MARK : "";
  const value =
    Math.round(cost.centsPerKm) < 1
      ? `${mark}Less than €0.01`
      : `${mark}${perKmEuro.format(euros)}`;
  const distance = `${cost.distanceApproximate ? APPROXIMATE_MARK : ""}${integer.format(cost.distanceKm)} km`;
  const since = cost.sinceOn ? `since ${formatCalendarDate(cost.sinceOn)}` : "since purchase";
  const unknown = unknownAmountsLine(cost.unknownCount);
  return {
    value,
    sublines: [`Recorded costs ÷ ${distance} ${since}`, ...(unknown ? [unknown] : [])]
  };
}
