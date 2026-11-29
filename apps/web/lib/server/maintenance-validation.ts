import {
  ACTION_ITEM_KINDS,
  ACTION_ITEM_PRIORITIES,
  ACTION_ITEM_STATUSES,
  EXPENSE_CATEGORY_KEYS,
  MAINTENANCE_CATALOGUE_KEYS,
  isCalendarDate,
  type HistoryFilter
} from "@mboard/domain";
import { z } from "zod";

const calendarDate = z.iso.date().refine(isCalendarDate, "Invalid calendar date.");

/** Optional text: trimmed, bounded, and an empty string is stored as unknown (`null`). */
const optionalText = (maximum: number) =>
  z
    .string()
    .trim()
    .max(maximum)
    .nullable()
    .transform((value) => (value === null || value === "" ? null : value));

const kilometres = z.number().int().min(0).max(9_999_999);
const cents = z.number().int().min(0).max(1_000_000_000);
const idempotencyKey = z.uuid();

const scheduleFields = {
  intervalKm: z.number().int().min(1).max(1_000_000).nullable(),
  intervalMonths: z.number().int().min(1).max(600).nullable(),
  notes: optionalText(2000),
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
      z.object({ kind: z.literal("new_custom"), name: z.string().trim().min(1).max(80) }).strict()
    ]),
    ...scheduleFields
  })
  .strict()
  .refine(intervalRequired, intervalMessage);

export const scheduleUpdateSchema = z
  .object({ ...scheduleFields, active: z.boolean() })
  .strict()
  .refine(intervalRequired, intervalMessage);

const workItemSchema = z
  .object({
    description: z.string().trim().min(1).max(300),
    scheduleId: z.uuid().nullable(),
    performed: z.boolean()
  })
  .strict();

const eventFields = {
  occurredOn: calendarDate,
  odometerKm: kilometres.nullable(),
  performer: optionalText(120),
  notes: optionalText(2000),
  workItems: z.array(workItemSchema).min(1).max(50)
};

export const serviceEventUpdateSchema = z.object(eventFields).strict();

export const serviceEventCreateSchema = z
  .object({
    ...eventFields,
    idempotencyKey,
    expense: z
      .object({
        category: z.enum(EXPENSE_CATEGORY_KEYS),
        amountCents: cents.nullable(),
        description: optionalText(200)
      })
      .strict()
      .nullable()
  })
  .strict();

const expenseFields = {
  occurredOn: calendarDate,
  category: z.enum(EXPENSE_CATEGORY_KEYS),
  amountCents: cents.nullable(),
  description: optionalText(200),
  eventId: z.uuid().nullable()
};

export const expenseUpdateSchema = z.object(expenseFields).strict();
export const expenseCreateSchema = z.object({ ...expenseFields, idempotencyKey }).strict();

const actionItemFields = {
  kind: z.enum(ACTION_ITEM_KINDS),
  title: z.string().trim().min(1).max(160),
  status: z.enum(ACTION_ITEM_STATUSES),
  priority: z.enum(ACTION_ITEM_PRIORITIES),
  deadlineOn: calendarDate.nullable(),
  estimatedCostCents: cents.nullable(),
  notes: optionalText(2000),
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
