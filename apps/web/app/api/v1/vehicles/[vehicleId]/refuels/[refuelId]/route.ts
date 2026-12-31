import { fuelErrorResponse } from "@/lib/server/fuel-routes";
import { refuelUpdateSchema } from "@/lib/server/fuel-validation";
import { guardRoute, parseEditBody, privateJson } from "@/lib/server/maintenance-routes";
import { fuelService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string; refuelId: string }> };

/** Edits the refuel; its fuel expense follows in the same transaction. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseEditBody(request, refuelUpdateSchema);
  if (!body.ok) return body.response;
  const result = await fuelService.updateRefuel(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.refuelId,
    body.data,
    body.updatedAt
  );
  if (!result.ok) return fuelErrorResponse(result.error);
  return privateJson({ data: result.value });
}

/** Deletes the refuel and its fuel expense together. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await fuelService.deleteRefuel(
    guard.principal,
    guard.ids.vehicleId,
    guard.ids.refuelId
  );
  if (!result.ok) return fuelErrorResponse(result.error);
  return privateJson({ data: { deleted: true } });
}
