import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { vehicleService } from "@/lib/server/services";

/** Archives a vehicle; its whole history is kept (M11a: DELETE now deletes permanently). */
export async function POST(
  request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  if (!(await vehicleService.archive(guard.principal, guard.ids.vehicleId)))
    return apiError(404, "not_found", "Vehicle not found.");
  return privateJson({ data: { archived: true } });
}
