import {
  albumCreateSchema,
  galleryAlbumView,
  galleryErrorResponse
} from "@/lib/server/gallery-http";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/** Creates an album (`{ name }`, 1–60 characters, unique per vehicle ignoring case). */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, albumCreateSchema);
  if (!body.ok) return body.response;
  const result = await galleryService.createAlbum(
    guard.principal,
    guard.ids.vehicleId,
    body.data.name
  );
  if (!result.ok) return galleryErrorResponse(result.error);
  return privateJson({ data: galleryAlbumView(result.value) }, { status: 201 });
}
