import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { modificationErrorResponse } from "@/lib/server/modification-routes";
import { modificationCreateSchema } from "@/lib/server/modification-validation";
import { modificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/** Modification choices for the expense form: installed first, then removed; [] for a foreign vehicle. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({
    data: await modificationService.choices(guard.principal, guard.ids.vehicleId)
  });
}

/** Adds a modification; a retry with the same key returns the original record (200). */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, modificationCreateSchema);
  if (!body.ok) return body.response;
  const result = await modificationService.create(guard.principal, guard.ids.vehicleId, body.data);
  if (!result.ok) return modificationErrorResponse(result.error);
  return privateJson(
    { data: result.value.record, meta: { duplicate: !result.value.created } },
    { status: result.value.created ? 201 : 200 }
  );
}
