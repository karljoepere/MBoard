import {
  ACTION_ITEM_KINDS,
  ACTION_ITEM_PRIORITIES,
  ACTION_ITEM_STATUSES,
  APP_PROVENANCE,
  COVERAGES,
  EXPENSE_CATEGORY_KEYS,
  MAINTENANCE_CATALOGUE_KEYS,
  OWNERSHIP_SCOPES,
  HISTORY_PAGE_MAX,
  HISTORY_PAGE_SIZE,
  RECORD_PRECISIONS,
  compareCalendarDates,
  decodeHistoryCursor,
  isCalendarDate,
  type HistoryFilter,
  type HistorySortKey
} from "@mboard/domain";
import { z } from "zod";

import { optionalNotes, optionalText, requiredText } from "./text-validation";

const calendarDate = z.iso.date().refine(isCalendarDate, "Invalid calendar date.");

const kilometres = z.number().int().min(0).max(9_999_999);
const cents = z.number().int().min(0).max(1_000_000_000);
const idempotencyKey = z.uuid();

const scheduleFields = {
  intervalKm: z.number().int().min(1).max(1_000_000).nullable(),
  intervalMonths: z.number().int().min(1).max(600).nullable(),
  notes: optionalNotes(2000),
  baselineOn: calendarDate.nullable(),
  baselineKm: kilometres.nullable()
};

const intervalRequired = (value: { intervalKm: number | null; intervalMonths: number | null }) =>
  value.intervalKm !== null || value.intervalMonths !== null;
const intervalMessage = {
  message: "Configure a distance interval, a time interval, or both.",
  path: ["intervalKm"]
};

export const scheduleCreateSchema = z
  .object({
    type: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("catalogue"), key: z.enum(MAINTENANCE_CATALOGUE_KEYS) }).strict(),
      z.object({ kind: z.literal("custom"), customTypeId: z.uuid() }).strict(),
      z.object({ kind: z.literal("new_custom"), name: requiredText(80) }).strict()
    ]),
    ...scheduleFields
  })
  .strict()
  .refine(intervalRequired, intervalMessage);

export const scheduleUpdateSchema = z
  .object({ ...scheduleFields, active: z.boolean() })
  .strict()
  .refine(intervalRequired, intervalMessage);

const precision = z.enum(RECORD_PRECISIONS);

/** Latest possible date not before the earliest; a range is optional (M5c). */
const dateRangeValid = (value: {
  occurredOn: string;
  occurredOnLatest?: string | null | undefined;
}) =>
  value.occurredOnLatest == null ||
  compareCalendarDates(value.occurredOnLatest, value.occurredOn) >= 0;
const dateRangeMessage = {
  message: "The latest possible date cannot be before the earliest date.",
  path: ["occurredOnLatest"]
};

const workItemSchema = z
  .object({
    description: requiredText(300),
    scheduleId: z.uuid().nullable(),
    performed: z.boolean()
  })
  .strict();

const eventFields = {
  occurredOn: calendarDate,
  odometerKm: kilometres.nullable(),
  performer: optionalText(120),
  notes: optionalNotes(2000),
  workItems: z.array(workItemSchema).min(1).max(50)
};

const odometerPrecisionValid = (value: {
  odometerKm: number | null;
  odometerPrecision?: string | null | undefined;
}) =>
  value.odometerPrecision === undefined ||
  (value.odometerKm === null) === (value.odometerPrecision === null);
const odometerPrecisionMessage = {
  message: "Odometer precision is required with an odometer value and only then.",
  path: ["odometerPrecision"]
};

/**
 * PATCH replaces every editable field (M5c fields included, so nothing is silently reset).
 * Provenance (`source`, `sourceReference`) is never accepted: it is kept from creation.
 */
export const serviceEventUpdateSchema = z
  .object({
    ...eventFields,
    ownershipScope: z.enum(OWNERSHIP_SCOPES),
    occurredOnLatest: calendarDate.nullable(),
    odometerPrecision: precision.nullable(),
    coverage: z.enum(COVERAGES),
    /** Save an odometer far above the last reading (M12h). */
    confirmJump: z.boolean().optional().default(false),
    /** Also move the linked expenses that have the event's previous date (M12h). */
    moveExpenseDates: z.boolean().optional().default(false)
  })
  .strict()
  .refine(dateRangeValid, dateRangeMessage)
  .refine(odometerPrecisionValid, odometerPrecisionMessage);

const eventExpenseSchema = z
  .object({
    category: z.enum(EXPENSE_CATEGORY_KEYS),
    amountCents: cents.nullable(),
    amountPrecision: precision.optional(),
    description: optionalText(200)
  })
  .strict()
  .refine((value) => value.amountPrecision !== "approximate" || value.amountCents !== null, {
    message: "An approximate amount needs a value.",
    path: ["amountPrecision"]
  });

/**
 * POST accepts the M5a body unchanged: the M5c fields are optional and default to an owner-period,
 * exact-day, paid-normally event (odometer precision `exact` when an odometer is given). Records
 * created through the API are always `source: app`.
 */
export const serviceEventCreateSchema = z
  .object({
    ...eventFields,
    ownershipScope: z.enum(OWNERSHIP_SCOPES).optional(),
    occurredOnLatest: calendarDate.nullable().optional(),
    odometerPrecision: precision.nullable().optional(),
    coverage: z.enum(COVERAGES).optional(),
    idempotencyKey,
    expense: eventExpenseSchema.nullable(),
    /** Save an odometer far above the last reading (M12h). */
    confirmJump: z.boolean().optional().default(false)
  })
  .strict()
  .refine(dateRangeValid, dateRangeMessage)
  .refine(odometerPrecisionValid, odometerPrecisionMessage)
  .refine((value) => value.ownershipScope !== "previous_owner" || value.expense === null, {
    message: "Work done by a previous owner cannot carry a cost.",
    path: ["expense"]
  })
  .transform(({ expense, ...value }) => ({
    ...value,
    ownershipScope: value.ownershipScope ?? "owner",
    occurredOnLatest: value.occurredOnLatest ?? null,
    odometerPrecision:
      value.odometerPrecision === undefined
        ? value.odometerKm === null
          ? null
          : ("exact" as const)
        : value.odometerPrecision,
    coverage: value.coverage ?? "none",
    ...APP_PROVENANCE,
    expense: expense
      ? { ...expense, amountPrecision: expense.amountPrecision ?? ("exact" as const) }
      : null
  }));

const expenseFields = {
  occurredOn: calendarDate,
  category: z.enum(EXPENSE_CATEGORY_KEYS),
  amountCents: cents.nullable(),
  description: optionalText(200),
  eventId: z.uuid().nullable()
};

const approximateAmountValid = (value: {
  amountCents: number | null;
  amountPrecision?: string | undefined;
}) => value.amountPrecision !== "approximate" || value.amountCents !== null;
const approximateAmountMessage = {
  message: "An approximate amount needs a value.",
  path: ["amountPrecision"]
};

/**
 * PATCH replaces every editable field (including the M6 `tireSetId` and the M9
 * `modificationId`); provenance is kept from creation.
 */
export const expenseUpdateSchema = z
  .object({
    ...expenseFields,
    occurredOnLatest: calendarDate.nullable(),
    amountPrecision: precision,
    tireSetId: z.uuid().nullable(),
    modificationId: z.uuid().nullable()
  })
  .strict()
  .refine(dateRangeValid, dateRangeMessage)
  .refine(approximateAmountValid, approximateAmountMessage);

/**
 * POST accepts the M5a body unchanged (exact day, exact amount, no tire set by default;
 * `source: app`).
 */
export const expenseCreateSchema = z
  .object({
    ...expenseFields,
    occurredOnLatest: calendarDate.nullable().optional(),
    amountPrecision: precision.optional(),
    tireSetId: z.uuid().nullable().optional(),
    modificationId: z.uuid().nullable().optional(),
    idempotencyKey
  })
  .strict()
  .refine(dateRangeValid, dateRangeMessage)
  .refine(approximateAmountValid, approximateAmountMessage)
  .transform((value) => ({
    ...value,
    occurredOnLatest: value.occurredOnLatest ?? null,
    amountPrecision: value.amountPrecision ?? ("exact" as const),
    tireSetId: value.tireSetId ?? null,
    modificationId: value.modificationId ?? null,
    ...APP_PROVENANCE
  }));

const actionItemFields = {
  kind: z.enum(ACTION_ITEM_KINDS),
  title: requiredText(160),
  status: z.enum(ACTION_ITEM_STATUSES),
  priority: z.enum(ACTION_ITEM_PRIORITIES),
  deadlineOn: calendarDate.nullable(),
  estimatedCostCents: cents.nullable(),
  notes: optionalNotes(2000),
  resolvedByEventId: z.uuid().nullable()
};

const resolutionRequiresCompletion = {
  message: "Only a completed action item can be linked to a resolving event.",
  path: ["resolvedByEventId"]
};

export const actionItemUpdateSchema = z
  .object(actionItemFields)
  .strict()
  .refine(
    (value) => value.resolvedByEventId === null || value.status === "completed",
    resolutionRequiresCompletion
  );

export const actionItemCreateSchema = z
  .object({ ...actionItemFields, idempotencyKey })
  .strict()
  .refine(
    (value) => value.resolvedByEventId === null || value.status === "completed",
    resolutionRequiresCompletion
  );

/** History filters from page search parameters; anything invalid falls back to "all". */
export function parseHistoryFilter(
  params: Record<string, string | string[] | undefined>
): HistoryFilter {
  const single = (name: string) => {
    const value = params[name];
    return typeof value === "string" ? value : undefined;
  };
  const type = single("type");
  const category = z.enum(EXPENSE_CATEGORY_KEYS).safeParse(single("category"));
  const from = calendarDate.safeParse(single("from"));
  const to = calendarDate.safeParse(single("to"));
  return {
    type: type === "events" || type === "expenses" ? type : "all",
    category: category.success ? category.data : null,
    from: from.success ? from.data : null,
    to: to.success ? to.data : null
  };
}

export type HistoryPageQuery =
  | { ok: true; filter: HistoryFilter; after: HistorySortKey | null; limit: number }
  | { ok: false; error: "invalid_cursor" | "invalid_request"; message: string };

/**
 * The paginated History API query (M5d). Filters are read exactly like the History page URL, so
 * "Show more" continues the same filtered timeline. The cursor must be one the server issued
 * (`400 invalid_cursor` otherwise) and `limit` an integer from 1 to `HISTORY_PAGE_MAX`.
 */
export function parseHistoryPageQuery(search: URLSearchParams): HistoryPageQuery {
  const filter = parseHistoryFilter(Object.fromEntries(search.entries()));
  const cursorText = search.get("cursor");
  const after = cursorText === null || cursorText === "" ? null : decodeHistoryCursor(cursorText);
  if (cursorText && after === null)
    return { ok: false, error: "invalid_cursor", message: "The page cursor is not valid." };
  const limitText = search.get("limit");
  if (limitText === null || limitText === "")
    return { ok: true, filter, after, limit: HISTORY_PAGE_SIZE };
  const limit = /^\d{1,3}$/.test(limitText) ? Number(limitText) : Number.NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_PAGE_MAX)
    return {
      ok: false,
      error: "invalid_request",
      message: `The page size must be a whole number from 1 to ${HISTORY_PAGE_MAX}.`
    };
  return { ok: true, filter, after, limit };
}
