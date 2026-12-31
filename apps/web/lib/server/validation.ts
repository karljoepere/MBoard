import { MAX_MANUAL_ODOMETER_FUTURE_SKEW_MS } from "@mboard/db";
import { z } from "zod";

import { INVITATION_HOURS } from "../invitation-rules";
import { requiredText } from "./text-validation";

const nullableShortText = (maximum: number) => requiredText(maximum).nullable();

export const vehicleWriteSchema = z
  .object({
    registrationNumber: nullableShortText(32),
    vin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-HJ-NPR-Z0-9]{17}$/)
      .nullable(),
    model: requiredText(120),
    chassis: nullableShortText(40),
    modelYear: z.number().int().min(1886).max(2200).nullable(),
    engine: nullableShortText(80),
    fuelType: z.enum(["gasoline", "diesel", "electric", "hybrid", "other"]).nullable(),
    preferredFuelGrade: nullableShortText(40),
    fuelTankLiters: z.number().positive().max(9999.99).nullable(),
    acquiredOn: z.iso.date().nullable(),
    acquisitionKm: z.number().int().nonnegative().max(9_999_999).nullable(),
    acquisitionPriceEurCents: z.number().int().nonnegative().max(2_147_483_647).nullable()
  })
  .strict()
  .transform((value) => ({
    ...value,
    fuelTankLiters: value.fuelTankLiters === null ? null : value.fuelTankLiters.toFixed(2)
  }));

/** Whole kilometres, for every manual reading. */
export const odometerKm = z.number().int().nonnegative().max(9_999_999);

export const odometerWriteSchema = z
  .object({
    km: odometerKm,
    measuredAt: z.iso
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      // The repository applies the same rule and would answer a server error.
      .refine((value) => value.getTime() <= Date.now() + MAX_MANUAL_ODOMETER_FUTURE_SKEW_MS, {
        message: "The time cannot be in the future."
      }),
    /** Save a reading far above the last one (M12h). */
    confirmJump: z.boolean().optional().default(false)
  })
  .strict();

export const invitationIssueSchema = z
  .object({
    email: z.email().transform((value) => value.trim().toLowerCase()),
    expiresInHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 30)
      .default(INVITATION_HOURS)
  })
  .strict();

export const invitationRegistrationSchema = z
  .object({
    email: z.email().transform((value) => value.trim().toLowerCase()),
    name: requiredText(100),
    password: z.string().min(12).max(128),
    token: z
      .string()
      .min(40)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/)
  })
  .strict();

/**
 * Vehicle PATCH body: the vehicle fields, the `updatedAt` they were edited from (M12h) and an
 * optional `confirmVinCorrection`, which must be
 * `true` to change an existing unverified VIN (the server enforces the VIN policy).
 */
export function parseVehicleUpdate(body: unknown) {
  const { confirmVinCorrection, updatedAt, ...vehicle } =
    body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  return {
    input: vehicleWriteSchema.parse(vehicle),
    updatedAt: new Date(z.iso.datetime({ offset: true }).parse(updatedAt)),
    confirmVinCorrection: z.boolean().optional().parse(confirmVinCorrection) === true
  };
}
