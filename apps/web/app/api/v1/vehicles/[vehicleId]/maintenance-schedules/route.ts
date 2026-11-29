import { apiError } from "@/lib/server/api";
import {
  guardRoute,
  maintenanceErrorResponse,
  parseBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { scheduleCreateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/** Schedules with computed-on-read due status and the canonical odometer used for it. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const view = await maintenanceService.view(guard.principal, guard.ids.vehicleId);
  if (!view) return apiError(404, "not_found", "Vehicle not found.");
  return privateJson({ data: view });
}

export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, scheduleCreateSchema);
  if (!body.ok) return body.response;
  const result = await maintenanceService.createSchedule(
    guard.principal,
    guard.ids.vehicleId,
    body.data
  );
  if (!result.ok) return maintenanceErrorResponse(result.error);
  return privateJson({ data: result.value }, { status: 201 });
}
