import { apiError } from "@/lib/server/api";
import {
  guardRoute,
  maintenanceErrorResponse,
  parseBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { expenseUpdateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; expenseId: string }> };

export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, expenseUpdateSchema);
  if (!body.ok) return body.response;
  const result = await maintenanceService.updateExpense(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.expenseId,
    body.data
  );
  if (!result.ok) return maintenanceErrorResponse(result.error);
  return privateJson({ data: result.value });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const deleted = await maintenanceService.deleteExpense(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.expenseId
  );
  if (!deleted) return apiError(404, "not_found", "Expense not found.");
  return privateJson({ data: { deleted: true } });
}
