import { OdometerJumpError } from "@mboard/domain";

import { apiError, odometerJumpResponse } from "@/lib/server/api";
import { fuelErrorResponse } from "@/lib/server/fuel-routes";
import { parseRefuelListQuery, refuelCreateSchema } from "@/lib/server/fuel-validation";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { fuelService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * One page of the vehicle's refuels, newest first (M7): `?year=2026` (absent = All time), `cursor`
 * continues after the last refuel shown and `limit` is 1–100 (default 20). `meta` describes the
 * whole filtered list (count and version). A foreign or unknown vehicle is `404`.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const query = parseRefuelListQuery(new URL(request.url).searchParams);
  if (!query.ok) return apiError(400, query.error, query.message);
  const page = await fuelService.refuelPage(guard.principal, guard.ids.vehicleId, query.year, {
    after: query.after,
    limit: query.limit
  });
  if (!page) return apiError(404, "not_found", "Not found.");
  return privateJson({
    data: page.entries,
    meta: { nextCursor: page.nextCursor, totalCount: page.totalCount, version: page.version }
  });
}

/**
 * Records a refuel and its fuel expense in one transaction. A new chain + location creates the
 * station. A retry with the same idempotency key returns the original refuel (200).
 *
 * With `odometerKm` (M12i, only for a car without BMW data) a manual odometer reading at the same
 * time is saved in that transaction too, and `meta.odometer` says what became of it. A far too high
 * one is asked about first (`409 odometer_jump_confirmation_required`), and nothing is saved.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, refuelCreateSchema);
  if (!body.ok) return body.response;
  try {
    const result = await fuelService.createRefuel(guard.principal, guard.ids.vehicleId, body.data);
    if (!result.ok) return fuelErrorResponse(result.error);
    const { record, created, odometer } = result.value;
    return privateJson(
      { data: record, meta: { duplicate: !created, odometer } },
      { status: created ? 201 : 200 }
    );
  } catch (error) {
    if (error instanceof OdometerJumpError) return odometerJumpResponse(error);
    throw error;
  }
}
