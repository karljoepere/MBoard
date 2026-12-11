import { z } from "zod";

import { INVITATION_HOURS } from "../invitation-rules";

const nullableShortText = (maximum: number) => z.string().trim().min(1).max(maximum).nullable();

export const vehicleWriteSchema = z
  .object({
    registrationNumber: nullableShortText(32),
    vin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-HJ-NPR-Z0-9]{17}$/)
      .nullable(),
    model: z.string().trim().min(1).max(120),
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

export const odometerWriteSchema = z
  .object({
    km: z.number().int().nonnegative().max(9_999_999),
    measuredAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value))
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
    name: z.string().trim().min(1).max(100),
    password: z.string().min(12).max(128),
    token: z
      .string()
      .min(40)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/)
  })
  .strict();

/**
 * Vehicle PATCH body: the vehicle fields plus an optional `confirmVinCorrection`, which must be
 * `true` to change an existing unverified VIN (the server enforces the VIN policy).
 */
export function parseVehicleUpdate(body: unknown) {
  const { confirmVinCorrection, ...vehicle } =
    body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  return {
    input: vehicleWriteSchema.parse(vehicle),
    confirmVinCorrection: z.boolean().optional().parse(confirmVinCorrection) === true
  };
}
