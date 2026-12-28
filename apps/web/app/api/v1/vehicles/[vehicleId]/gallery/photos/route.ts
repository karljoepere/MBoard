import { z } from "zod";

import { apiError } from "@/lib/server/api";
import {
  galleryErrorResponse,
  galleryPhotoView,
  galleryUsageView,
  parseGalleryUpload
} from "@/lib/server/gallery-http";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";
import { withUploadSlot } from "@/lib/server/upload-slots";

type Context = { params: Promise<{ vehicleId: string }> };

/** A further page of all photos (or of `?album=`) after `?cursor=`. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const album = params.get("album");
  if (album !== null && !z.uuid().safeParse(album).success)
    return apiError(400, "invalid_request", "Invalid album.");
  const result = await galleryService.photos(guard.principal, guard.ids.vehicleId, {
    cursor: params.get("cursor"),
    albumId: album
  });
  if (!result.ok) return galleryErrorResponse(result.error);
  return privateJson({
    data: {
      photos: result.value.photos.map(galleryPhotoView),
      nextCursor: result.value.nextCursor
    }
  });
}

/**
 * Uploads one photo (multipart `file`, optional `albumId`). The type comes from the content; the
 * stored full image and thumbnail are metadata-free WebP, and the gallery quota is reserved
 * transactionally.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  return withUploadSlot(guard.principal.userId, request, async () => {
    const upload = await parseGalleryUpload(request);
    if (!upload.ok) return upload.response;
    const result = await galleryService.upload(guard.principal, guard.ids.vehicleId, {
      bytes: upload.bytes,
      albumId: upload.albumId
    });
    if (!result.ok) return galleryErrorResponse(result.error);
    const usage = await galleryService.usage(guard.principal);
    return privateJson(
      { data: galleryPhotoView(result.value), meta: galleryUsageView(usage) },
      { status: 201 }
    );
  });
}
