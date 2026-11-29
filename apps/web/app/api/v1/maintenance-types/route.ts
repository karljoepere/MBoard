import { MAINTENANCE_CATALOGUE } from "@mboard/domain";

import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { maintenanceService } from "@/lib/server/services";

/** The read-only built-in catalogue plus the principal's own custom types. */
export async function GET(request: Request): Promise<Response> {
  const guard = await guardRoute(request, { params: Promise.resolve({}) }, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({
    data: {
      catalogue: MAINTENANCE_CATALOGUE,
      custom: await maintenanceService.types(guard.principal)
    }
  });
}
