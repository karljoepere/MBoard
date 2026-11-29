import type {
  DueEvaluation,
  DueStatus,
  HistoryFilter,
  LastPerformed,
  RecordedCostSummary,
  ScheduleIntervals
} from "@mboard/domain";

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

/** One line per configured dimension: next due plus remaining or overdue amount. */
export function dueDetailLines(evaluation: DueEvaluation): string[] {
  const lines: string[] = [];
  const { distance, time } = evaluation;
  if (distance.state === "known")
    lines.push(
      `Next at ${formatKm(distance.nextDueKm)} · ${
        distance.remainingKm < 0
          ? `${formatKm(-distance.remainingKm)} overdue`
          : distance.remainingKm === 0
            ? "due now"
            : `${formatKm(distance.remainingKm)} remaining`
      }`
    );
  else if (distance.state === "unknown")
    lines.push(
      distance.reason === "no_current_odometer"
        ? `Next at ${formatKm(distance.nextDueKm)} · current odometer unknown`
        : distance.reason === "odometer_older_than_last_service"
          ? "Distance unknown — the latest odometer reading is older than the last service"
          : "Distance: no baseline km — set a baseline or log the work"
    );
  if (time.state === "known")
    lines.push(
      `Next by ${formatCalendarDate(time.nextDueOn)} · ${
        time.remainingDays < 0
          ? `${plural(-time.remainingDays, "day")} overdue`
          : time.remainingDays === 0
            ? "due today"
            : `${plural(time.remainingDays, "day")} remaining`
      }`
    );
  else if (time.state === "unknown")
    lines.push("Time: no baseline date — set a baseline or log the work");
  return lines;
}

export function lastPerformedText(last: LastPerformed | null): string {
  if (!last) return "Never recorded";
  const parts = [
    last.date !== null ? formatCalendarDate(last.date) : null,
    last.km !== null ? formatKm(last.km) : null
  ].filter((part): part is string => part !== null);
  const when = parts.length ? parts.join(" at ") : "date and km unknown";
  return last.source === "baseline" ? `${when} · user-entered baseline` : `${when} · service event`;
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
 * Without any known amount there is no sum to show, so it never reads "€0.00".
 */
export function recordedCostsLine(costs: RecordedCostSummary): string {
  if (costs.knownCount === 0)
    return costs.unknownCount > 0
      ? `No recorded amounts · ${entries(costs.unknownCount)} with unknown amount`
      : "No recorded amounts";
  const recorded = `Recorded costs: ${formatEuroCents(costs.recordedCents)} across ${entries(costs.knownCount)}`;
  return costs.unknownCount > 0
    ? `${recorded} · ${entries(costs.unknownCount)} with unknown amount`
    : recorded;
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
  workItems: ReadonlyArray<{ description: string }>;
}): string {
  const [first, ...rest] = event.workItems;
  const summary = first ? first.description : "Service event";
  return `${formatCalendarDate(event.occurredOn)} · ${summary}${rest.length ? ` +${rest.length}` : ""}`;
}
