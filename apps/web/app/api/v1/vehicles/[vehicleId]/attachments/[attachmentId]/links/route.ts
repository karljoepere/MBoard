import { z } from "zod";

import { apiError } from "@/lib/server/api";
import {
  attachmentErrorResponse,
  attachmentTargetSchema,
  attachmentView,
  parseTarget
} from "@/lib/server/attachment-http";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { attachmentService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; attachmentId: string }> };

const linkSchema = z
  .object({ target: attachmentTargetSchema.shape.kind, targetId: z.uuid() })
  .strict();

/** Attaches an existing file of this vehicle to another record of the same vehicle. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, linkSchema);
  if (!body.ok) return body.response;
  const result = await attachmentService.link(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.attachmentId,
    { kind: body.data.target, id: body.data.targetId }
  );
  if (!result.ok) return attachmentErrorResponse(result.error);
  return privateJson(
    { data: attachmentView(result.value.record), meta: { duplicate: !result.value.created } },
    { status: result.value.created ? 201 : 200 }
  );
}

/**
 * Removes the link `?target=<kind>&targetId=<uuid>`. When it is the file's last link, the file
 * is deleted too, but only with `&confirmFileDeletion=true`; otherwise
 * `409 file_deletion_confirmation_required` and nothing changes.
 */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const target = parseTarget(params.get("target"), params.get("targetId"));
  if (!target) return apiError(400, "invalid_request", "Invalid attachment target.");
  const result = await attachmentService.unlink(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.attachmentId,
    target,
    params.get("confirmFileDeletion") === "true"
  );
  if (!result.ok) return attachmentErrorResponse(result.error);
  return privateJson({ data: { unlinked: true, fileDeleted: result.value.fileDeleted } });
}
