import { guardRoute, parseEditBody, privateJson } from "@/lib/server/maintenance-routes";
import { modificationErrorResponse } from "@/lib/server/modification-routes";
import { modificationUpdateSchema } from "@/lib/server/modification-validation";
import { modificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; modificationId: string }> };

/**
 * Replaces every editable field. Marking as removed and reinstalling are edits too; a status of
 * installed clears the removal fields.
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, modificationUpdateSchema);
  if (!body.ok) return body.response;
  const result = await modificationService.update(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.modificationId,
    body.data,
    body.updatedAt
  );
  if (!result.ok) return modificationErrorResponse(result.error);
  return privateJson({ data: result.value });
}

/** Deletes a modification without linked expenses or files; otherwise 409 modification_in_use. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await modificationService.delete(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.modificationId
  );
  if (!result.ok) return modificationErrorResponse(result.error);
  return privateJson({ data: { deleted: true } });
}
