import { factoryErrorResponse, factoryView } from "@/lib/server/factory-routes";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { attachmentService, factorySpecificationService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/** The vehicle's factory facts, option codes, BMW image reference and attached documents. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const { vehicleId } = guard.ids;
  const view = await factorySpecificationService.view(guard.principal, vehicleId);
  if (!view) return factoryErrorResponse("not_found");
  const documents =
    (await attachmentService.listForTarget(guard.principal, vehicleId, {
      kind: "factory_specification",
      id: vehicleId
    })) ?? [];
  return privateJson({ data: factoryView(view, documents) });
}
