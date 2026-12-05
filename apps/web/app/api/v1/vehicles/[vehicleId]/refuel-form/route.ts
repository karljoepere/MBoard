import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { fuelService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * What the Add refuel dialog needs (M7): the vehicle's grade options (or why it has no refuels),
 * "now" in Europe/Tallinn, the most-used station chips and the owner's stations. Read-only.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const form = await fuelService.formContext(guard.principal, guard.ids.vehicleId);
  if (!form) return apiError(404, "not_found", "Not found.");
  return privateJson({ data: form });
}
