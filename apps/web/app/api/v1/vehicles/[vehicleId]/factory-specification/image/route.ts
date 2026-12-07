import { factoryErrorResponse } from "@/lib/server/factory-routes";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { factorySpecificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * Removes the BMW vehicle image. When the file has no other link it is deleted, which needs
 * `confirmFileDeletion=true`; otherwise 409 file_deletion_confirmation_required.
 */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const confirm = new URL(request.url).searchParams.get("confirmFileDeletion") === "true";
  const result = await factorySpecificationService.removeImage(
    guard.principal,
    guard.ids.vehicleId,
    confirm
  );
  if (!result.ok) return factoryErrorResponse(result.error);
  return privateJson({ data: { removed: true, fileDeleted: result.value.fileDeleted } });
}
