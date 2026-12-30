import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { vehicleService } from "@/lib/server/services";

/** Brings an archived vehicle back (M12h). BMW stays disconnected until a new sign-in. */
export async function POST(
  request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  if (!(await vehicleService.restore(guard.principal, guard.ids.vehicleId)))
    return apiError(404, "not_found", "Archived vehicle not found.");
  return privateJson({ data: { restored: true } });
}
