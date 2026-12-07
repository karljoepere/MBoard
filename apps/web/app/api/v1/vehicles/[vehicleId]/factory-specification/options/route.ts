import { factoryErrorResponse } from "@/lib/server/factory-routes";
import { optionCreateSchema } from "@/lib/server/factory-validation";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { factorySpecificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/** Adds an option code by hand (a name is required when the code is not in the catalogue). */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, optionCreateSchema);
  if (!body.ok) return body.response;
  const result = await factorySpecificationService.addOption(
    guard.principal,
    guard.ids.vehicleId,
    body.data
  );
  if (!result.ok) return factoryErrorResponse(result.error);
  return privateJson({ data: result.value }, { status: 201 });
}
