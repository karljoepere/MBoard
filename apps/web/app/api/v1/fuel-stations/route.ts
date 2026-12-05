import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { fuelService } from "@/lib/server/services";

/** The signed-in owner's fuel stations with their refuel counts over all vehicles (M7). */
export async function GET(request: Request): Promise<Response> {
  const guard = await guardRoute(request, { params: Promise.resolve({}) }, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({ data: await fuelService.stations(guard.principal) });
}
