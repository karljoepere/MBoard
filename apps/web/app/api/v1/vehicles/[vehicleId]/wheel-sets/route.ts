import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { wheelSetCreateSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string }> };

/** Adds a wheel set; a retry with the same idempotency key returns the original record. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, wheelSetCreateSchema);
  if (!body.ok) return body.response;
  const result = await tireService.createWheelSet(guard.principal, guard.ids.vehicleId, body.data);
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson(
    { data: result.value.record, meta: { duplicate: !result.value.created } },
    { status: result.value.created ? 201 : 200 }
  );
}
