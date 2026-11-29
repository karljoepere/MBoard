import { apiError } from "@/lib/server/api";
import {
  guardRoute,
  maintenanceErrorResponse,
  parseBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { actionItemUpdateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; itemId: string }> };

/** Edits an action item; completing it may link the service event that resolved it. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, actionItemUpdateSchema);
  if (!body.ok) return body.response;
  const result = await maintenanceService.updateActionItem(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.itemId,
    body.data
  );
  if (!result.ok) return maintenanceErrorResponse(result.error);
  return privateJson({ data: result.value });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const deleted = await maintenanceService.deleteActionItem(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.itemId
  );
  if (!deleted) return apiError(404, "not_found", "Action item not found.");
  return privateJson({ data: { deleted: true } });
}
