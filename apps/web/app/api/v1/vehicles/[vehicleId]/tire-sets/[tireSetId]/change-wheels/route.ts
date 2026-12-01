import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { changeWheelsSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string; tireSetId: string }> };

/**
 * Moves the set on the car to other wheels: closes its period and opens a new one for the same
 * set with the new wheels in one transaction, so its distance continues.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, changeWheelsSchema);
  if (!body.ok) return body.response;
  const result = await tireService.changeWheels(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.tireSetId,
    body.data
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson(
    { data: result.value, meta: { duplicate: !result.value.created } },
    { status: result.value.created ? 201 : 200 }
  );
}
