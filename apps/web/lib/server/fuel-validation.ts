import {
  FUEL_CHAIN_KEYS,
  FUEL_GRADE_KEYS,
  FUEL_STATION_LOCATION_MAX,
  REFUEL_PAGE_MAX,
  REFUEL_PAGE_SIZE,
  REFUEL_TOTAL_MAX_CENTS,
  decodeRefuelCursor,
  isValidRefuelLitres,
  type RefuelCreateInput,
  type RefuelFields,
  type RefuelSortKey,
  type RefuelStationInput
} from "@mboard/domain";
import { z } from "zod";

import { requiredText } from "./text-validation";
import { odometerKm } from "./validation";

/*
 * Request bodies and queries of the Milestone 7 fuel routes. Bodies are strict (unknown fields are
 * rejected); the domain service and the database CHECKs enforce the same rules again.
 */

const location = requiredText(FUEL_STATION_LOCATION_MAX);

const chain = z.enum(FUEL_CHAIN_KEYS);

const station = z
  .union([z.object({ stationId: z.uuid() }).strict(), z.object({ chain, location }).strict()])
  .transform((value): RefuelStationInput =>
    "stationId" in value
      ? { kind: "existing", stationId: value.stationId }
      : { kind: "new", chain: value.chain, location: value.location }
  );

const refuelFieldsShape = {
  station,
  /** An ISO 8601 instant with an offset; stored as UTC. */
  refuelledAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  grade: z.enum(FUEL_GRADE_KEYS),
  litres: z
    .number()
    .refine(isValidRefuelLitres, "Litres must be more than 0 and at most 200, with two decimals."),
  totalCents: z.number().int().min(1).max(REFUEL_TOTAL_MAX_CENTS)
};

export const refuelUpdateSchema: z.ZodType<RefuelFields> = z.object(refuelFieldsShape).strict();

export const refuelCreateSchema = z
  .object({
    ...refuelFieldsShape,
    idempotencyKey: z.uuid(),
    /** Also saved as a manual reading; only for a car without BMW data (M12i). */
    odometerKm: odometerKm.nullable().optional().default(null),
    /** Save a reading far above the last one (ADR-032). */
    confirmJump: z.boolean().optional().default(false)
  })
  .strict()
  .transform(({ odometerKm: km, confirmJump, ...fields }): RefuelCreateInput => ({
    ...fields,
    odometer: km === null ? null : { km, confirmJump }
  }));

export const stationRenameSchema = z.object({ chain, location }).strict();

export type RefuelListQuery =
  | { ok: true; year: number | null; after: RefuelSortKey | null; limit: number }
  | { ok: false; error: string; message: string };

/** `?year=2026` (absent = All time), `cursor` from the previous page, `limit` 1–100 (default 20). */
export function parseRefuelListQuery(search: URLSearchParams): RefuelListQuery {
  const year = parseYear(search.get("year"));
  if (year === undefined)
    return { ok: false, error: "invalid_request", message: "The year is not valid." };
  const cursorText = search.get("cursor");
  const after = cursorText === null || cursorText === "" ? null : decodeRefuelCursor(cursorText);
  if (cursorText && after === null)
    return { ok: false, error: "invalid_cursor", message: "The page cursor is not valid." };
  const limitText = search.get("limit");
  if (limitText === null || limitText === "")
    return { ok: true, year, after, limit: REFUEL_PAGE_SIZE };
  const limit = /^\d{1,3}$/.test(limitText) ? Number(limitText) : Number.NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > REFUEL_PAGE_MAX)
    return {
      ok: false,
      error: "invalid_request",
      message: `The page size must be a whole number from 1 to ${REFUEL_PAGE_MAX}.`
    };
  return { ok: true, year, after, limit };
}

/** A four-digit year from 1900 to 2200, `null` for absent/empty/"all", `undefined` if invalid. */
export function parseYear(text: string | null | undefined): number | null | undefined {
  if (text === null || text === undefined || text === "" || text === "all") return null;
  if (!/^\d{4}$/.test(text)) return undefined;
  const year = Number(text);
  return year >= 1900 && year <= 2200 ? year : undefined;
}
