import { guardRoute, parseEditBody, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { wheelSetUpdateSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string; wheelSetId: string }> };

export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, wheelSetUpdateSchema);
  if (!body.ok) return body.response;
  const result = await tireService.updateWheelSet(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.wheelSetId,
    body.data,
    body.updatedAt
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: result.value });
}

/** Deletes wheels that were never used; used wheels can only be archived (409). */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await tireService.deleteWheelSet(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.wheelSetId
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: { deleted: true } });
}
