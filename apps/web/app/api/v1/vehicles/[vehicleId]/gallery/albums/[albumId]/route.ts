import {
  albumUpdateSchema,
  galleryAlbumView,
  galleryErrorResponse
} from "@/lib/server/gallery-http";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; albumId: string }> };

/** Renames the album and/or sets (`coverPhotoId`, a photo in the album) or clears its cover. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, albumUpdateSchema);
  if (!body.ok) return body.response;
  const update: { name?: string; coverPhotoId?: string | null } = {};
  if (body.data.name !== undefined) update.name = body.data.name;
  if (body.data.coverPhotoId !== undefined) update.coverPhotoId = body.data.coverPhotoId;
  const result = await galleryService.updateAlbum(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.albumId,
    update
  );
  if (!result.ok) return galleryErrorResponse(result.error);
  return privateJson({ data: galleryAlbumView(result.value) });
}

/** Deletes the album and its links only; the photos stay in the gallery. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await galleryService.deleteAlbum(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.albumId
  );
  if (!result.ok) return galleryErrorResponse(result.error);
  return privateJson({ data: result.value });
}
