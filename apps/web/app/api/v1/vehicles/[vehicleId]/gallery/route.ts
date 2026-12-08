import { galleryAlbumView, galleryPhotoView, galleryUsageView } from "@/lib/server/gallery-http";
import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { galleryService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/** Usage, albums, the photo count and the first page of photos (newest first). */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const overview = await galleryService.overview(guard.principal, guard.ids.vehicleId);
  if (!overview) return apiError(404, "not_found", "Vehicle not found.");
  return privateJson({
    data: {
      usage: galleryUsageView(overview.usage),
      albums: overview.albums.map(galleryAlbumView),
      photoCount: overview.photoCount,
      photos: overview.page.photos.map(galleryPhotoView),
      nextCursor: overview.page.nextCursor
    }
  });
}
