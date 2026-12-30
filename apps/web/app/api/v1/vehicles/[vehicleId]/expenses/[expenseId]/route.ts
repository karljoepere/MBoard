import { apiError } from "@/lib/server/api";
import {
  guardRoute,
  maintenanceErrorResponse,
  parseEditBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { expenseUpdateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; expenseId: string }> };

export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, expenseUpdateSchema);
  if (!body.ok) return body.response;
  const result = await maintenanceService.updateExpense(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.expenseId,
    body.data,
    body.updatedAt
  );
  if (!result.ok) return maintenanceErrorResponse(result.error);
  return privateJson({ data: result.value });
}

/**
 * Deletes the expense. Files attached only to it are deleted too, but only with
 * `?confirmAttachmentDeletion=true`; otherwise `409 attachment_deletion_confirmation_required`.
 */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await maintenanceService.deleteExpense(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.expenseId,
    new URL(request.url).searchParams.get("confirmAttachmentDeletion") === "true"
  );
  if (!result.ok)
    return result.error === "not_found"
      ? apiError(404, "not_found", "Expense not found.")
      : maintenanceErrorResponse(result.error);
  return privateJson({ data: { deleted: true, ...result.value } });
}
