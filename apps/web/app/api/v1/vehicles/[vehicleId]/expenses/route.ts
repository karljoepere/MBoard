import {
  guardRoute,
  maintenanceErrorResponse,
  parseBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { expenseCreateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({
    data: await maintenanceService.expenses(guard.principal, guard.ids.vehicleId)
  });
}

/** One payment, standalone or linked to an existing event; a null amount means unknown. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, expenseCreateSchema);
  if (!body.ok) return body.response;
  const result = await maintenanceService.createExpense(
    guard.principal,
    guard.ids.vehicleId,
    body.data
  );
  if (!result.ok) return maintenanceErrorResponse(result.error);
  return privateJson(
    { data: result.value.record, meta: { duplicate: !result.value.created } },
    { status: result.value.created ? 201 : 200 }
  );
}
