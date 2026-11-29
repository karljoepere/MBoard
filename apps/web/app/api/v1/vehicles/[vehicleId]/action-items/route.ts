import {
  guardRoute,
  maintenanceErrorResponse,
  parseBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { actionItemCreateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({
    data: await maintenanceService.actionItems(guard.principal, guard.ids.vehicleId)
  });
}

export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, actionItemCreateSchema);
  if (!body.ok) return body.response;
  const result = await maintenanceService.createActionItem(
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
