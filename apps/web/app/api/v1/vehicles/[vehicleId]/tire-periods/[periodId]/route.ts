import { guardRoute, parseEditBody, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { periodUpdateSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string; periodId: string }> };

/** Corrects a period's dates, km and wheels; an edit never opens or closes a period. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, periodUpdateSchema);
  if (!body.ok) return body.response;
  const result = await tireService.updatePeriod(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.periodId,
    body.data,
    body.updatedAt
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: result.value });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await tireService.deletePeriod(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.periodId
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: { deleted: true } });
}
