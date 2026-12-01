import {
  coverageLabel,
  expenseCategoryLabel,
  type ExpenseRecord,
  type HistoryFilter,
  type ServiceEventRecord
} from "@mboard/domain";

import {
  formatDateRange,
  formatEuroCentsWithPrecision,
  formatKmWithPrecision
} from "./maintenance-presentation";

/*
 * History list presentation (M5d). Pure and client-safe: the server renders the first page with
 * it and the History list renders the pages it loads from `/api/v1/…/history` with the same code.
 */

type EventRowFields = Pick<
  ServiceEventRecord,
  "occurredOn" | "occurredOnLatest" | "odometerKm" | "odometerPrecision" | "performer" | "coverage"
> & {
  workItems: ReadonlyArray<{ description: string }>;
  expenses: ReadonlyArray<Pick<ExpenseRecord, "amountCents" | "amountPrecision">>;
};

type ExpenseRowFields = Pick<
  ExpenseRecord,
  "occurredOn" | "occurredOnLatest" | "category" | "amountCents" | "amountPrecision" | "description"
>;

/** The fields a History row needs; a full `HistoryEntry` (or its JSON form) satisfies it. */
export type HistoryRowSource =
  | { kind: "event"; key: string; occurredOn: string; event: EventRowFields }
  | { kind: "expense"; key: string; occurredOn: string; expense: ExpenseRowFields };

export type HistoryRowView = {
  key: string;
  /** Year header the row is grouped under: the year of its earliest possible date. */
  year: string;
  date: string;
  title: string;
  meta: string;
};

/** "Engine oil and filter +1 more", or "Service event" without work items. */
export function eventSummary(event: Pick<EventRowFields, "workItems">): string {
  const [first, ...rest] = event.workItems;
  return `${first?.description ?? "Service event"}${rest.length ? ` +${rest.length} more` : ""}`;
}

/** Year of a stored local date; a date range belongs to the year of its earliest date. */
export function historyYear(occurredOn: string): string {
  return occurredOn.slice(0, 4);
}

function eventKm(event: Pick<EventRowFields, "odometerKm" | "odometerPrecision">): string | null {
  return event.odometerKm === null
    ? null
    : formatKmWithPrecision(event.odometerKm, event.odometerPrecision);
}

/**
 * The row's meta line. Events lead with the performer (workshop) when known, otherwise "Service
 * event", then the km, coverage and costs: "Kungla Auto · ≈68,500 km · €448.00". Expenses read
 * "Expense · Category · amount".
 */
export function historyRowMeta(entry: HistoryRowSource): string {
  if (entry.kind === "event") {
    const { event } = entry;
    const covered = coverageLabel(event.coverage);
    const costs = event.expenses.map((expense) =>
      formatEuroCentsWithPrecision(expense.amountCents, expense.amountPrecision)
    );
    return [
      event.performer?.trim() || "Service event",
      eventKm(event),
      covered,
      costs.length ? costs.join(" + ") : covered ? null : "No cost recorded"
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const { expense } = entry;
  return `Expense · ${expenseCategoryLabel(expense.category)} · ${formatEuroCentsWithPrecision(
    expense.amountCents,
    expense.amountPrecision
  )}`;
}

export function historyRowView(entry: HistoryRowSource): HistoryRowView {
  const record = entry.kind === "event" ? entry.event : entry.expense;
  return {
    key: entry.key,
    year: historyYear(entry.occurredOn),
    date: formatDateRange(record.occurredOn, record.occurredOnLatest),
    title:
      entry.kind === "event"
        ? eventSummary(entry.event)
        : (entry.expense.description ?? expenseCategoryLabel(entry.expense.category)),
    meta: historyRowMeta(entry)
  };
}

/**
 * The cost of a timeline entry when it is known (M6 follow-up, Overview "Recent history"): an
 * expense's amount, or the sum of an event's linked expenses when every amount is known ("≈" when
 * any is approximate). `null` when there is no cost or any amount is unknown, so a partial sum is
 * never shown as the cost.
 */
export function historyEntryCost(entry: HistoryRowSource): string | null {
  const amounts =
    entry.kind === "event"
      ? entry.event.expenses
      : [
          { amountCents: entry.expense.amountCents, amountPrecision: entry.expense.amountPrecision }
        ];
  if (amounts.length === 0 || amounts.some((amount) => amount.amountCents === null)) return null;
  const cents = amounts.reduce((sum, amount) => sum + (amount.amountCents ?? 0), 0);
  const approximate = amounts.some((amount) => amount.amountPrecision === "approximate");
  return formatEuroCentsWithPrecision(cents, approximate ? "approximate" : "exact");
}

/** One Overview "Recent history" line: date, title and the cost when known. */
export function recentHistoryLine(entry: HistoryRowSource): {
  date: string;
  title: string;
  cost: string | null;
} {
  const view = historyRowView(entry);
  return { date: view.date, title: view.title, cost: historyEntryCost(entry) };
}

export type HistoryYearGroup<T> = { year: string; rows: T[] };

/**
 * Consecutive rows of the same year, in timeline order. The timeline is sorted newest first by
 * its earliest date, so each year forms exactly one group; pages loaded later continue the last
 * group instead of repeating its header.
 */
export function groupHistoryByYear<T extends { year: string }>(
  rows: readonly T[]
): Array<HistoryYearGroup<T>> {
  const groups: Array<HistoryYearGroup<T>> = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last.year === row.year) last.rows.push(row);
    else groups.push({ year: row.year, rows: [row] });
  }
  return groups;
}

/** The filter as URL search parameters (defaults omitted). */
export function historyFilterParams(filter: HistoryFilter): URLSearchParams {
  const params = new URLSearchParams();
  if (filter.type !== "all") params.set("type", filter.type);
  if (filter.category) params.set("category", filter.category);
  if (filter.from) params.set("from", filter.from);
  if (filter.to) params.set("to", filter.to);
  return params;
}

/** The History page URL for this filter, optionally with an entry selected. */
export function historyHref(filter: HistoryFilter, entryKey?: string): string {
  const params = historyFilterParams(filter);
  if (entryKey) params.set("entry", entryKey);
  const query = params.toString();
  return query ? `/history?${query}` : "/history";
}

/** The paginated History API URL for a filter query (see `historyFilterParams`) and position. */
export function historyApiPath(
  vehicleId: string,
  filterQuery: string,
  cursor: string,
  limit: number
): string {
  const params = new URLSearchParams(filterQuery);
  params.set("cursor", cursor);
  params.set("limit", String(limit));
  return `/api/v1/vehicles/${encodeURIComponent(vehicleId)}/history?${params.toString()}`;
}

const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

function entryCount(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "entry" : "entries"}`;
}

/** The line beside "Show more", for example "Showing 20 of 57 entries". */
export function historyShownLine(shown: number, total: number): string {
  return `Showing ${integer.format(shown)} of ${entryCount(total)}`;
}

/** The polite announcement after "Show more", for example "Loaded 20 more entries. Showing 40 of 57 entries." */
export function historyLoadedAnnouncement(added: number, shown: number, total: number): string {
  const loaded =
    added === 0
      ? "No more entries to load."
      : `Loaded ${integer.format(added)} more ${added === 1 ? "entry" : "entries"}.`;
  return `${loaded} ${historyShownLine(shown, total)}.`;
}
