import { apiError } from "@/lib/server/api";
import {
  guardRoute,
  maintenanceErrorResponse,
  parseEditBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { serviceEventUpdateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; eventId: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const event = await maintenanceService.event(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.eventId
  );
  if (!event) return apiError(404, "not_found", "Service event not found.");
  return privateJson({ data: event });
}

/** Replaces the event fields and its work items; due status is recomputed on the next read. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, serviceEventUpdateSchema);
  if (!body.ok) return body.response;
  const { confirmJump, moveExpenseDates, ...input } = body.data;
  const result = await maintenanceService.updateEvent(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.eventId,
    input,
    { expectedUpdatedAt: body.updatedAt, moveExpenseDates, reviewJump: !confirmJump }
  );
  if (!result.ok) return maintenanceErrorResponse(result.error, result.detail);
  return privateJson({ data: result.value });
}

/**
 * Deletes the event and its work items. Linked expenses are deleted with it only when
 * `?confirmLinkedExpenseDeletion=true` is supplied; resolved action items are unlinked. Files
 * attached only to the event (or its deleted expenses) are deleted only with
 * `confirmAttachmentDeletion=true`.
 */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const result = await maintenanceService.deleteEvent(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.eventId,
    params.get("confirmLinkedExpenseDeletion") === "true",
    params.get("confirmAttachmentDeletion") === "true"
  );
  if (!result.ok) return maintenanceErrorResponse(result.error);
  return privateJson({ data: { deleted: true, ...result.value } });
}
