import { galleryErrorResponse, galleryUsageView, photoIdsSchema } from "@/lib/server/gallery-http";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/** Deletes up to 100 photos (all validated first, one transaction); files go after the commit. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, photoIdsSchema);
  if (!body.ok) return body.response;
  const result = await galleryService.deletePhotos(
    guard.principal,
    guard.ids.vehicleId,
    body.data.photoIds
  );
  if (!result.ok) return galleryErrorResponse(result.error);
  const usage = await galleryService.usage(guard.principal);
  return privateJson({ data: result.value, meta: galleryUsageView(usage) });
}
