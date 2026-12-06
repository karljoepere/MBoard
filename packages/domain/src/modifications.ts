/**
 * Milestone 9 — modifications. Pure rules shared by the service, the repository, the API
 * validation and the presentation: categories, field rules (custom fields, link URL, dates and
 * km), the installed/removed labels, the chip ordering, the cost derived from linked expenses, the
 * delete-or-remove decision and the expense link rules. Nothing here reads a database.
 *
 * Owner decisions of 6 Dec 2026 (ADR-021): one record per purchase, a fixed category list plus
 * custom fields, no planned status (planned work stays a Maintenance task), wheels stay in Wheels
 * & Tires, attachments are photos and PDFs, and any expense except fuel can link to a mod.
 */
import {
  compareCalendarDates,
  isCalendarDate,
  summarizeRecordedCosts,
  type ExpenseCategory,
  type ExpenseRecord,
  type RecordPrecision,
  type RecordedCostSummary
} from "./maintenance";
import { earliestDay, latestDay, type TireDatePrecision } from "./tires";

// ---------------------------------------------------------------------------------------------
// Categories and limits

export const MODIFICATION_CATEGORIES = [
  { key: "exhaust", label: "Exhaust" },
  { key: "suspension", label: "Suspension" },
  { key: "brakes", label: "Brakes" },
  { key: "intake_engine", label: "Intake and engine" },
  { key: "wheels_hubs", label: "Wheels and hubs" },
  { key: "exterior", label: "Exterior" },
  { key: "interior", label: "Interior" },
  { key: "electronics_coding", label: "Electronics and coding" },
  { key: "other", label: "Other" }
] as const;

export type ModificationCategory = (typeof MODIFICATION_CATEGORIES)[number]["key"];

export const MODIFICATION_CATEGORY_KEYS = MODIFICATION_CATEGORIES.map(({ key }) => key) as [
  ModificationCategory,
  ...ModificationCategory[]
];

export function modificationCategoryLabel(category: ModificationCategory): string {
  return MODIFICATION_CATEGORIES.find((entry) => entry.key === category)?.label ?? "Other";
}

export const MODIFICATION_STATUSES = ["installed", "removed"] as const;
export type ModificationStatus = (typeof MODIFICATION_STATUSES)[number];

export const MODIFICATION_NAME_MAX_LENGTH = 120;
export const MODIFICATION_BRAND_MAX_LENGTH = 80;
export const MODIFICATION_PART_NUMBER_MAX_LENGTH = 80;
export const MODIFICATION_URL_MAX_LENGTH = 500;
export const MODIFICATION_NOTES_MAX_LENGTH = 2000;
export const MODIFICATION_KM_MAX = 9_999_999;
export const CUSTOM_FIELDS_MAX = 10;
export const CUSTOM_FIELD_LABEL_MAX_LENGTH = 40;
export const CUSTOM_FIELD_VALUE_MAX_LENGTH = 200;

// ---------------------------------------------------------------------------------------------
// Records

/** An installation or removal point: an optional date (exact day or month) and optional km. */
export type ModificationPoint = {
  /** `YYYY-MM-DD`; a month-precision date is the month's first day; `null` = unknown. */
  on: string | null;
  /** Set exactly when `on` is set. */
  precision: TireDatePrecision | null;
  km: number | null;
  /** Set exactly when `km` is set. */
  kmPrecision: RecordPrecision | null;
};

export const EMPTY_MODIFICATION_POINT: ModificationPoint = {
  on: null,
  precision: null,
  km: null,
  kmPrecision: null
};

export type CustomField = { label: string; value: string };

export type ModificationFields = {
  name: string;
  category: ModificationCategory;
  brand: string | null;
  partNumber: string | null;
  /** An http(s) link, for example the product page. */
  url: string | null;
  notes: string | null;
  status: ModificationStatus;
  /** The part was already on the car when the owner bought it. */
  fittedBeforeOwnership: boolean;
  installed: ModificationPoint;
  /** Only for a removed modification; otherwise every part is `null`. */
  removed: ModificationPoint;
  /** `null` = unknown. */
  originalPartKept: boolean | null;
  customFields: CustomField[];
};

export type ModificationRecord = ModificationFields & {
  id: string;
  ownerId: string;
  vehicleId: string;
  createdAt: Date;
  updatedAt: Date;
};

// ---------------------------------------------------------------------------------------------
// Field rules

export type ModificationFieldError =
  | "invalid_name"
  | "invalid_text"
  | "invalid_url"
  | "invalid_custom_fields"
  | "invalid_date"
  | "invalid_precision"
  | "future_date"
  | "invalid_date_range"
  | "invalid_km_range"
  /** Removed fields on a modification that is not removed. */
  | "removed_fields_not_allowed"
  /** "Fitted before I bought it" with an installed date or km after the acquisition. */
  | "installed_after_acquisition";

const CONTROL = /\p{Cc}/u;

function boundedText(value: string, maximum: number): boolean {
  return (
    value.length >= 1 && value.length <= maximum && value === value.trim() && !CONTROL.test(value)
  );
}

/**
 * http(s)://host[:port][/path?query#fragment]. The host is a DNS name (letters, digits, hyphens
 * and dots, at least one letter or digit) or an IPv4 address; credentials in the link are refused.
 */
const MODIFICATION_URL_PATTERN =
  /^https?:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.?)(?::\d{1,5})?(?:[/?#][^\s]*)?$/i;

/** An absolute http(s) URL with a host, at most 500 characters, no spaces or control characters. */
export function isValidModificationUrl(value: string): boolean {
  if (value.length === 0 || value.length > MODIFICATION_URL_MAX_LENGTH) return false;
  if (/\s/u.test(value) || CONTROL.test(value)) return false;
  return MODIFICATION_URL_PATTERN.test(value);
}

/** The link's host name for display ("www.example.com"), or `null` for an invalid link. */
export function modificationUrlHost(value: string): string | null {
  if (!isValidModificationUrl(value)) return null;
  return MODIFICATION_URL_PATTERN.exec(value)?.[1]?.toLowerCase().replace(/\.$/, "") ?? null;
}

/**
 * Up to 10 label/value pairs: label 1–40 and value 1–200 characters (trimmed, single line, no
 * control characters), labels unique case-insensitively.
 */
export function customFieldsError(fields: readonly CustomField[]): "invalid_custom_fields" | null {
  if (fields.length > CUSTOM_FIELDS_MAX) return "invalid_custom_fields";
  const labels = new Set<string>();
  for (const field of fields) {
    if (!boundedText(field.label, CUSTOM_FIELD_LABEL_MAX_LENGTH)) return "invalid_custom_fields";
    if (!boundedText(field.value, CUSTOM_FIELD_VALUE_MAX_LENGTH)) return "invalid_custom_fields";
    const key = field.label.toLocaleLowerCase("en");
    if (labels.has(key)) return "invalid_custom_fields";
    labels.add(key);
  }
  return null;
}

function pointError(point: ModificationPoint, today: string): ModificationFieldError | null {
  if ((point.on === null) !== (point.precision === null)) return "invalid_precision";
  if ((point.km === null) !== (point.kmPrecision === null)) return "invalid_precision";
  if (point.on !== null && point.precision !== null) {
    if (!isCalendarDate(point.on)) return "invalid_date";
    if (point.precision === "month" && !point.on.endsWith("-01")) return "invalid_date";
    if (compareCalendarDates(point.on, "1900-01-01") < 0) return "invalid_date";
    if (compareCalendarDates(earliestDay(point.on, point.precision), today) > 0)
      return "future_date";
  }
  if (
    point.km !== null &&
    (!Number.isInteger(point.km) || point.km < 0 || point.km > MODIFICATION_KM_MAX)
  )
    return "invalid_precision";
  return null;
}

function pointIsEmpty(point: ModificationPoint): boolean {
  return (
    point.on === null && point.precision === null && point.km === null && point.kmPrecision === null
  );
}

/**
 * A removal can have happened no earlier than the installation: the removal's latest possible
 * day must not be before the installation's earliest possible day (a month compares by its
 * whole span, so "Jul 2024" removed after "15 Jul 2024" installed is accepted).
 */
export function removedBeforeInstalled(
  installed: Pick<ModificationPoint, "on" | "precision">,
  removed: Pick<ModificationPoint, "on" | "precision">
): boolean {
  if (!installed.on || !installed.precision || !removed.on || !removed.precision) return false;
  return (
    compareCalendarDates(
      latestDay(removed.on, removed.precision),
      earliestDay(installed.on, installed.precision)
    ) < 0
  );
}

/** The vehicle's acquisition, used by the "Fitted before I bought it" rule. */
export type AcquisitionFacts = { acquiredOn: string | null; acquisitionKm: number | null };

/**
 * "Fitted before I bought it" excludes an installation after the acquisition: an installed date
 * whose earliest possible day is after the acquisition date, or an installed km above the
 * acquisition km. Unknown acquisition facts cannot refuse anything.
 */
export function installedAfterAcquisition(
  installed: ModificationPoint,
  acquisition: AcquisitionFacts
): boolean {
  if (
    installed.on !== null &&
    installed.precision !== null &&
    acquisition.acquiredOn !== null &&
    compareCalendarDates(earliestDay(installed.on, installed.precision), acquisition.acquiredOn) > 0
  )
    return true;
  return (
    installed.km !== null &&
    acquisition.acquisitionKm !== null &&
    installed.km > acquisition.acquisitionKm
  );
}

/**
 * Normalizes before validation: an installed modification has no removal fields, so editing a
 * removed modification back to Installed clears them.
 */
export function normalizeModificationFields(fields: ModificationFields): ModificationFields {
  return fields.status === "installed" ? { ...fields, removed: EMPTY_MODIFICATION_POINT } : fields;
}

/** Every field rule of a (normalized) modification; the database CHECKs enforce most again. */
export function modificationFieldsError(
  fields: ModificationFields,
  today: string,
  acquisition: AcquisitionFacts
): ModificationFieldError | null {
  if (!boundedText(fields.name, MODIFICATION_NAME_MAX_LENGTH)) return "invalid_name";
  if (fields.brand !== null && !boundedText(fields.brand, MODIFICATION_BRAND_MAX_LENGTH))
    return "invalid_text";
  if (
    fields.partNumber !== null &&
    !boundedText(fields.partNumber, MODIFICATION_PART_NUMBER_MAX_LENGTH)
  )
    return "invalid_text";
  if (
    fields.notes !== null &&
    (fields.notes.length < 1 || fields.notes.length > MODIFICATION_NOTES_MAX_LENGTH)
  )
    return "invalid_text";
  if (fields.url !== null && !isValidModificationUrl(fields.url)) return "invalid_url";
  const custom = customFieldsError(fields.customFields);
  if (custom) return custom;
  const installed = pointError(fields.installed, today);
  if (installed) return installed;
  if (fields.status === "installed" && !pointIsEmpty(fields.removed))
    return "removed_fields_not_allowed";
  const removed = pointError(fields.removed, today);
  if (removed) return removed;
  if (removedBeforeInstalled(fields.installed, fields.removed)) return "invalid_date_range";
  if (
    fields.installed.km !== null &&
    fields.removed.km !== null &&
    fields.removed.km < fields.installed.km
  )
    return "invalid_km_range";
  if (fields.fittedBeforeOwnership && installedAfterAcquisition(fields.installed, acquisition))
    return "installed_after_acquisition";
  return null;
}

/**
 * "Mark as removed": the removal point (date, km or neither) and an optional note appended to the
 * notes after a blank line. Returns the fields to save; the caller validates them as usual.
 */
export function markRemovedFields(
  fields: ModificationFields,
  removal: { removed: ModificationPoint; note: string | null }
): ModificationFields {
  const note = removal.note?.trim() ? removal.note.trim() : null;
  const notes = note ? (fields.notes ? `${fields.notes}\n\n${note}` : note) : fields.notes;
  return { ...fields, status: "removed", removed: removal.removed, notes };
}

// ---------------------------------------------------------------------------------------------
// Labels

const dayFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC"
});
const monthFormatter = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC"
});
const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

/** "15 Jul 2024" for an exact day, "Jul 2024" for a month. */
export function formatModificationDate(on: string, precision: TireDatePrecision): string {
  const date = new Date(`${on}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return on;
  return (precision === "month" ? monthFormatter : dayFormatter).format(date);
}

/** "68,500 km", or "≈68,500 km" when approximate. */
export function formatModificationKm(km: number, precision: RecordPrecision | null): string {
  return `${precision === "approximate" ? "≈" : ""}${integer.format(km)} km`;
}

/**
 * The installed date text: the date ("15 Jul 2024", "Jul 2024"); for a part fitted before
 * ownership "Before 8 Jul 2024" (the acquisition date) or "Came with the car" without one;
 * `null` when nothing is known.
 */
export function installedDateLabel(
  modification: Pick<ModificationFields, "installed" | "fittedBeforeOwnership">,
  acquiredOn: string | null
): string | null {
  if (modification.fittedBeforeOwnership)
    return acquiredOn
      ? `Before ${formatModificationDate(acquiredOn, "exact")}`
      : "Came with the car";
  const { on, precision } = modification.installed;
  return on && precision ? formatModificationDate(on, precision) : null;
}

/** The km text of a point ("68,500 km", "≈68,500 km") or `null`. */
export function pointKmLabel(point: ModificationPoint): string | null {
  return point.km === null ? null : formatModificationKm(point.km, point.kmPrecision);
}

/** "Removed 3 Mar 2025" / "Removed Mar 2025" / "Removed" (date unknown). */
export function removedLabel(modification: Pick<ModificationFields, "status" | "removed">) {
  if (modification.status !== "removed") return null;
  const { on, precision } = modification.removed;
  return on && precision ? `Removed ${formatModificationDate(on, precision)}` : "Removed";
}

// ---------------------------------------------------------------------------------------------
// Ordering and chips

export const MODIFICATION_FILTERS = ["installed", "removed", "all"] as const;
export type ModificationFilter = (typeof MODIFICATION_FILTERS)[number];

/** `?status=` → filter; anything else is the default (Installed). */
export function parseModificationFilter(value: unknown): ModificationFilter {
  return value === "removed" || value === "all" ? value : "installed";
}

type Orderable = Pick<
  ModificationRecord,
  "id" | "status" | "fittedBeforeOwnership" | "installed" | "removed" | "createdAt"
>;

function newerFirst(a: Orderable, b: Orderable): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id);
}

function installedGroup(modification: Orderable): number {
  if (modification.fittedBeforeOwnership) return 2;
  return modification.installed.on ? 0 : 1;
}

/** Installed: newest installed date first, then undated, then fitted before ownership. */
export function compareInstalled(a: Orderable, b: Orderable): number {
  const group = installedGroup(a) - installedGroup(b);
  if (group !== 0) return group;
  if (installedGroup(a) === 0 && a.installed.on && b.installed.on) {
    const byDate = compareCalendarDates(b.installed.on, a.installed.on);
    if (byDate !== 0) return byDate;
  }
  return newerFirst(a, b);
}

/** Removed: newest removed date first, undated removals last. */
export function compareRemoved(a: Orderable, b: Orderable): number {
  if (a.removed.on && b.removed.on) {
    const byDate = compareCalendarDates(b.removed.on, a.removed.on);
    if (byDate !== 0) return byDate;
  } else if (a.removed.on || b.removed.on) return a.removed.on ? -1 : 1;
  return newerFirst(a, b);
}

/** The modifications of one chip, ordered (All = installed ones, then removed ones). */
export function orderModifications<T extends Orderable>(
  modifications: readonly T[],
  filter: ModificationFilter
): T[] {
  const installed = modifications.filter((entry) => entry.status === "installed");
  const removed = modifications.filter((entry) => entry.status === "removed");
  installed.sort(compareInstalled);
  removed.sort(compareRemoved);
  if (filter === "installed") return installed;
  if (filter === "removed") return removed;
  return [...installed, ...removed];
}

export function modificationCounts(
  modifications: ReadonlyArray<Pick<ModificationRecord, "status">>
): Record<ModificationFilter, number> {
  const removed = modifications.filter((entry) => entry.status === "removed").length;
  return {
    installed: modifications.length - removed,
    removed,
    all: modifications.length
  };
}

// ---------------------------------------------------------------------------------------------
// Cost, deletion and expense links

export type ModificationCost =
  /** No linked expense and the part came with the car. */
  | { kind: "came_with_car" }
  /** No linked expense. */
  | { kind: "none" }
  /** Derived from the linked canonical expense rows only. */
  | { kind: "recorded"; expenseCount: number; summary: RecordedCostSummary };

/**
 * The cost of a modification, derived from its linked expense rows only (never typed in): the sum
 * of known amounts, approximate when any is, unknown amounts counted separately (never €0).
 */
export function modificationCost(
  modification: Pick<ModificationFields, "fittedBeforeOwnership">,
  expenses: ReadonlyArray<Pick<ExpenseRecord, "amountCents" | "amountPrecision">>
): ModificationCost {
  if (expenses.length === 0)
    return modification.fittedBeforeOwnership ? { kind: "came_with_car" } : { kind: "none" };
  return {
    kind: "recorded",
    expenseCount: expenses.length,
    summary: summarizeRecordedCosts(expenses)
  };
}

/** Delete only a modification with no linked expense and no attachment; otherwise remove it. */
export function modificationDeletable(input: {
  expenseCount: number;
  attachmentCount: number;
}): boolean {
  return input.expenseCount === 0 && input.attachmentCount === 0;
}

export type ExpenseLinkError = "expense_link_conflict" | "invalid_modification";

/**
 * An expense belongs to at most one tire set or modification, and a fuel expense never belongs
 * to a modification (fuel is recorded through refuels).
 */
export function expenseLinkError(input: {
  category: ExpenseCategory;
  tireSetId: string | null;
  modificationId: string | null;
}): ExpenseLinkError | null {
  if (input.modificationId === null) return null;
  if (input.tireSetId !== null) return "expense_link_conflict";
  if (input.category === "fuel") return "invalid_modification";
  return null;
}
