/**
 * Milestone 5a maintenance and history domain rules. Everything here is pure: due status is
 * computed on read from canonical records and nothing derived is stored.
 */

/** Local calendar dates and "today" are evaluated in this zone (MBoard's initial presentation). */
export const MAINTENANCE_TIME_ZONE = "Europe/Tallinn";

/** Built-in, name-only catalogue. It carries no default intervals; owners configure their own. */
export const MAINTENANCE_CATALOGUE = [
  { key: "engine_oil_filter", label: "Engine oil and filter" },
  { key: "spark_plugs", label: "Spark plugs" },
  { key: "brake_fluid", label: "Brake fluid" },
  { key: "transmission_fluid", label: "Transmission/DCT fluid" },
  { key: "differential_oil", label: "Differential oil" },
  { key: "air_filter", label: "Air filter" },
  { key: "cabin_filter", label: "Cabin filter" },
  { key: "engine_coolant", label: "Engine coolant" },
  { key: "auxiliary_coolant", label: "Auxiliary coolant" },
  { key: "belts_tensioners", label: "Belts and tensioners" },
  { key: "brake_pads", label: "Brake pads" },
  { key: "brake_discs", label: "Brake discs" },
  { key: "other", label: "Other" }
] as const;

export type MaintenanceCatalogueKey = (typeof MAINTENANCE_CATALOGUE)[number]["key"];

export const MAINTENANCE_CATALOGUE_KEYS = MAINTENANCE_CATALOGUE.map(({ key }) => key) as [
  MaintenanceCatalogueKey,
  ...MaintenanceCatalogueKey[]
];

export function catalogueLabel(key: MaintenanceCatalogueKey): string {
  return MAINTENANCE_CATALOGUE.find((entry) => entry.key === key)?.label ?? key;
}

export const EXPENSE_CATEGORIES = [
  { key: "fuel", label: "Fuel" },
  { key: "maintenance", label: "Maintenance" },
  { key: "repairs", label: "Repairs" },
  { key: "wheels_tires", label: "Wheels & Tires" },
  { key: "modifications", label: "Modifications" },
  { key: "insurance", label: "Insurance" },
  { key: "taxes_fees", label: "Taxes & fees" },
  { key: "detailing", label: "Detailing" },
  { key: "track_days", label: "Track Days" },
  { key: "other", label: "Other" }
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]["key"];

export const EXPENSE_CATEGORY_KEYS = EXPENSE_CATEGORIES.map(({ key }) => key) as [
  ExpenseCategory,
  ...ExpenseCategory[]
];

export function expenseCategoryLabel(key: ExpenseCategory): string {
  return EXPENSE_CATEGORIES.find((entry) => entry.key === key)?.label ?? key;
}

// ---------------------------------------------------------------------------------------------
// Milestone 5c: provenance, precision, ownership and coverage

/** Work done during the owner's period, or before it by a previous owner (history only). */
export const OWNERSHIP_SCOPES = ["owner", "previous_owner"] as const;
export type OwnershipScope = (typeof OWNERSHIP_SCOPES)[number];

export const RECORD_PRECISIONS = ["exact", "approximate"] as const;
export type RecordPrecision = (typeof RECORD_PRECISIONS)[number];

/** Who paid for the work: covered work creates no €0 expense. */
export const COVERAGES = ["none", "warranty", "insurance"] as const;
export type Coverage = (typeof COVERAGES)[number];

/** Where a record came from; `app` = entered in MBoard. Forms always create `app`. */
export const RECORD_SOURCES = [
  "app",
  "invoice",
  "bmw_service_report",
  "bank_record",
  "owner_record"
] as const;
export type RecordSource = (typeof RECORD_SOURCES)[number];
/** Sources an import may declare (never `app`). */
export const IMPORT_RECORD_SOURCES = [
  "invoice",
  "bmw_service_report",
  "bank_record",
  "owner_record"
] as const;

export const SOURCE_REFERENCE_MAX_LENGTH = 120;

const SOURCE_LABELS: Record<RecordSource, string> = {
  app: "Entered in MBoard",
  invoice: "Invoice",
  bmw_service_report: "BMW service report",
  bank_record: "Bank record",
  owner_record: "Owner's record"
};

export function recordSourceLabel(source: RecordSource): string {
  return SOURCE_LABELS[source];
}

/** "Source: Invoice · Inchcape invoice 381025767" or "Source: Entered in MBoard". */
export function sourceLine(source: RecordSource, reference: string | null): string {
  return `Source: ${recordSourceLabel(source)}${reference ? ` · ${reference}` : ""}`;
}

/** "Covered by warranty" / "Covered by insurance"; `null` for work paid normally. */
export function coverageLabel(coverage: Coverage): string | null {
  return coverage === "warranty"
    ? "Covered by warranty"
    : coverage === "insurance"
      ? "Covered by insurance"
      : null;
}

/** Source references are short, trimmed and free of control characters (like the DB CHECK). */
export function isValidSourceReference(value: string): boolean {
  return (
    value.length >= 1 &&
    [...value].length <= SOURCE_REFERENCE_MAX_LENGTH &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}

export const ACTION_ITEM_KINDS = ["issue", "task"] as const;
export const ACTION_ITEM_STATUSES = ["open", "in_progress", "completed"] as const;
export const ACTION_ITEM_PRIORITIES = ["low", "medium", "high"] as const;
export type ActionItemKind = (typeof ACTION_ITEM_KINDS)[number];
export type ActionItemStatus = (typeof ACTION_ITEM_STATUSES)[number];
export type ActionItemPriority = (typeof ACTION_ITEM_PRIORITIES)[number];

// ---------------------------------------------------------------------------------------------
// Calendar dates (YYYY-MM-DD strings; never shifted through a time zone once created)

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseCalendarDate(value: string): { year: number; month: number; day: number } {
  const match = DATE_PATTERN.exec(value);
  if (!match) throw new RangeError(`Invalid calendar date: ${value}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month))
    throw new RangeError(`Invalid calendar date: ${value}`);
  return { year, month, day };
}

export function isCalendarDate(value: string): boolean {
  try {
    parseCalendarDate(value);
    return true;
  } catch {
    return false;
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function formatCalendarDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The local calendar date of an instant in `timeZone` (Europe/Tallinn by default). */
export function localCalendarDate(instant: Date, timeZone = MAINTENANCE_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Adds calendar months; a day that does not exist in the target month clamps to its last day. */
export function addCalendarMonths(value: string, months: number): string {
  const { year, month, day } = parseCalendarDate(value);
  const zeroBased = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(zeroBased / 12);
  const targetMonth = (zeroBased % 12) + 1;
  return formatCalendarDate(
    targetYear,
    targetMonth,
    Math.min(day, daysInMonth(targetYear, targetMonth))
  );
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const a = parseCalendarDate(from);
  const b = parseCalendarDate(to);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000
  );
}

export function compareCalendarDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * A record's date: `occurredOn` is the earliest possible day, `latest` the latest possible day
 * (null = exact). A range is valid when both are calendar dates and latest is not earlier.
 */
export function isValidDateRange(occurredOn: string, latest: string | null): boolean {
  if (!isCalendarDate(occurredOn)) return false;
  return (
    latest === null || (isCalendarDate(latest) && compareCalendarDates(latest, occurredOn) >= 0)
  );
}

/** True when the record's day is not known exactly (a range of more than one day). */
export function isDateRange(occurredOn: string, latest: string | null): boolean {
  return latest !== null && latest !== occurredOn;
}

// ---------------------------------------------------------------------------------------------
// Due status

export const APPROACHING_KM = 1_000;
export const APPROACHING_DAYS = 30;

export type ScheduleIntervals = {
  intervalKm: number | null;
  intervalMonths: number | null;
  baselineOn: string | null;
  baselineKm: number | null;
};

/**
 * A work item as read for due-status purposes, with its completed event's date and odometer.
 * `occurredOn` is the earliest possible date and drives all date arithmetic (M5c).
 */
export type ScheduleWorkItem = {
  scheduleId: string | null;
  performed: boolean;
  eventId: string;
  occurredOn: string;
  occurredOnLatest: string | null;
  odometerKm: number | null;
  odometerPrecision: RecordPrecision | null;
};

/**
 * The anchor of the next due date/km. An event anchor with a date range or an approximate
 * odometer is approximate in that dimension; the presentation marks it with "≈".
 */
export type LastPerformed =
  | {
      source: "baseline";
      eventId: null;
      date: string | null;
      dateLatest: null;
      km: number | null;
      kmApproximate: false;
    }
  | {
      source: "event";
      eventId: string;
      date: string;
      dateLatest: string | null;
      km: number | null;
      kmApproximate: boolean;
    };

/** The anchor's date is a range (its earliest day is used for date arithmetic). */
export function lastPerformedDateApproximate(last: LastPerformed | null): boolean {
  return last !== null && last.date !== null && isDateRange(last.date, last.dateLatest);
}

/** The anchor's km is an approximate odometer reading. */
export function lastPerformedKmApproximate(last: LastPerformed | null): boolean {
  return last !== null && last.km !== null && last.kmApproximate;
}

export type DueLevel = "overdue" | "due" | "approaching" | "ok";
export type DueStatus = DueLevel | "unknown";

export type DistanceDimension =
  | { state: "not_configured" }
  | { state: "unknown"; reason: "no_baseline"; nextDueKm: null }
  | { state: "unknown"; reason: "no_current_odometer"; nextDueKm: number }
  /**
   * The latest odometer reading is lower than the last-performed km, so it predates the last
   * service; the distance since then cannot be known (0 km driven, an equal reading, is known).
   */
  | { state: "unknown"; reason: "odometer_older_than_last_service"; nextDueKm: number }
  | {
      state: "known";
      level: DueLevel;
      nextDueKm: number;
      /** Negative when overdue; the raw amount is kept even when progress is clamped. */
      remainingKm: number;
      elapsedFraction: number;
    };

export type TimeDimension =
  | { state: "not_configured" }
  | { state: "unknown"; reason: "no_baseline"; nextDueOn: null }
  | {
      state: "known";
      level: DueLevel;
      nextDueOn: string;
      /** Negative when overdue. */
      remainingDays: number;
      elapsedFraction: number;
    };

export type DueEvaluation = {
  status: DueStatus;
  /** A configured dimension is unknown while another is known. */
  partial: boolean;
  lastPerformed: LastPerformed | null;
  distance: DistanceDimension;
  time: TimeDimension;
  /** Maximum elapsed fraction across known dimensions; `display` is clamped to 0–1. */
  progress: { raw: number; display: number } | null;
};

/** Only work items explicitly marked performed and linked to this schedule count. */
export function performedWorkForSchedule(
  scheduleId: string,
  workItems: readonly ScheduleWorkItem[]
): ScheduleWorkItem[] {
  return workItems.filter((item) => item.performed && item.scheduleId === scheduleId);
}

function newerEvent(a: ScheduleWorkItem, b: ScheduleWorkItem): ScheduleWorkItem {
  const byDate = compareCalendarDates(a.occurredOn, b.occurredOn);
  if (byDate !== 0) return byDate > 0 ? a : b;
  const aKm = a.odometerKm ?? -1;
  const bKm = b.odometerKm ?? -1;
  if (aKm !== bKm) return aKm > bKm ? a : b;
  return a.eventId > b.eventId ? a : b;
}

/**
 * The most recent of the manual baseline and every performed, linked work item, ordered by date
 * and then km. A baseline without a date is compared with the newest event by km when both km
 * are known (the event wins a tie); otherwise the dated event is treated as more recent.
 */
export function lastPerformed(
  schedule: Pick<ScheduleIntervals, "baselineOn" | "baselineKm">,
  performed: readonly ScheduleWorkItem[]
): LastPerformed | null {
  const newest = performed.reduce<ScheduleWorkItem | null>(
    (current, item) => (current ? newerEvent(current, item) : item),
    null
  );
  const eventAnchor: LastPerformed | null = newest
    ? {
        source: "event",
        eventId: newest.eventId,
        date: newest.occurredOn,
        dateLatest: newest.occurredOnLatest,
        km: newest.odometerKm,
        kmApproximate: newest.odometerKm !== null && newest.odometerPrecision === "approximate"
      }
    : null;
  const hasBaseline = schedule.baselineOn !== null || schedule.baselineKm !== null;
  if (!hasBaseline) return eventAnchor;
  const baseline: LastPerformed = {
    source: "baseline",
    eventId: null,
    date: schedule.baselineOn,
    dateLatest: null,
    km: schedule.baselineKm,
    kmApproximate: false
  };
  if (!eventAnchor) return baseline;
  if (baseline.date !== null) {
    const byDate = compareCalendarDates(baseline.date, eventAnchor.date);
    if (byDate !== 0) return byDate > 0 ? baseline : eventAnchor;
    if (baseline.km !== null && eventAnchor.km !== null && baseline.km > eventAnchor.km)
      return baseline;
    return eventAnchor;
  }
  if (baseline.km !== null && eventAnchor.km !== null && baseline.km > eventAnchor.km)
    return baseline;
  return eventAnchor;
}

function levelFor(remaining: number, approachingWithin: number): DueLevel {
  if (remaining < 0) return "overdue";
  if (remaining === 0) return "due";
  if (remaining <= approachingWithin) return "approaching";
  return "ok";
}

const SEVERITY: Record<DueLevel, number> = { overdue: 3, due: 2, approaching: 1, ok: 0 };

export function evaluateDueStatus(input: {
  schedule: ScheduleIntervals;
  /** Performed work items linked to this schedule (see `performedWorkForSchedule`). */
  performed: readonly ScheduleWorkItem[];
  /** Canonical latest applicable odometer (manual or BMW); `null` when unknown. */
  currentKm: number | null;
  /** Today's local calendar date (Europe/Tallinn). */
  today: string;
}): DueEvaluation {
  const { schedule } = input;
  const anchor = lastPerformed(schedule, input.performed);

  let distance: DistanceDimension = { state: "not_configured" };
  if (schedule.intervalKm !== null) {
    if (!anchor || anchor.km === null)
      distance = { state: "unknown", reason: "no_baseline", nextDueKm: null };
    else {
      const nextDueKm = anchor.km + schedule.intervalKm;
      if (input.currentKm === null)
        distance = { state: "unknown", reason: "no_current_odometer", nextDueKm };
      else if (input.currentKm < anchor.km)
        distance = { state: "unknown", reason: "odometer_older_than_last_service", nextDueKm };
      else {
        const remainingKm = nextDueKm - input.currentKm;
        distance = {
          state: "known",
          level: levelFor(remainingKm, APPROACHING_KM),
          nextDueKm,
          remainingKm,
          elapsedFraction: (input.currentKm - anchor.km) / schedule.intervalKm
        };
      }
    }
  }

  let time: TimeDimension = { state: "not_configured" };
  if (schedule.intervalMonths !== null) {
    if (!anchor || anchor.date === null)
      time = { state: "unknown", reason: "no_baseline", nextDueOn: null };
    else {
      const nextDueOn = addCalendarMonths(anchor.date, schedule.intervalMonths);
      const remainingDays = daysBetween(input.today, nextDueOn);
      const totalDays = daysBetween(anchor.date, nextDueOn);
      time = {
        state: "known",
        level: levelFor(remainingDays, APPROACHING_DAYS),
        nextDueOn,
        remainingDays,
        elapsedFraction: totalDays > 0 ? daysBetween(anchor.date, input.today) / totalDays : 1
      };
    }
  }

  const known = [distance, time].filter(
    (dimension): dimension is Extract<DistanceDimension | TimeDimension, { state: "known" }> =>
      dimension.state === "known"
  );
  const unknown = [distance, time].filter((dimension) => dimension.state === "unknown");
  if (known.length === 0)
    return {
      status: "unknown",
      partial: false,
      lastPerformed: anchor,
      distance,
      time,
      progress: null
    };
  const status = known.reduce<DueLevel>(
    (worst, dimension) => (SEVERITY[dimension.level] > SEVERITY[worst] ? dimension.level : worst),
    "ok"
  );
  const raw = Math.max(...known.map((dimension) => dimension.elapsedFraction));
  return {
    status,
    partial: unknown.length > 0,
    lastPerformed: anchor,
    distance,
    time,
    progress: { raw, display: Math.min(1, Math.max(0, raw)) }
  };
}

const STATUS_RANK: Record<DueStatus, number> = {
  overdue: 0,
  due: 1,
  approaching: 2,
  unknown: 3,
  ok: 4
};

/**
 * Urgency order: overdue, due, approaching, unknown, ok; then soonest due, measured as the larger
 * elapsed fraction of the interval (km and time are never converted into each other; there are no
 * driving-average forecasts); then name.
 */
export function compareDueUrgency(
  a: { evaluation: DueEvaluation; name: string },
  b: { evaluation: DueEvaluation; name: string }
): number {
  const byStatus = STATUS_RANK[a.evaluation.status] - STATUS_RANK[b.evaluation.status];
  if (byStatus !== 0) return byStatus;
  const aProgress = a.evaluation.progress?.raw ?? Number.NEGATIVE_INFINITY;
  const bProgress = b.evaluation.progress?.raw ?? Number.NEGATIVE_INFINITY;
  if (aProgress !== bProgress) return bProgress - aProgress;
  return a.name.localeCompare(b.name, "en");
}

// ---------------------------------------------------------------------------------------------
// Records and read models

export type MaintenanceTypeRef =
  | { kind: "catalogue"; key: MaintenanceCatalogueKey }
  | { kind: "custom"; customTypeId: string; name: string };

export function maintenanceTypeName(type: MaintenanceTypeRef): string {
  return type.kind === "catalogue" ? catalogueLabel(type.key) : type.name;
}

export type MaintenanceScheduleRecord = ScheduleIntervals & {
  id: string;
  ownerId: string;
  vehicleId: string;
  type: MaintenanceTypeRef;
  active: boolean;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ScheduleStatusView = {
  schedule: MaintenanceScheduleRecord;
  name: string;
  evaluation: DueEvaluation;
};

export type WorkItemRecord = {
  id: string;
  position: number;
  description: string;
  scheduleId: string | null;
  performed: boolean;
};

export type ExpenseRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  /** Earliest possible date; sorting and filters use it. */
  occurredOn: string;
  /** Latest possible date; `null` = `occurredOn` is exact. */
  occurredOnLatest: string | null;
  category: ExpenseCategory;
  /** `null` = unknown amount, never zero. */
  amountCents: number | null;
  /** `approximate` requires a known amount. */
  amountPrecision: RecordPrecision;
  description: string | null;
  eventId: string | null;
  source: RecordSource;
  sourceReference: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ServiceEventRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  /** Owner-period work, or a previous owner's (history only, never with expenses). */
  ownershipScope: OwnershipScope;
  /** Earliest possible date; sorting, filters and due status use it. */
  occurredOn: string;
  /** Latest possible date; `null` = `occurredOn` is exact. */
  occurredOnLatest: string | null;
  /** Stored on the event only; never inserted into odometer history. */
  odometerKm: number | null;
  /** Set exactly when `odometerKm` is set. */
  odometerPrecision: RecordPrecision | null;
  performer: string | null;
  notes: string | null;
  coverage: Coverage;
  source: RecordSource;
  sourceReference: string | null;
  createdAt: Date;
  updatedAt: Date;
  workItems: WorkItemRecord[];
  expenses: ExpenseRecord[];
};

export type ActionItemRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  kind: ActionItemKind;
  title: string;
  status: ActionItemStatus;
  priority: ActionItemPriority;
  deadlineOn: string | null;
  /** Planning estimate only; never an expense. */
  estimatedCostCents: number | null;
  notes: string | null;
  resolvedByEventId: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Recorded costs: the sum of known amounts plus a count of entries whose amount is unknown.
 * `approximateCount` is how many of the known amounts are approximate (the sum is then "≈").
 */
export type RecordedCostSummary = {
  recordedCents: number;
  knownCount: number;
  approximateCount: number;
  unknownCount: number;
};

export function summarizeRecordedCosts(
  expenses: ReadonlyArray<
    Pick<ExpenseRecord, "amountCents"> & Partial<Pick<ExpenseRecord, "amountPrecision">>
  >
): RecordedCostSummary {
  return expenses.reduce<RecordedCostSummary>(
    (summary, expense) =>
      expense.amountCents === null
        ? { ...summary, unknownCount: summary.unknownCount + 1 }
        : {
            ...summary,
            recordedCents: summary.recordedCents + expense.amountCents,
            knownCount: summary.knownCount + 1,
            approximateCount:
              summary.approximateCount + (expense.amountPrecision === "approximate" ? 1 : 0)
          },
    { recordedCents: 0, knownCount: 0, approximateCount: 0, unknownCount: 0 }
  );
}

export type HistoryFilter = {
  type: "all" | "events" | "expenses";
  category: ExpenseCategory | null;
  from: string | null;
  to: string | null;
};

export const DEFAULT_HISTORY_FILTER: HistoryFilter = {
  type: "all",
  category: null,
  from: null,
  to: null
};

export type HistoryEntry =
  | { kind: "event"; key: string; occurredOn: string; event: ServiceEventRecord }
  | { kind: "expense"; key: string; occurredOn: string; expense: ExpenseRecord };

export type HistoryView = {
  /** The owner-period timeline (filters apply); previous-owner events never appear here. */
  entries: HistoryEntry[];
  /** Costs of the owner expenses visible under the current filter. */
  costs: RecordedCostSummary;
  /**
   * Known jobs of previous owners, newest first. Unaffected by the filters and never counted in
   * costs (they carry no expenses); shown in their own collapsed section.
   */
  previousOwnerEvents: ServiceEventRecord[];
};

function withinRange(date: string, filter: HistoryFilter): boolean {
  if (filter.from !== null && date < filter.from) return false;
  if (filter.to !== null && date > filter.to) return false;
  return true;
}

/**
 * One timeline of service events and standalone expenses, newest first. Linked expenses appear
 * inside their event, never as separate entries, so each payment is counted exactly once.
 * Previous-owner events are kept out of the timeline, the filters and the costs (M5c).
 */
export function buildHistory(input: {
  events: readonly ServiceEventRecord[];
  standaloneExpenses: readonly ExpenseRecord[];
  filter: HistoryFilter;
}): HistoryView {
  const { filter } = input;
  const entries: HistoryEntry[] = [];
  const countedExpenses: ExpenseRecord[] = [];
  const previousOwnerEvents = input.events
    .filter((event) => event.ownershipScope === "previous_owner")
    .sort(
      (a, b) =>
        compareCalendarDates(b.occurredOn, a.occurredOn) ||
        (b.odometerKm ?? -1) - (a.odometerKm ?? -1) ||
        b.createdAt.getTime() - a.createdAt.getTime()
    );
  if (filter.type !== "expenses")
    for (const event of input.events) {
      if (event.ownershipScope === "previous_owner") continue;
      if (!withinRange(event.occurredOn, filter)) continue;
      const matching =
        filter.category === null
          ? event.expenses
          : event.expenses.filter((expense) => expense.category === filter.category);
      if (filter.category !== null && matching.length === 0) continue;
      entries.push({
        kind: "event",
        key: `event:${event.id}`,
        occurredOn: event.occurredOn,
        event
      });
      countedExpenses.push(...matching);
    }
  if (filter.type !== "events")
    for (const expense of input.standaloneExpenses) {
      if (expense.eventId !== null) continue;
      if (!withinRange(expense.occurredOn, filter)) continue;
      if (filter.category !== null && expense.category !== filter.category) continue;
      entries.push({
        kind: "expense",
        key: `expense:${expense.id}`,
        occurredOn: expense.occurredOn,
        expense
      });
      countedExpenses.push(expense);
    }
  const createdAt = (entry: HistoryEntry) =>
    (entry.kind === "event" ? entry.event.createdAt : entry.expense.createdAt).getTime();
  entries.sort(
    (a, b) =>
      compareCalendarDates(b.occurredOn, a.occurredOn) ||
      createdAt(b) - createdAt(a) ||
      (a.key < b.key ? 1 : a.key > b.key ? -1 : 0)
  );
  return { entries, costs: summarizeRecordedCosts(countedExpenses), previousOwnerEvents };
}

// ---------------------------------------------------------------------------------------------
// Overview sections (no empty placeholder cards)

export type OverviewMaintenanceSection =
  | { kind: "none" }
  | { kind: "setup" }
  | { kind: "schedules"; next: ScheduleStatusView; attention: ScheduleStatusView[] };

/** Most urgent active schedule as "next service" plus up to two more non-OK schedules. */
export function selectOverviewMaintenance(
  sortedActive: readonly ScheduleStatusView[]
): OverviewMaintenanceSection {
  const [next, ...rest] = sortedActive;
  if (!next) return { kind: "setup" };
  return {
    kind: "schedules",
    next,
    attention: rest.filter((view) => view.evaluation.status !== "ok").slice(0, 2)
  };
}

const PRIORITY_RANK: Record<ActionItemPriority, number> = { high: 0, medium: 1, low: 2 };

/** Open and in-progress items by priority, then nearest deadline (none last), then age. */
export function selectOpenActionItems(
  items: readonly ActionItemRecord[],
  limit = 3
): ActionItemRecord[] {
  return items
    .filter((item) => item.status !== "completed")
    .sort(
      (a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        (a.deadlineOn === b.deadlineOn
          ? 0
          : a.deadlineOn === null
            ? 1
            : b.deadlineOn === null
              ? -1
              : compareCalendarDates(a.deadlineOn, b.deadlineOn)) ||
        a.createdAt.getTime() - b.createdAt.getTime()
    )
    .slice(0, limit);
}
