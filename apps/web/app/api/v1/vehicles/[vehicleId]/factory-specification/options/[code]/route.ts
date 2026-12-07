import { factoryErrorResponse } from "@/lib/server/factory-routes";
import { optionRenameSchema } from "@/lib/server/factory-validation";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { factorySpecificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; code: string }> };

/**
 * The option code is not a UUID, so only the vehicle identifier goes through `guardRoute`; the
 * code is validated by the service (four letters or digits) and an invalid one is not found.
 */
async function guard(request: Request, context: Context, mutation: boolean) {
  const params = await context.params;
  const guarded = await guardRoute(
    request,
    { params: Promise.resolve({ vehicleId: params.vehicleId }) },
    { mutation }
  );
  return guarded.ok ? { ...guarded, code: params.code } : guarded;
}

/** Renames an option (an empty name goes back to the catalogue name). */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guarded = await guard(request, context, true);
  if (!guarded.ok) return guarded.response;
  const body = await parseBody(request, optionRenameSchema);
  if (!body.ok) return body.response;
  const result = await factorySpecificationService.renameOption(
    guarded.principal,
    guarded.ids.vehicleId,
    guarded.code,
    body.data.name
  );
  if (!result.ok) return factoryErrorResponse(result.error);
  return privateJson({ data: result.value });
}

/** Removes an option code, whatever its source. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guarded = await guard(request, context, true);
  if (!guarded.ok) return guarded.response;
  const result = await factorySpecificationService.removeOption(
    guarded.principal,
    guarded.ids.vehicleId,
    guarded.code
  );
  if (!result.ok) return factoryErrorResponse(result.error);
  return privateJson({ data: { deleted: true } });
}
