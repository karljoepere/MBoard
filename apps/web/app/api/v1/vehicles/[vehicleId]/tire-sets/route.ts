import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { tireSetCreateSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string }> };

/** Tire set choices for forms: non-archived sets first, then archived; [] for a foreign vehicle. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({
    data: await tireService.tireSetChoices(guard.principal, guard.ids.vehicleId)
  });
}

/**
 * Adds a tire set. With `mount` ("On the car now?") the set is mounted in the same transaction
 * (a first mount or a switch; with `detachWheelsFromOtherSet` also on the wheels that are on the
 * car); a retry with the same key returns the original set.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, tireSetCreateSchema);
  if (!body.ok) return body.response;
  const result = await tireService.createTireSet(guard.principal, guard.ids.vehicleId, body.data);
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson(
    {
      data: result.value.record,
      meta: { duplicate: !result.value.created, mountedPeriodId: result.value.mountedPeriodId }
    },
    { status: result.value.created ? 201 : 200 }
  );
}
