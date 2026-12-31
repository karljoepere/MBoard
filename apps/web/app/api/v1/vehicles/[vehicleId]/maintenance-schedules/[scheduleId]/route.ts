import {
  guardRoute,
  maintenanceErrorResponse,
  parseEditBody,
  privateJson
} from "@/lib/server/maintenance-routes";
import { scheduleUpdateSchema } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; scheduleId: string }> };

/** Edits intervals, notes and the baseline, or deactivates/reactivates a schedule. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, scheduleUpdateSchema);
  if (!body.ok) return body.response;
  const result = await maintenanceService.updateSchedule(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.scheduleId,
    body.data,
    body.updatedAt
  );
  if (!result.ok) return maintenanceErrorResponse(result.error);
  return privateJson({ data: result.value });
}
