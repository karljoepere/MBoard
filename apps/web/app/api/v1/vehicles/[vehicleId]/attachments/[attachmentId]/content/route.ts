import { apiError } from "@/lib/server/api";
import { downloadHeaders, streamFrom } from "@/lib/server/attachment-http";
import { guardRoute } from "@/lib/server/maintenance-routes";
import { attachmentService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; attachmentId: string }> };

/**
 * Streams an owned attachment. PDFs are always downloaded (`Content-Disposition: attachment`);
 * processed images are shown inline unless `?download=true`. Every response is private,
 * no-store, nosniff and sandboxed by its Content-Security-Policy.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const opened = await attachmentService.open(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.attachmentId
  );
  if (!opened) return apiError(404, "not_found", "Attachment not found.");
  const forceDownload = new URL(request.url).searchParams.get("download") === "true";
  return new Response(streamFrom(opened.content), {
    status: 200,
    headers: downloadHeaders(opened.record, forceDownload)
  });
}
