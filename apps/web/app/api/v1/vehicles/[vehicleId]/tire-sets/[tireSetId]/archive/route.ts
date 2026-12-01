import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { tireErrorResponse } from "@/lib/server/tire-routes";
import { tireSetArchiveSchema } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string; tireSetId: string }> };

/**
 * Archives a set that is not on the car (retired, sold or worn out); history is kept. An optional
 * body `{ alsoArchiveWheels: true }` archives its current wheels in the same transaction
 * (`meta.wheelsArchived`); without a body only the set is archived.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const text = await request.text();
  let raw: unknown = {};
  try {
    if (text.trim() !== "") raw = JSON.parse(text);
  } catch {
    return apiError(400, "invalid_request", "Send a JSON body or none.");
  }
  const body = tireSetArchiveSchema.safeParse(raw);
  if (!body.success) return apiError(400, "invalid_request", "Only alsoArchiveWheels is accepted.");
  const result = await tireService.archiveTireSet(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.tireSetId,
    { alsoArchiveWheels: body.data.alsoArchiveWheels ?? false }
  );
  if (!result.ok) return tireErrorResponse(result.error, result.detail);
  return privateJson({
    data: result.value.record,
    meta: { wheelsArchived: result.value.wheelsArchived }
  });
}
