import { apiError } from "@/lib/server/api";
import {
  attachmentErrorResponse,
  attachmentView,
  parseTarget,
  parseUpload,
  usageView
} from "@/lib/server/attachment-http";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { attachmentService } from "@/lib/server/services";
import { withUploadSlot } from "@/lib/server/upload-slots";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * Lists the vehicle's attachments with their links and the owner's storage usage. With
 * `?target=<kind>&targetId=<uuid>` only that record's attachments are returned.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const result = await attachmentService.vehicleAttachments(guard.principal, guard.ids.vehicleId);
  if (!result) return apiError(404, "not_found", "Vehicle not found.");
  if (params.has("target") || params.has("targetId")) {
    const target = parseTarget(params.get("target"), params.get("targetId"));
    if (!target) return apiError(400, "invalid_request", "Invalid attachment target.");
    const records = await attachmentService.listForTarget(
      guard.principal,
      guard.ids.vehicleId,
      target
    );
    if (!records) return attachmentErrorResponse("target_not_found");
    return privateJson({ data: records.map(attachmentView), meta: usageView(result.usage) });
  }
  return privateJson({
    data: result.attachments.map(attachmentView),
    meta: usageView(result.usage)
  });
}

/**
 * Uploads one file (multipart fields `target`, `targetId` and `file`) and attaches it to that
 * record of this vehicle. The type is detected from the content, images are re-encoded without
 * metadata, and the owner's quota is reserved transactionally.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  return withUploadSlot(guard.principal.userId, request, async () => {
    const upload = await parseUpload(request);
    if (!upload.ok) return upload.response;
    const result = await attachmentService.upload(guard.principal, guard.ids.vehicleId, {
      target: upload.target,
      originalName: upload.originalName,
      bytes: upload.bytes
    });
    if (!result.ok) return attachmentErrorResponse(result.error);
    const usage = await attachmentService.usage(guard.principal);
    return privateJson(
      { data: attachmentView(result.value), meta: usageView(usage) },
      { status: 201 }
    );
  });
}
