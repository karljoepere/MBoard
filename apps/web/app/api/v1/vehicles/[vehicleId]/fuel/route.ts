import { REFUEL_PAGE_SIZE } from "@mboard/domain";

import { apiError } from "@/lib/server/api";
import { parseYear } from "@/lib/server/fuel-validation";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { fuelService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * The Fuel page view (M7) under `?year=2026` (absent = All time): grade options, years with
 * refuels, the summary, the top three stations, the monthly and price chart data (each `null` when
 * not meaningful), the first page of refuels and the owner's stations. Read-only.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const year = parseYear(new URL(request.url).searchParams.get("year"));
  if (year === undefined) return apiError(400, "invalid_request", "The year is not valid.");
  const view = await fuelService.view(guard.principal, guard.ids.vehicleId, year, REFUEL_PAGE_SIZE);
  if (!view) return apiError(404, "not_found", "Not found.");
  return privateJson({ data: view });
}
