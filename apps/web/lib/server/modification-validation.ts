import {
  CUSTOM_FIELDS_MAX,
  CUSTOM_FIELD_LABEL_MAX_LENGTH,
  CUSTOM_FIELD_VALUE_MAX_LENGTH,
  MODIFICATION_BRAND_MAX_LENGTH,
  MODIFICATION_CATEGORY_KEYS,
  MODIFICATION_KM_MAX,
  MODIFICATION_NAME_MAX_LENGTH,
  MODIFICATION_NOTES_MAX_LENGTH,
  MODIFICATION_PART_NUMBER_MAX_LENGTH,
  MODIFICATION_STATUSES,
  RECORD_PRECISIONS,
  TIRE_DATE_PRECISIONS,
  EMPTY_MODIFICATION_POINT,
  isCalendarDate,
  isValidModificationUrl,
  type ModificationFields
} from "@mboard/domain";
import { z } from "zod";

/*
 * Request bodies of the Milestone 9 modification routes. Bodies are strict (unknown fields are
 * rejected); the domain service and the database CHECKs enforce the same rules again.
 */

const NO_CONTROL = /^[^\p{Cc}]*$/u;
const calendarDate = z.iso.date().refine(isCalendarDate, "Invalid calendar date.");

/** Optional text: trimmed, bounded, and an empty string is stored as unknown (`null`). */
const optionalText = (maximum: number) =>
  z
    .string()
    .trim()
    .max(maximum)
    .regex(NO_CONTROL, "Control characters are not allowed.")
    .nullable()
    .transform((value) => (value === null || value === "" ? null : value));

/** Notes keep their line breaks. */
const notes = z
  .string()
  .max(MODIFICATION_NOTES_MAX_LENGTH)
  .nullable()
  .transform((value) => (value === null || value.trim() === "" ? null : value.trim()));

/** An http(s) link only (javascript:, data:, mailto: and other schemes are refused). */
const url = z
  .string()
  .trim()
  .nullable()
  .transform((value) => (value === null || value === "" ? null : value))
  .refine((value) => value === null || isValidModificationUrl(value), {
    message: "Enter a link that starts with http:// or https://."
  });

const singleLine = (maximum: number) =>
  z.string().trim().min(1).max(maximum).regex(NO_CONTROL, "Control characters are not allowed.");

const customFields = z
  .array(
    z
      .object({
        label: singleLine(CUSTOM_FIELD_LABEL_MAX_LENGTH),
        value: singleLine(CUSTOM_FIELD_VALUE_MAX_LENGTH)
      })
      .strict()
  )
  .max(CUSTOM_FIELDS_MAX)
  .refine(
    (fields) =>
      new Set(fields.map((field) => field.label.toLocaleLowerCase("en"))).size === fields.length,
    { message: "Each custom field needs its own label." }
  );

/** An optional date (exact or month, normalized to the 1st) and an optional km with precision. */
const point = z
  .object({
    on: calendarDate.nullable(),
    precision: z.enum(TIRE_DATE_PRECISIONS).nullable(),
    km: z.number().int().min(0).max(MODIFICATION_KM_MAX).nullable(),
    kmPrecision: z.enum(RECORD_PRECISIONS).nullable()
  })
  .strict()
  .refine((value) => (value.on === null) === (value.precision === null), {
    message: "A date needs its precision (exact or month).",
    path: ["precision"]
  })
  .refine((value) => (value.km === null) === (value.kmPrecision === null), {
    message: "Odometer precision needs an odometer value.",
    path: ["kmPrecision"]
  })
  .transform((value) => ({
    ...value,
    on: value.on !== null && value.precision === "month" ? `${value.on.slice(0, 8)}01` : value.on
  }));

const fields = {
  name: singleLine(MODIFICATION_NAME_MAX_LENGTH),
  category: z.enum(MODIFICATION_CATEGORY_KEYS),
  brand: optionalText(MODIFICATION_BRAND_MAX_LENGTH),
  partNumber: optionalText(MODIFICATION_PART_NUMBER_MAX_LENGTH),
  url,
  notes,
  status: z.enum(MODIFICATION_STATUSES),
  fittedBeforeOwnership: z.boolean(),
  installed: point,
  removed: point,
  originalPartKept: z.boolean().nullable(),
  customFields
};

/** PATCH replaces every editable field, so an edit never silently resets one. */
export const modificationUpdateSchema: z.ZodType<ModificationFields> = z.object(fields).strict();

/**
 * POST: the same fields plus the idempotency key; a new record is installed unless the status is
 * given, and the removal point may be omitted.
 */
export const modificationCreateSchema = z
  .object({
    ...fields,
    status: fields.status.optional(),
    removed: point.optional(),
    idempotencyKey: z.uuid()
  })
  .strict()
  .transform((value) => ({
    ...value,
    status: value.status ?? ("installed" as const),
    removed: value.removed ?? EMPTY_MODIFICATION_POINT
  }));
