import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";

type Context = { params: Promise<{ vehicleId: string; wheelSetId: string }> };

/** Restores archived wheels. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await tireService.setWheelSetArchived(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.wheelSetId,
    false
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: result.value });
}
