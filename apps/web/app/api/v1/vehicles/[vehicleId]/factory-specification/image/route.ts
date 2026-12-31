import { factoryErrorResponse, parsePictureUpload } from "@/lib/server/factory-routes";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { factorySpecificationService } from "@/lib/server/services";
import { withUploadSlot } from "@/lib/server/upload-slots";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * Saves the owner's own car picture (M12i): multipart field `file`, a PNG or WebP with a
 * transparent background, at most 20 MB. It replaces the current picture, whatever its source; the
 * same picture again changes nothing (200).
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const { principal, ids } = guard;
  return withUploadSlot(principal.userId, request, async () => {
    const upload = await parsePictureUpload(request);
    if (!upload.ok) return upload.response;
    const result = await factorySpecificationService.saveOwnImage(
      principal,
      ids.vehicleId,
      upload.bytes
    );
    if (!result.ok) return factoryErrorResponse(result.error);
    return privateJson(
      { data: result.value },
      { status: result.value.change === "unchanged" ? 200 : 201 }
    );
  });
}

/**
 * Removes the vehicle image. When the file has no other link it is deleted, which needs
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
