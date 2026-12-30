import {
  guardRoute,
  maintenanceErrorResponse,
  parseBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { serviceEventCreateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({
    data: await maintenanceService.events(guard.principal, guard.ids.vehicleId)
  });
}

/**
 * Records one completed event, its work items and at most one expense in a single transaction.
 * A retry with the same idempotency key returns the original event (200, `duplicate: true`).
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, serviceEventCreateSchema);
  if (!body.ok) return body.response;
  const { confirmJump, ...input } = body.data;
  const result = await maintenanceService.createEvent(guard.principal, guard.ids.vehicleId, input, {
    reviewJump: !confirmJump
  });
  if (!result.ok) return maintenanceErrorResponse(result.error, result.detail);
  return privateJson(
    { data: result.value.record, meta: { duplicate: !result.value.created } },
    { status: result.value.created ? 201 : 200 }
  );
}
