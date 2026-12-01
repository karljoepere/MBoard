import {
  DISTANCE_BEFORE_KINDS,
  RECORD_PRECISIONS,
  TIRE_DATE_PRECISIONS,
  TIRE_KM_MAX,
  TIRE_MARKING_PATTERN,
  TIRE_TYPE_KEYS,
  isCalendarDate
} from "@mboard/domain";
import { z } from "zod";

/*
 * Request bodies of the Milestone 6 wheels and tires routes. Bodies are strict (unknown fields are
 * rejected); the domain service and the database CHECKs enforce the same rules again.
 */

const calendarDate = z.iso.date().refine(isCalendarDate, "Invalid calendar date.");
const idempotencyKey = z.uuid();
const kilometres = z.number().int().min(0).max(TIRE_KM_MAX);
const precision = z.enum(RECORD_PRECISIONS);
const NO_CONTROL = /^[^\p{Cc}]*$/u;

/** Optional text: trimmed, bounded, and an empty string is stored as unknown (`null`). */
const optionalText = (maximum: number) =>
  z
    .string()
    .trim()
    .max(maximum)
    .regex(NO_CONTROL, "Control characters are not allowed.")
    .nullable()
    .transform((value) => (value === null || value === "" ? null : value));

/** Notes keep their line breaks; only other control characters are refused. */
const notes = z
  .string()
  .max(2000)
  .nullable()
  .transform((value) => (value === null || value.trim() === "" ? null : value.trim()));

const requiredName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(NO_CONTROL, "Control characters are not allowed.");

const wheelAxle = z
  .object({
    diameterIn: z.number().min(10).max(30).multipleOf(0.5).nullable(),
    widthIn: z.number().min(3).max(15).multipleOf(0.5).nullable(),
    offsetMm: z.number().int().min(-100).max(150).nullable()
  })
  .strict();

const spacer = z.number().int().min(0).max(50);

const wheelSetFields = z
  .object({
    brand: optionalText(60),
    model: optionalText(60),
    front: wheelAxle,
    rear: wheelAxle,
    frontSpacerMm: spacer,
    rearSpacerMm: spacer,
    notes
  })
  .strict();

const nameRequired = (value: { brand: string | null; model: string | null }) =>
  value.brand !== null || value.model !== null;
const nameMessage = { message: "Enter the brand, the model or both.", path: ["brand"] };

export const wheelSetUpdateSchema = wheelSetFields.refine(nameRequired, nameMessage);

export const wheelSetCreateSchema = wheelSetFields
  .extend({ idempotencyKey })
  .strict()
  .refine(nameRequired, nameMessage);

const tireSize = z
  .object({
    widthMm: z.number().int().min(125).max(405).multipleOf(5),
    aspectRatio: z.number().int().min(20).max(95),
    rimDiameterIn: z.number().min(10).max(30).multipleOf(0.5),
    marking: z
      .string()
      .trim()
      .nullable()
      .transform((value) => (value === null || value === "" ? null : value))
      .refine((value) => value === null || TIRE_MARKING_PATTERN.test(value), {
        message: "Use a short marking such as 94V or 92Y XL."
      })
  })
  .strict();

const distanceBefore = z
  .object({ kind: z.enum(DISTANCE_BEFORE_KINDS), km: kilometres.nullable() })
  .strict()
  .refine(
    (value) =>
      value.kind === "new"
        ? value.km === null || value.km === 0
        : value.kind === "unknown"
          ? value.km === null
          : value.km !== null,
    {
      message: "New tires have 0 km, unknown has no km, and About/Exactly need a value.",
      path: ["km"]
    }
  )
  .transform((value) => ({
    kind: value.kind,
    km: value.kind === "new" ? 0 : value.kind === "unknown" ? null : value.km
  }));

const tireSetFields = {
  brand: requiredName,
  model: requiredName,
  type: z.enum(TIRE_TYPE_KEYS),
  front: tireSize,
  rear: tireSize,
  wheelSetId: z.uuid().nullable(),
  distanceBefore,
  notes,
  /** Confirms moving the chosen wheels away from another stored set. */
  detachWheelsFromOtherSet: z.boolean().optional().default(false)
};

const kmPrecisionConsistent = (value: { km: number | null; kmPrecision: string | null }) =>
  (value.km === null) === (value.kmPrecision === null);
const kmPrecisionMessage = {
  message: "Give the odometer precision (About or Exactly) with an odometer value and only then.",
  path: ["kmPrecision"]
};

const swapPoint = {
  date: calendarDate,
  km: kilometres.nullable(),
  kmPrecision: precision.nullable()
};

const mountSchema = z
  .object({
    ...swapPoint,
    expectedOpenPeriodId: z.uuid().nullable(),
    confirmChronology: z.boolean().optional().default(false)
  })
  .strict()
  .refine(kmPrecisionConsistent, kmPrecisionMessage);

export const tireSetCreateSchema = z
  .object({ ...tireSetFields, idempotencyKey, mount: mountSchema.nullable().optional() })
  .strict()
  .transform((value) => ({ ...value, mount: value.mount ?? null }));

export const tireSetUpdateSchema = z.object(tireSetFields).strict();

const fittingCost = z
  .object({
    amountCents: z.number().int().min(0).max(1_000_000_000).nullable(),
    amountPrecision: precision.optional().default("exact"),
    performer: optionalText(200)
  })
  .strict()
  .refine((value) => value.amountPrecision !== "approximate" || value.amountCents !== null, {
    message: "An approximate amount needs a value.",
    path: ["amountPrecision"]
  });

export const tireSwitchSchema = z
  .object({
    ...swapPoint,
    targetTireSetId: z.uuid(),
    expectedOpenPeriodId: z.uuid().nullable(),
    fittingCost: fittingCost.nullable(),
    idempotencyKey,
    confirmChronology: z.boolean().optional().default(false)
  })
  .strict()
  .refine(kmPrecisionConsistent, kmPrecisionMessage);

export const changeWheelsSchema = z
  .object({
    ...swapPoint,
    wheelSetId: z.uuid(),
    expectedOpenPeriodId: z.uuid().nullable(),
    idempotencyKey,
    confirmChronology: z.boolean().optional().default(false),
    detachWheelsFromOtherSet: z.boolean().optional().default(false)
  })
  .strict()
  .refine(kmPrecisionConsistent, kmPrecisionMessage);

/** A period boundary; a month-precision date is normalized to the month's first day. */
const boundary = z
  .object({
    on: calendarDate,
    precision: z.enum(TIRE_DATE_PRECISIONS),
    km: kilometres.nullable(),
    kmPrecision: precision.nullable()
  })
  .strict()
  .refine(kmPrecisionConsistent, kmPrecisionMessage)
  .transform((value) => ({
    ...value,
    on: value.precision === "month" ? `${value.on.slice(0, 8)}01` : value.on
  }));

export const pastPeriodSchema = z
  .object({ wheelSetId: z.uuid(), start: boundary, end: boundary, idempotencyKey })
  .strict();

export const periodUpdateSchema = z
  .object({ wheelSetId: z.uuid(), start: boundary, end: boundary.nullable() })
  .strict();

export const nearestReadingQuery = z.object({ date: calendarDate });

/** `POST …/tire-sets/{id}/archive`: an optional body; no body archives only the set. */
export const tireSetArchiveSchema = z
  .object({ alsoArchiveWheels: z.boolean().optional() })
  .strict();
