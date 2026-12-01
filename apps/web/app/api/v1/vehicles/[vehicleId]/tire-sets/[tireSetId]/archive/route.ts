import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";

type Context = { params: Promise<{ vehicleId: string; tireSetId: string }> };

/** Archives a set that is not on the car (retired, sold or worn out); history is kept. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await tireService.archiveTireSet(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.tireSetId
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: result.value });
}
