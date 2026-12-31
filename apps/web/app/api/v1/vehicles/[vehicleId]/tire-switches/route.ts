import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { tireSwitchSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * One transaction: closes the open period, opens the target set's period and records the optional
 * fitting cost as a Wheels & Tires expense. With `fitOntoCarWheels` a set without wheels goes onto
 * the wheels that are on the car, and the set taken off becomes not mounted on wheels. 409
 * stale_tire_state when the set on the car changed since the dialog loaded; 409
 * chronology_review_required (with the readings) until confirmed.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, tireSwitchSchema);
  if (!body.ok) return body.response;
  const result = await tireService.switchTires(guard.principal, guard.ids.vehicleId, body.data);
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson(
    { data: result.value, meta: { duplicate: !result.value.created } },
    { status: result.value.created ? 201 : 200 }
  );
}
