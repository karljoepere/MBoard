import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * The vehicle's wheels, tire sets with status and distance, usage periods, linked expenses and
 * the latest odometer (read-only; used by the Tire switch quick action).
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const view = await tireService.view(guard.principal, guard.ids.vehicleId);
  if (!view) return apiError(404, "not_found", "Not found.");
  return privateJson({ data: view });
}
