import {
  captionSchema,
  galleryErrorResponse,
  galleryPhotoView,
  galleryUsageView
} from "@/lib/server/gallery-http";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; photoId: string }> };

/** Sets or clears the caption (`{ caption: string | null }`; blank clears it). */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, captionSchema);
  if (!body.ok) return body.response;
  const result = await galleryService.updateCaption(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.photoId,
    body.data.caption
  );
  if (!result.ok) return galleryErrorResponse(result.error);
  return privateJson({ data: galleryPhotoView(result.value) });
}

/** Deletes the photo from the gallery and every album; its files go after the commit. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await galleryService.deletePhotos(guard.principal, guard.ids.vehicleId, [
    guard.ids.photoId
  ]);
  // A single unknown or foreign photo is simply not found.
  if (!result.ok)
    return galleryErrorResponse(result.error === "invalid_photos" ? "not_found" : result.error);
  const usage = await galleryService.usage(guard.principal);
  return privateJson({ data: result.value, meta: galleryUsageView(usage) });
}
