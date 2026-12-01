import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";

type Context = { params: Promise<{ vehicleId: string; tireSetId: string }> };

/**
 * Restores an archived set. When its former wheels are archived or now another set's current
 * wheels, it comes back "Not mounted on wheels" and meta.wheelsCleared is true.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await tireService.unarchiveTireSet(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.tireSetId
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({
    data: result.value.record,
    meta: { wheelsCleared: result.value.wheelsCleared }
  });
}
