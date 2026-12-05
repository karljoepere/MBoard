import { fuelErrorResponse } from "@/lib/server/fuel-routes";
import { stationRenameSchema } from "@/lib/server/fuel-validation";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { fuelService } from "@/lib/server/services";

type Context = { params: Promise<{ stationId: string }> };

/**
 * Renames one of the owner's stations (chain and location). The rename applies to every refuel
 * of every vehicle; a name another station already has is refused with `409 station_exists`.
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, stationRenameSchema);
  if (!body.ok) return body.response;
  const result = await fuelService.renameStation(guard.principal, guard.ids.stationId, body.data);
  if (!result.ok) return fuelErrorResponse(result.error);
  return privateJson({ data: result.value });
}
