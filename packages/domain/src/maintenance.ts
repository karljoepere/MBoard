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

export type ExpenseCategoryChoice = (typeof EXPENSE_CATEGORIES)[number];

/**
 * The generic Add/Edit expense category picker (M7 follow-up). Fuel spending is recorded through
 * refuels, so "Fuel" is offered only when the expense being edited already is a standalone fuel
 * expense (`current`); a new expense (`null`) never offers it. The stored enum is unchanged.
 */
export function expenseCategoryChoices(current: ExpenseCategory | null): ExpenseCategoryChoice[] {
  return EXPENSE_CATEGORIES.filter((entry) => entry.key !== "fuel" || current === "fuel");
}

/**
 * History's category filter (M7 follow-up): "Fuel" is listed only when the vehicle has standalone
 * (non-refuel) fuel expenses, or when it is the active filter (a link may still carry it).
 */
export function historyCategoryChoices(
  hasStandaloneFuelExpenses: boolean,
  active: ExpenseCategory | null
): ExpenseCategoryChoice[] {
  return EXPENSE_CATEGORIES.filter(
    (entry) => entry.key !== "fuel" || hasStandaloneFuelExpenses || active === "fuel"
  );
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
  /** The tire set this payment belongs to (M6), for example a fitting or new tires. */
  tireSetId: string | null;
  /** The modification this payment belongs to (M9); never together with a tire set. */
  modificationId: string | null;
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
  entries.sort((a, b) => compareHistorySortKeys(historySortKey(a), historySortKey(b)));
  return { entries, costs: summarizeRecordedCosts(countedExpenses), previousOwnerEvents };
}

// ---------------------------------------------------------------------------------------------
// History pagination (M5d): keyset pages over the composed, filtered timeline

/** Entries per History page; the API accepts at most `HISTORY_PAGE_MAX`. */
export const HISTORY_PAGE_SIZE = 20;
export const HISTORY_PAGE_MAX = 100;

/**
 * The timeline's total order, shared by events and standalone expenses: newest `occurredOn`
 * (the earliest possible date) first, then the most recently created record, then the entry key
 * (descending) as the deterministic tie-breaker for records created at the same instant.
 */
export type HistorySortKey = { occurredOn: string; createdAtMs: number; key: string };

export function historySortKey(entry: HistoryEntry): HistorySortKey {
  const createdAt = entry.kind === "event" ? entry.event.createdAt : entry.expense.createdAt;
  return { occurredOn: entry.occurredOn, createdAtMs: createdAt.getTime(), key: entry.key };
}

/** Negative when `a` comes before `b` in the timeline (newest first). */
export function compareHistorySortKeys(a: HistorySortKey, b: HistorySortKey): number {
  return (
    compareCalendarDates(b.occurredOn, a.occurredOn) ||
    b.createdAtMs - a.createdAtMs ||
    (a.key < b.key ? 1 : a.key > b.key ? -1 : 0)
  );
}

const CURSOR_VERSION = "h1";
const CURSOR_PATTERN =
  /^h1_(\d{4}-\d{2}-\d{2})_(\d{1,15})_(event|expense)_([0-9A-Za-z][0-9A-Za-z-]{0,63})$/;

/**
 * An opaque, URL-safe keyset cursor: the sort key of the last entry already shown. It carries no
 * owner or vehicle; the server always composes the caller's own timeline before applying it, so a
 * forged cursor can only move the position inside the caller's own records.
 */
export function encodeHistoryCursor(key: HistorySortKey): string {
  const [kind, id] = key.key.split(":", 2);
  return `${CURSOR_VERSION}_${key.occurredOn}_${key.createdAtMs}_${kind}_${id}`;
}

/** The sort key inside a cursor, or `null` when the cursor is malformed. */
export function decodeHistoryCursor(cursor: string): HistorySortKey | null {
  const match = CURSOR_PATTERN.exec(cursor);
  if (!match) return null;
  const [, occurredOn, createdAtText, kind, id] = match;
  if (!occurredOn || !createdAtText || !kind || !id || !isCalendarDate(occurredOn)) return null;
  const createdAtMs = Number(createdAtText);
  if (!Number.isSafeInteger(createdAtMs)) return null;
  return { occurredOn, createdAtMs, key: `${kind}:${id}` };
}

export type HistoryPage = {
  entries: HistoryEntry[];
  /** Cursor for the next page, or `null` when this page reaches the end of the timeline. */
  nextCursor: string | null;
};

/**
 * One keyset page of an already sorted timeline: the first `limit` entries strictly after
 * `after` (or from the start). Because the position is a sort key rather than an offset, records
 * added or removed elsewhere in the timeline never shift a page into duplicates or gaps.
 */
export function paginateHistory(
  sorted: readonly HistoryEntry[],
  after: HistorySortKey | null,
  limit: number
): HistoryPage {
  const start =
    after === null
      ? 0
      : sorted.findIndex((entry) => compareHistorySortKeys(historySortKey(entry), after) > 0);
  if (start === -1) return { entries: [], nextCursor: null };
  const entries = sorted.slice(start, start + limit);
  const last = entries.at(-1);
  const more = start + entries.length < sorted.length;
  return {
    entries,
    nextCursor: more && last ? encodeHistoryCursor(historySortKey(last)) : null
  };
}

/**
 * A short fingerprint of the filtered timeline (keys, dates, edits and linked expenses). The
 * History list compares it after a refresh to tell whether pages it loaded earlier are stale.
 */
export function historyVersion(entries: readonly HistoryEntry[]): string {
  let hash = 0x811c9dc5;
  const add = (text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  };
  for (const entry of entries) {
    add(`${entry.key}|${entry.occurredOn}|`);
    if (entry.kind === "event") {
      add(`${entry.event.updatedAt.getTime()}|`);
      for (const expense of entry.event.expenses)
        add(`${expense.id}@${expense.updatedAt.getTime()}|`);
    } else add(`${entry.expense.updatedAt.getTime()}|`);
  }
  return `${entries.length.toString(36)}-${hash.toString(36)}`;
}

// ---------------------------------------------------------------------------------------------
// Overview sections (no empty placeholder cards)

export type OverviewMaintenanceSection =
  | { kind: "none" }
  | { kind: "setup" }
  | {
      kind: "schedules";
      /** One schedule, or two of equal weight: the nearest by distance and the nearest by date. */
      next: [ScheduleStatusView, ...ScheduleStatusView[]];
      attention: ScheduleStatusView[];
    };

/** The schedule with the smallest known value; the first of them on a tie. */
function nearestSchedule(
  views: readonly ScheduleStatusView[],
  remaining: (evaluation: DueEvaluation) => number | null
): ScheduleStatusView | null {
  let nearest: { view: ScheduleStatusView; value: number } | null = null;
  for (const view of views) {
    const value = remaining(view.evaluation);
    if (value !== null && (nearest === null || value < nearest.value)) nearest = { view, value };
  }
  return nearest?.view ?? null;
}

/**
 * The Overview's "Next service", from the active schedules in the Maintenance page's order
 * (`compareDueUrgency`).
 *
 * - A schedule that isn't OK: the most urgent one, plus up to two more that aren't OK.
 * - Every schedule OK (owner decision of 31 Dec 2026): the one with the fewest kilometres left and
 *   the one with the fewest days left, once when they are the same. Kilometres and days are never
 *   converted into each other. On a tie the page's order decides: among OK schedules that is the
 *   larger used share of the interval, then the name.
 */
export function selectOverviewMaintenance(
  sortedActive: readonly ScheduleStatusView[]
): OverviewMaintenanceSection {
  const [first, ...rest] = sortedActive;
  if (!first) return { kind: "setup" };
  if (sortedActive.some((view) => view.evaluation.status !== "ok"))
    return {
      kind: "schedules",
      next: [first],
      attention: rest.filter((view) => view.evaluation.status !== "ok").slice(0, 2)
    };
  const byDistance = nearestSchedule(sortedActive, ({ distance }) =>
    distance.state === "known" ? distance.remainingKm : null
  );
  const byDate = nearestSchedule(sortedActive, ({ time }) =>
    time.state === "known" ? time.remainingDays : null
  );
  const [next, second] = sortedActive.filter((view) => view === byDistance || view === byDate);
  return {
    kind: "schedules",
    next: second ? [next ?? first, second] : [next ?? first],
    attention: []
  };
}

const PRIORITY_RANK: Record<ActionItemPriority, number> = { high: 0, medium: 1, low: 2 };

type ActionItemOrderFields = Pick<ActionItemRecord, "priority" | "deadlineOn" | "createdAt">;

/** Priority high → medium → low, then the nearest deadline first with no deadline last. */
function comparePriorityThenDeadline(a: ActionItemOrderFields, b: ActionItemOrderFields): number {
  return (
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    (a.deadlineOn === b.deadlineOn
      ? 0
      : a.deadlineOn === null
        ? 1
        : b.deadlineOn === null
          ? -1
          : compareCalendarDates(a.deadlineOn, b.deadlineOn))
  );
}

/** Open and in-progress items by priority, then nearest deadline (none last), then age. */
export function selectOpenActionItems(
  items: readonly ActionItemRecord[],
  limit = 3
): ActionItemRecord[] {
  return items
    .filter((item) => item.status !== "completed")
    .sort(
      (a, b) => comparePriorityThenDeadline(a, b) || a.createdAt.getTime() - b.createdAt.getTime()
    )
    .slice(0, limit);
}

/**
 * The Maintenance action-item order (M5d): priority high → medium → low, then the nearest
 * deadline (none last), then the newest item first.
 */
export function compareActionItems<T extends ActionItemOrderFields>(a: T, b: T): number {
  return comparePriorityThenDeadline(a, b) || b.createdAt.getTime() - a.createdAt.getTime();
}

export function sortActionItems<T extends ActionItemOrderFields>(items: readonly T[]): T[] {
  return [...items].sort(compareActionItems);
}
