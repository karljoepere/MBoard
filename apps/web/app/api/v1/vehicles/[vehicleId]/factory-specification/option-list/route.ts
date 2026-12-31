import { factoryErrorResponse } from "@/lib/server/factory-routes";
import { optionListSchema } from "@/lib/server/factory-validation";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { factorySpecificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * Adds several option codes from a pasted list (M12i): all of them in one transaction, or none.
 * Codes that the car already has are skipped, so sending the same list twice adds nothing (200).
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, optionListSchema);
  if (!body.ok) return body.response;
  const result = await factorySpecificationService.addOptions(
    guard.principal,
    guard.ids.vehicleId,
    body.data
  );
  if (!result.ok) return factoryErrorResponse(result.error);
  const { added, skipped } = result.value;
  return privateJson(
    { data: added, meta: { added: added.length, skipped } },
    { status: added.length > 0 ? 201 : 200 }
  );
}
