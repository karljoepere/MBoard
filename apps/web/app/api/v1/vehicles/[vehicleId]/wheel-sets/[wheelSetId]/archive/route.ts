import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";

type Context = { params: Promise<{ vehicleId: string; wheelSetId: string }> };

/** Archives wheels that no non-archived tire set is mounted on. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await tireService.setWheelSetArchived(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.wheelSetId,
    true
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: result.value });
}
