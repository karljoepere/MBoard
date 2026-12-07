import { factoryErrorResponse } from "@/lib/server/factory-routes";
import { factEditsSchema } from "@/lib/server/factory-validation";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { factorySpecificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * Sets, changes or clears facts. A fact sent with an empty value is deleted; facts not sent are
 * left as they are. Hand edits take the chosen source (BMW AIR report or own entry).
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, factEditsSchema);
  if (!body.ok) return body.response;
  const result = await factorySpecificationService.saveFacts(
    guard.principal,
    guard.ids.vehicleId,
    body.data
  );
  if (!result.ok) return factoryErrorResponse(result.error);
  return privateJson({ data: { saved: true } });
}
