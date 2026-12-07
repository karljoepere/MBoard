import { apiError } from "@/lib/server/api";
import { factoryErrorResponse, parseArchiveUpload } from "@/lib/server/factory-routes";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { factorySpecificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * Reads a BMW CarData archive (multipart field `file`, at most 5 MB). `mode=preview` returns the
 * import plan without changing anything; `mode=apply` applies the same plan in one transaction.
 * The archive itself is never stored.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const mode = new URL(request.url).searchParams.get("mode");
  if (mode !== "preview" && mode !== "apply")
    return apiError(400, "invalid_request", "Choose mode=preview or mode=apply.");
  const upload = await parseArchiveUpload(request);
  if (!upload.ok) return upload.response;
  const { vehicleId } = guard.ids;
  if (mode === "preview") {
    const result = await factorySpecificationService.previewImport(
      guard.principal,
      vehicleId,
      upload.bytes
    );
    if (!result.ok) return factoryErrorResponse(result.error);
    return privateJson({ data: result.value });
  }
  const result = await factorySpecificationService.applyImport(
    guard.principal,
    vehicleId,
    upload.bytes
  );
  if (!result.ok) return factoryErrorResponse(result.error);
  return privateJson({ data: result.value });
}
