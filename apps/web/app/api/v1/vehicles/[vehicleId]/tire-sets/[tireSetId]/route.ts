import { guardRoute, parseEditBody, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { tireSetUpdateSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string; tireSetId: string }> };

/** Replaces every editable field; a mounted set's wheels change only through change-wheels. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, tireSetUpdateSchema);
  if (!body.ok) return body.response;
  const result = await tireService.updateTireSet(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.tireSetId,
    body.data,
    body.updatedAt
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: result.value });
}

/** Deletes a never-used set (no periods, expenses or photos); otherwise 409 tire_set_in_use. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await tireService.deleteTireSet(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.tireSetId
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({ data: { deleted: true } });
}
