import { galleryErrorResponse, photoIdsSchema } from "@/lib/server/gallery-http";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; albumId: string }> };

/** Adds photos to the album (`{ photoIds }`, ≤ 100); a photo already in it is not an error. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, photoIdsSchema);
  if (!body.ok) return body.response;
  const result = await galleryService.addToAlbum(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.albumId,
    body.data.photoIds
  );
  if (!result.ok) return galleryErrorResponse(result.error);
  return privateJson({ data: result.value });
}

/** Removes photos from the album (they stay in the gallery); clears the cover if it leaves. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, photoIdsSchema);
  if (!body.ok) return body.response;
  const result = await galleryService.removeFromAlbum(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.albumId,
    body.data.photoIds
  );
  if (!result.ok) return galleryErrorResponse(result.error);
  return privateJson({ data: result.value });
}
