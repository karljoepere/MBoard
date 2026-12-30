/**
 * Milestone 8 — expense statistics (ADR-020). Pure functions over the vehicle's canonical expense
 * rows, refuel-owned fuel expenses included. Everything is derived on read and nothing is stored.
 * Money is in EUR cents; dates are the stored Europe/Tallinn calendar dates (`YYYY-MM-DD`).
 *
 * Rules:
 * - A period is All time (`year === null`) or one calendar year; membership uses `occurredOn`
 *   (the earliest possible date).
 * - Unknown amounts (`amountCents === null`) are never counted as zero: sums use known amounts
 *   and report how many are unknown.
 * - A sum is approximate ("≈") when it includes an approximate amount, or an expense whose date
 *   range (`occurredOn` … `occurredOnLatest`) reaches past the end of the period.
 * - Previous-owner work never carries expenses (database FK, ADR-017); rows that would belong to
 *   a previous-owner event are still dropped here as a guard.
 * - The purchase price is never part of a total, average, category or year; it appears only in
 *   the separate cost of ownership.
 */
import {
  EXPENSE_CATEGORIES,
  daysBetween,
  type ExpenseCategory,
  type ExpenseRecord,
  type OwnershipScope
} from "./maintenance";

/** One canonical expense row as the statistics read it. */
export type StatisticsExpense = Pick<
  ExpenseRecord,
  | "id"
  | "occurredOn"
  | "occurredOnLatest"
  | "category"
  | "amountCents"
  | "amountPrecision"
  | "description"
  | "eventId"
  | "createdAt"
> & {
  /** The refuel that owns this expense (M7), or `null` for any other expense. */
  refuelId: string | null;
  /** The ownership scope of the linked event, or `null` without an event. */
  eventOwnershipScope: OwnershipScope | null;
};

/** Average month length (365.25 ÷ 12) used to turn owned days into months. */
export const DAYS_PER_MONTH = 30.4375;
export const BIGGEST_EXPENSES_LIMIT = 5;

/** A closed range of calendar dates; `null` bounds are open (All time). */
export type ExpensePeriod = { start: string | null; end: string | null };

export type AmountSummary = {
  /** Sum of the known amounts. */
  cents: number;
  /** Rows in the set, whether or not their amount is known. */
  count: number;
  knownCount: number;
  unknownCount: number;
  /** An approximate amount or a date range past the period end is included. */
  approximate: boolean;
};

/** Drops anything that belongs to a previous owner's event (guard; the database forbids it). */
export function ownerPeriodExpenses<T extends Pick<StatisticsExpense, "eventOwnershipScope">>(
  rows: readonly T[]
): T[] {
  return rows.filter((row) => row.eventOwnershipScope !== "previous_owner");
}

export function calendarYear(date: string): number {
  return Number(date.slice(0, 4));
}

/** Years that have at least one expense, newest first. */
export function expenseYears(rows: readonly Pick<StatisticsExpense, "occurredOn">[]): number[] {
  return [...new Set(rows.map((row) => calendarYear(row.occurredOn)))].sort((a, b) => b - a);
}

export function expensePeriod(year: number | null): ExpensePeriod {
  return year === null
    ? { start: null, end: null }
    : { start: `${year}-01-01`, end: `${year}-12-31` };
}

export function inPeriod(
  row: Pick<StatisticsExpense, "occurredOn">,
  period: ExpensePeriod
): boolean {
  if (period.start !== null && row.occurredOn < period.start) return false;
  if (period.end !== null && row.occurredOn > period.end) return false;
  return true;
}

/** The row's latest possible date lies after the period end (membership uses the earliest). */
export function crossesPeriodEnd(
  row: Pick<StatisticsExpense, "occurredOnLatest">,
  period: ExpensePeriod
): boolean {
  return period.end !== null && row.occurredOnLatest !== null && row.occurredOnLatest > period.end;
}

export function filterByPeriod<T extends Pick<StatisticsExpense, "occurredOn">>(
  rows: readonly T[],
  period: ExpensePeriod
): T[] {
  return rows.filter((row) => inPeriod(row, period));
}

/** Sums rows that are already in `period`; `period` decides only the boundary "≈". */
export function summarizeAmounts(
  rows: readonly Pick<StatisticsExpense, "amountCents" | "amountPrecision" | "occurredOnLatest">[],
  period: ExpensePeriod
): AmountSummary {
  let cents = 0;
  let knownCount = 0;
  let approximate = false;
  for (const row of rows) {
    if (row.amountCents === null) continue;
    cents += row.amountCents;
    knownCount += 1;
    if (row.amountPrecision === "approximate" || crossesPeriodEnd(row, period)) approximate = true;
  }
  return {
    cents,
    count: rows.length,
    knownCount,
    unknownCount: rows.length - knownCount,
    approximate
  };
}

/**
 * Days the owner had the car within the period, both ends inclusive: from the later of the period
 * start and the acquisition date to the earlier of the period end and today. Without an
 * acquisition date the period alone counts; All time then starts at the earliest expense.
 * `null` when no day of the period was owned (or All time has no start at all).
 */
export function ownedDaysInPeriod(input: {
  period: ExpensePeriod;
  acquiredOn: string | null;
  today: string;
  earliestExpenseOn: string | null;
}): number | null {
  const { period, acquiredOn, today } = input;
  let start = period.start ?? acquiredOn ?? input.earliestExpenseOn;
  if (start === null) return null;
  if (acquiredOn !== null && acquiredOn > start) start = acquiredOn;
  const end = period.end !== null && period.end < today ? period.end : today;
  const days = daysBetween(start, end) + 1;
  return days > 0 ? days : null;
}

/** Total ÷ (owned days ÷ 30.4375), rounded half-up to whole cents. */
export function averagePerMonthCents(totalCents: number, ownedDays: number): number {
  return Math.round((totalCents * DAYS_PER_MONTH) / ownedDays);
}

/** The same calendar day one year earlier; 29 February becomes 28 February. */
export function sameDayLastYear(date: string): string {
  const year = calendarYear(date) - 1;
  const monthDay = date.slice(5);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return `${year}-${monthDay === "02-29" && !leap ? "02-28" : monthDay}`;
}

export type YearToDateComparison = {
  currentCents: number;
  previousCents: number;
  /** current − previous: negative = less than last year. */
  differenceCents: number;
  /** The last day of last year's range ("by 5 Dec 2025"). */
  previousEnd: string;
  approximate: boolean;
  /** Unknown amounts of both ranges; they are in neither sum (M12h). */
  unknownCount: number;
};

/**
 * This year so far against the same range last year. Only for the current year, and only when the
 * car was owned for the whole of last year's range (acquired on or before 1 January last year);
 * an unknown acquisition date cannot show that, so the comparison is hidden. It is hidden too when
 * either range has no known amount (M12h): nothing recorded, or only unknown amounts, is not €0.
 */
export function yearToDateComparison(input: {
  rows: readonly StatisticsExpense[];
  year: number | null;
  today: string;
  acquiredOn: string | null;
}): YearToDateComparison | null {
  const { year, today, acquiredOn } = input;
  if (year === null || year !== calendarYear(today)) return null;
  const previousStart = `${year - 1}-01-01`;
  if (acquiredOn === null || acquiredOn > previousStart) return null;
  const currentRange = { start: `${year}-01-01`, end: today };
  const previousRange = { start: previousStart, end: sameDayLastYear(today) };
  const current = summarizeAmounts(filterByPeriod(input.rows, currentRange), currentRange);
  const previous = summarizeAmounts(filterByPeriod(input.rows, previousRange), previousRange);
  if (previous.knownCount === 0 || current.knownCount === 0) return null;
  return {
    currentCents: current.cents,
    previousCents: previous.cents,
    differenceCents: current.cents - previous.cents,
    previousEnd: previousRange.end,
    approximate: current.approximate || previous.approximate,
    unknownCount: current.unknownCount + previous.unknownCount
  };
}

export type CategoryTotal = AmountSummary & {
  category: ExpenseCategory;
  /** Whole-percent share of the period's known total (largest remainder, sums to 100). */
  sharePercent: number | null;
  /** Some of the category's expenses are refuels (they are listed on the Fuel page). */
  hasRefuels: boolean;
};

/**
 * Integer percentages of `values` that sum to exactly 100 (largest remainder; ties by position).
 * Returns `null` for every value when the total is not positive.
 */
export function wholePercentShares(values: readonly number[]): Array<number | null> {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => null);
  const exact = values.map((value) => (value * 100) / total);
  const shares = exact.map(Math.floor);
  let missing = 100 - shares.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (missing <= 0) break;
    shares[index] = (shares[index] ?? 0) + 1;
    missing -= 1;
  }
  return shares;
}

const CATEGORY_ORDER = new Map(EXPENSE_CATEGORIES.map((entry, index) => [entry.key, index]));

/**
 * One entry per category with expenses in the period: largest known amount first (ties in
 * catalogue order); categories whose amounts are all unknown come last without a share.
 */
export function categoryTotals(
  rows: readonly StatisticsExpense[],
  period: ExpensePeriod
): CategoryTotal[] {
  const groups = new Map<ExpenseCategory, StatisticsExpense[]>();
  for (const row of rows) groups.set(row.category, [...(groups.get(row.category) ?? []), row]);
  const totals = [...groups.entries()]
    .map(([category, group]) => ({
      ...summarizeAmounts(group, period),
      category,
      hasRefuels: group.some((row) => row.refuelId !== null)
    }))
    .sort(
      (a, b) =>
        Number(b.knownCount > 0) - Number(a.knownCount > 0) ||
        b.cents - a.cents ||
        (CATEGORY_ORDER.get(a.category) ?? 0) - (CATEGORY_ORDER.get(b.category) ?? 0)
    );
  const shares = wholePercentShares(totals.map((total) => total.cents));
  return totals.map((total, index) => ({
    ...total,
    sharePercent: total.knownCount > 0 ? (shares[index] ?? null) : null
  }));
}

/** The largest known amounts; ties by the newer date, then the newer record. */
export function biggestExpenses<T extends StatisticsExpense>(
  rows: readonly T[],
  limit = BIGGEST_EXPENSES_LIMIT
): Array<T & { amountCents: number }> {
  return rows
    .filter((row): row is T & { amountCents: number } => row.amountCents !== null)
    .sort(
      (a, b) =>
        b.amountCents - a.amountCents ||
        (a.occurredOn < b.occurredOn ? 1 : a.occurredOn > b.occurredOn ? -1 : 0) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    )
    .slice(0, limit);
}

export type YearTotal = AmountSummary & { year: number };

/** Each year with expenses, oldest first; "≈" also when a date range reaches into the next year. */
export function yearlyTotals(rows: readonly StatisticsExpense[]): YearTotal[] {
  return [...expenseYears(rows)].reverse().map((year) => {
    const period = expensePeriod(year);
    return { year, ...summarizeAmounts(filterByPeriod(rows, period), period) };
  });
}

/** The per-year chart needs at least two years with expenses. */
export function yearlyChartMeaningful(years: readonly YearTotal[]): boolean {
  return years.length >= 2;
}

export type CostOfOwnership = {
  purchaseCents: number;
  expensesCents: number;
  totalCents: number;
  approximate: boolean;
  /** Whole-percent split of the total (largest remainder, sums to 100); `null` for a €0 total. */
  purchaseSharePercent: number | null;
  expensesSharePercent: number | null;
  /** Expenses whose (known) amount is in `expensesCents`. */
  expenseCount: number;
  /** Expenses without a known amount; they are not in the total (M12h). */
  unknownCount: number;
};

/** Purchase price + recorded expenses; `null` without a purchase price. */
export function costOfOwnership(
  purchaseCents: number | null,
  expenses: AmountSummary
): CostOfOwnership | null {
  if (purchaseCents === null) return null;
  const [purchaseSharePercent = null, expensesSharePercent = null] = wholePercentShares([
    purchaseCents,
    expenses.cents
  ]);
  return {
    purchaseCents,
    expensesCents: expenses.cents,
    totalCents: purchaseCents + expenses.cents,
    approximate: expenses.approximate,
    purchaseSharePercent,
    expensesSharePercent,
    expenseCount: expenses.knownCount,
    unknownCount: expenses.unknownCount
  };
}

/**
 * Cost per km (M12c, owner's request of 26 Dec 2026), All time only: the expenses that make up All
 * time's Total spent (refuels included; the purchase price and previous owners' work excluded, as
 * there) divided by the distance driven since the purchase, latest odometer reading − the
 * vehicle's acquisition odometer. Only what is recorded counts.
 *
 * - "≈" when the latest reading is approximate or any included amount is approximate. The
 *   acquisition odometer has no precision field (no migration in M12c), so it counts as exact.
 * - Unknown, with a reason, when the acquisition odometer or every reading is missing, when the
 *   distance is not positive, or when no amount is known: never €0 and never a division by a guess.
 * - `centsPerKm` is unrounded; presentation rounds it.
 */
export type CostPerKm =
  | {
      kind: "known";
      centsPerKm: number;
      totalCents: number;
      distanceKm: number;
      /** The distance rests on an approximate reading. */
      distanceApproximate: boolean;
      /** The distance or an included amount is approximate. */
      approximate: boolean;
      /** The purchase date the distance counts from, when recorded. */
      sinceOn: string | null;
      /** Expenses without a known amount; they are not in the cost (M12h). */
      unknownCount: number;
    }
  | {
      kind: "unknown";
      reason: "no_acquisition_odometer" | "no_reading" | "no_distance" | "no_known_amounts";
    };

export type CostPerKmReading = { km: number; precision: string };

export function costPerKm(input: {
  total: AmountSummary;
  acquisitionKm: number | null;
  acquiredOn: string | null;
  latestReading: CostPerKmReading | null;
}): CostPerKm {
  if (input.acquisitionKm === null) return { kind: "unknown", reason: "no_acquisition_odometer" };
  if (input.latestReading === null) return { kind: "unknown", reason: "no_reading" };
  const distanceKm = input.latestReading.km - input.acquisitionKm;
  if (!(distanceKm > 0)) return { kind: "unknown", reason: "no_distance" };
  if (input.total.knownCount === 0) return { kind: "unknown", reason: "no_known_amounts" };
  const distanceApproximate = input.latestReading.precision === "approximate";
  return {
    kind: "known",
    centsPerKm: input.total.cents / distanceKm,
    totalCents: input.total.cents,
    distanceKm,
    distanceApproximate,
    approximate: distanceApproximate || input.total.approximate,
    sinceOn: input.acquiredOn,
    unknownCount: input.total.unknownCount
  };
}

export type ExpenseStatistics = {
  /** `null` is All time. */
  year: number | null;
  /** Years with expenses, newest first. */
  years: number[];
  total: AmountSummary;
  /** `null` when no owned day lies in the period (or nothing is known). */
  averagePerMonth: { cents: number; ownedDays: number; approximate: boolean } | null;
  comparison: YearToDateComparison | null;
  categories: CategoryTotal[];
  biggest: Array<StatisticsExpense & { amountCents: number }>;
  /** All time only, and only with at least two years. */
  yearly: YearTotal[] | null;
  /** All time only, and only with a purchase price. */
  ownership: CostOfOwnership | null;
  /** All time only (per-year distance isn't reliable yet); `null` in a year view. */
  costPerKm: CostPerKm | null;
};

export function buildExpenseStatistics(input: {
  rows: readonly StatisticsExpense[];
  year: number | null;
  today: string;
  acquiredOn: string | null;
  acquisitionPriceCents: number | null;
  /** M12c: the vehicle's acquisition odometer and its latest accepted reading (Cost per km). */
  acquisitionKm?: number | null;
  latestReading?: CostPerKmReading | null;
}): ExpenseStatistics {
  const all = ownerPeriodExpenses(input.rows);
  const period = expensePeriod(input.year);
  const rows = filterByPeriod(all, period);
  const total = summarizeAmounts(rows, period);
  const earliestExpenseOn = all.reduce<string | null>(
    (earliest, row) => (earliest === null || row.occurredOn < earliest ? row.occurredOn : earliest),
    null
  );
  const ownedDays =
    total.knownCount > 0
      ? ownedDaysInPeriod({
          period,
          acquiredOn: input.acquiredOn,
          today: input.today,
          earliestExpenseOn
        })
      : null;
  const yearly = input.year === null ? yearlyTotals(all) : null;
  return {
    year: input.year,
    years: expenseYears(all),
    total,
    averagePerMonth:
      ownedDays === null
        ? null
        : {
            cents: averagePerMonthCents(total.cents, ownedDays),
            ownedDays,
            approximate: total.approximate
          },
    comparison: yearToDateComparison({
      rows: all,
      year: input.year,
      today: input.today,
      acquiredOn: input.acquiredOn
    }),
    categories: categoryTotals(rows, period),
    biggest: biggestExpenses(rows),
    yearly: yearly && yearlyChartMeaningful(yearly) ? yearly : null,
    ownership: input.year === null ? costOfOwnership(input.acquisitionPriceCents, total) : null,
    costPerKm:
      input.year === null
        ? costPerKm({
            total,
            acquisitionKm: input.acquisitionKm ?? null,
            acquiredOn: input.acquiredOn,
            latestReading: input.latestReading ?? null
          })
        : null
  };
}
