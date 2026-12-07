import { apiError } from "@/lib/server/api";
import { streamFrom } from "@/lib/server/attachment-http";
import { galleryContentHeaders } from "@/lib/server/gallery-http";
import { guardRoute } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; photoId: string }> };

/**
 * Streams an owned photo: `?size=thumb` (480 px) or `?size=full` (≤ 2560 px), inline unless
 * `&download=1`. Every response is private, no-store, nosniff and sandboxed by its CSP.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const size = params.get("size") ?? "full";
  if (size !== "thumb" && size !== "full")
    return apiError(400, "invalid_request", "Choose size=thumb or size=full.");
  const opened = await galleryService.open(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.photoId,
    size
  );
  if (!opened) return apiError(404, "not_found", "Photo not found.");
  return new Response(streamFrom(opened.content), {
    status: 200,
    headers: galleryContentHeaders(opened.record, params.get("download") === "1")
  });
}
