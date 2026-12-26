import {
  isDateRange,
  lastPerformedDateApproximate,
  lastPerformedKmApproximate,
  type DueEvaluation,
  type DueStatus,
  type HistoryFilter,
  type LastPerformed,
  type RecordPrecision,
  type RecordedCostSummary,
  type ScheduleIntervals
} from "@mboard/domain";

import { measurementStamp, type MeasurementStamp } from "./time-format";

const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const euro = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" });
// Calendar dates are rendered in UTC so a stored local date never shifts by a time zone.
const calendarFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeZone: "UTC"
});

export function formatKm(km: number): string {
  return `${integer.format(km)} km`;
}

/** EUR cents for display; an unknown amount is never shown as zero. */
export function formatEuroCents(cents: number | null): string {
  return cents === null ? "Amount unknown" : euro.format(cents / 100);
}

/** A stored local calendar date (YYYY-MM-DD), for example "2 May 2026". */
export function formatCalendarDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : calendarFormatter.format(date);
}

/** Marks an approximate value; exact values are shown unchanged. */
export const APPROXIMATE_MARK = "≈";

/** Odometer for display: "61,500 km" or, when approximate, "≈61,500 km". */
export function formatKmWithPrecision(km: number, precision: RecordPrecision | null): string {
  return `${precision === "approximate" ? APPROXIMATE_MARK : ""}${formatKm(km)}`;
}

/** Amount for display: "€1,040.00", "≈€1,040.00" when approximate, or "Amount unknown". */
export function formatEuroCentsWithPrecision(
  cents: number | null,
  precision: RecordPrecision
): string {
  if (cents === null) return formatEuroCents(null);
  return `${precision === "approximate" ? APPROXIMATE_MARK : ""}${formatEuroCents(cents)}`;
}

const monthFormatter = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });
const dayMonthFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC"
});

type DateParts = { year: number; month: number; day: number; utc: Date };

function dateParts(value: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const utc = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(utc.getTime())) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), utc };
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * A record's date (earliest possible day plus an optional latest possible day): an exact day
 * "6 Nov 2024"; a whole calendar month "Dec 2024"; a whole calendar year "2025"; whole months
 * "Mar–May 2025" or "Dec 2024–Feb 2025"; whole years "2023–2024"; otherwise a day range such
 * as "10–20 Mar 2025", "28 Mar–3 Apr 2025" or "28 Dec 2024–3 Jan 2025".
 */
export function formatDateRange(occurredOn: string, latest: string | null): string {
  if (!isDateRange(occurredOn, latest) || latest === null) return formatCalendarDate(occurredOn);
  const start = dateParts(occurredOn);
  const end = dateParts(latest);
  if (!start || !end) return `${occurredOn}–${latest}`;
  const month = (parts: DateParts) => monthFormatter.format(parts.utc);
  const dayMonth = (parts: DateParts) => dayMonthFormatter.format(parts.utc);
  const wholeMonths = start.day === 1 && end.day === lastDayOfMonth(end.year, end.month);
  if (wholeMonths) {
    if (start.month === 1 && end.month === 12)
      return start.year === end.year ? String(start.year) : `${start.year}–${end.year}`;
    if (start.year === end.year)
      return start.month === end.month
        ? `${month(start)} ${start.year}`
        : `${month(start)}–${month(end)} ${start.year}`;
    return `${month(start)} ${start.year}–${month(end)} ${end.year}`;
  }
  if (start.year === end.year)
    return start.month === end.month
      ? `${start.day}–${end.day} ${month(start)} ${start.year}`
      : `${dayMonth(start)}–${dayMonth(end)} ${start.year}`;
  return `${dayMonth(start)} ${start.year}–${dayMonth(end)} ${end.year}`;
}

export function dueStatusLabel(status: DueStatus): string {
  switch (status) {
    case "overdue":
      return "Overdue";
    case "due":
      return "Due";
    case "approaching":
      return "Approaching";
    case "ok":
      return "OK";
    case "unknown":
      return "Unknown";
  }
}

function plural(count: number, noun: string): string {
  return `${integer.format(count)} ${noun}${count === 1 ? "" : "s"}`;
}

export function intervalText(schedule: Pick<ScheduleIntervals, "intervalKm" | "intervalMonths">) {
  const parts = [
    schedule.intervalKm !== null ? formatKm(schedule.intervalKm) : null,
    schedule.intervalMonths !== null ? plural(schedule.intervalMonths, "month") : null
  ].filter((part): part is string => part !== null);
  return `Every ${parts.join(" or ")}`;
}

/**
 * One line per configured dimension: next due plus remaining or overdue amount. When the last
 * performed work has an approximate odometer (or a date range), that dimension's next due and
 * remaining values are marked "≈" (M5c); date arithmetic uses the earliest possible date.
 */
export function dueDetailLines(
  evaluation: DueEvaluation,
  /**
   * "dot": "Next at 65,000 km · 1,000 km remaining" (Maintenance). "brackets": "Next at
   * 65,000 km (1,000 km remaining)" for the Overview cards, which use no " · " separators (M6).
   */
  style: "dot" | "brackets" = "dot"
): string[] {
  const lines: string[] = [];
  const join = (main: string, detail: string) =>
    style === "dot" ? `${main} · ${detail}` : `${main} (${detail})`;
  const { distance, time } = evaluation;
  const km = lastPerformedKmApproximate(evaluation.lastPerformed) ? APPROXIMATE_MARK : "";
  const day = lastPerformedDateApproximate(evaluation.lastPerformed) ? APPROXIMATE_MARK : "";
  if (distance.state === "known")
    lines.push(
      join(
        `Next at ${km}${formatKm(distance.nextDueKm)}`,
        distance.remainingKm < 0
          ? `${km}${formatKm(-distance.remainingKm)} overdue`
          : distance.remainingKm === 0
            ? `${km ? "≈" : ""}due now`
            : `${km}${formatKm(distance.remainingKm)} remaining`
      )
    );
  else if (distance.state === "unknown")
    lines.push(
      distance.reason === "no_current_odometer"
        ? join(`Next at ${km}${formatKm(distance.nextDueKm)}`, "current odometer unknown")
        : distance.reason === "odometer_older_than_last_service"
          ? "Distance unknown — the latest odometer reading is older than the last service"
          : "Distance: no baseline km — set a baseline or log the work"
    );
  if (time.state === "known")
    lines.push(
      join(
        `Next by ${day}${formatCalendarDate(time.nextDueOn)}`,
        time.remainingDays < 0
          ? `${day}${plural(-time.remainingDays, "day")} overdue`
          : time.remainingDays === 0
            ? `${day ? "≈" : ""}due today`
            : `${day}${plural(time.remainingDays, "day")} remaining`
      )
    );
  else if (time.state === "unknown")
    lines.push("Time: no baseline date — set a baseline or log the work");
  return lines;
}

/** The known date and km of the last performed work, each with its "≈" (M5c). */
function lastPerformedParts(last: LastPerformed): string[] {
  return [
    last.date !== null
      ? lastPerformedDateApproximate(last)
        ? `${APPROXIMATE_MARK}${formatDateRange(last.date, last.dateLatest)}`
        : formatCalendarDate(last.date)
      : null,
    last.km !== null
      ? `${lastPerformedKmApproximate(last) ? APPROXIMATE_MARK : ""}${formatKm(last.km)}`
      : null
  ].filter((part): part is string => part !== null);
}

/**
 * "31 Jan 2026 at 20,000 km · service event"; an event with a date range shows the range with
 * "≈" ("≈Dec 2024") and an approximate odometer "≈61,500 km" (M5c).
 */
export function lastPerformedText(last: LastPerformed | null): string {
  if (!last) return "Never recorded";
  const parts = lastPerformedParts(last);
  const when = parts.length ? parts.join(" at ") : "date and km unknown";
  return last.source === "baseline" ? `${when} · user-entered baseline` : `${when} · service event`;
}

const LEVEL_RANK = { overdue: 3, due: 2, approaching: 1, ok: 0 } as const;

/**
 * The one `dueDetailLines` line that decides the status (guest page, M11b follow-up): with two
 * known dimensions the more severe level, then the larger elapsed fraction (as the status and the
 * progress bar are derived); with one known dimension that one; otherwise the first line.
 */
export function primaryDueLine(evaluation: DueEvaluation): string | null {
  const { distance, time } = evaluation;
  const only = (dimension: "distance" | "time") =>
    dueDetailLines({
      ...evaluation,
      distance: dimension === "distance" ? distance : { state: "not_configured" },
      time: dimension === "time" ? time : { state: "not_configured" }
    })[0] ?? null;
  if (distance.state === "known" && time.state === "known") {
    const byLevel = LEVEL_RANK[time.level] - LEVEL_RANK[distance.level];
    const timeDecides =
      byLevel !== 0 ? byLevel > 0 : time.elapsedFraction > distance.elapsedFraction;
    return only(timeDecides ? "time" : "distance");
  }
  if (time.state === "known") return only("time");
  if (distance.state === "known") return only("distance");
  return dueDetailLines(evaluation)[0] ?? null;
}

/** "Last: 23 Sep 2025 · ≈68,500 km"; a user-entered baseline keeps its note. */
export function lastPerformedShortText(last: LastPerformed | null): string {
  if (!last) return "Last: never recorded";
  const parts = lastPerformedParts(last);
  const when = parts.length ? parts.join(" · ") : "date and km unknown";
  return `Last: ${when}${last.source === "baseline" ? " · user-entered baseline" : ""}`;
}

/** Progress text that never relies on colour: the clamped percentage plus overdue wording. */
export function progressText(evaluation: DueEvaluation): string | null {
  if (!evaluation.progress) return null;
  const percent = Math.round(evaluation.progress.raw * 100);
  return evaluation.progress.raw > 1
    ? `${percent} % of interval used (past due)`
    : `${Math.max(0, percent)} % of interval used`;
}

function entries(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "entry" : "entries"}`;
}

/**
 * Recorded (never "total ownership") costs for the current view, with unknown amounts counted.
 * Without any known amount there is no sum to show, so it never reads "€0.00". When any included
 * amount is approximate the sum is prefixed "≈" and the count is stated, for example
 * "Recorded costs: ≈€1,250.00 across 6 entries · 2 approximate".
 */
export function recordedCostsLine(costs: RecordedCostSummary): string {
  if (costs.knownCount === 0)
    return costs.unknownCount > 0
      ? `No recorded amounts · ${entries(costs.unknownCount)} with unknown amount`
      : "No recorded amounts";
  const approximate = costs.approximateCount > 0;
  const recorded = `Recorded costs: ${approximate ? APPROXIMATE_MARK : ""}${formatEuroCents(
    costs.recordedCents
  )} across ${entries(costs.knownCount)}${
    approximate ? ` · ${integer.format(costs.approximateCount)} approximate` : ""
  }`;
  return costs.unknownCount > 0
    ? `${recorded} · ${entries(costs.unknownCount)} with unknown amount`
    : recorded;
}

/** The collapsed History section heading, for example "Previous owners · 11 known jobs". */
export function previousOwnersHeading(count: number): string {
  return `Previous owners · ${integer.format(count)} known ${count === 1 ? "job" : "jobs"}`;
}

/** Number of History filters that differ from the default (all types, categories and dates). */
export function activeHistoryFilterCount(filter: HistoryFilter): number {
  return [
    filter.type !== "all",
    filter.category !== null,
    filter.from !== null,
    filter.to !== null
  ].filter(Boolean).length;
}

/** The phone filter toggle label, for example "Filters (2)". */
export function historyFiltersLabel(activeCount: number): string {
  return activeCount > 0 ? `Filters (${integer.format(activeCount)})` : "Filters";
}

/** Label for choosing an existing service event, for example "2 May 2026 · Oil service +1". */
export function eventChoiceLabel(event: {
  occurredOn: string;
  occurredOnLatest?: string | null;
  workItems: ReadonlyArray<{ description: string }>;
}): string {
  const [first, ...rest] = event.workItems;
  const summary = first ? first.description : "Service event";
  return `${formatDateRange(event.occurredOn, event.occurredOnLatest ?? null)} · ${summary}${rest.length ? ` +${rest.length}` : ""}`;
}

/**
 * The muted line above the schedules (M12c, owner's site sweep): which reading drives distance
 * status, short enough for one line at 390 px: "Based on 84,555 km · BMW, 34 min ago" (relative
 * while newer than seven days, as on the Overview cards; the date from then on). The stamp lets
 * the age render as `<time>` with the exact Tallinn time as its tooltip.
 */
export function maintenanceOdometerLine(
  odometer: { km: number; provenance: "manual" | "bmw"; measuredAt: Date } | null,
  now: Date
): { text: string; stamp: MeasurementStamp | null } {
  if (!odometer)
    return { text: "No odometer reading yet, so distance status is unknown.", stamp: null };
  const source = odometer.provenance === "manual" ? "Manual" : "BMW";
  const stamp = measurementStamp(odometer.measuredAt, now);
  return {
    text: `Based on ${formatKm(odometer.km)} · ${source}, ${stamp ? stamp.text : "Invalid time"}`,
    stamp
  };
}
