import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { parseHistoryPageQuery } from "@/lib/server/maintenance-validation";
import { maintenanceService } from "@/lib/server/services";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * One keyset page of the vehicle's owner timeline (M5d): `?type&category&from&to` filter like the
 * History page, `cursor` continues after the last entry shown and `limit` is 1–100 (default 20).
 * `meta` describes the whole filtered timeline (count, recorded costs, version), never just the
 * page. Previous owners' jobs are not part of the timeline. A foreign or unknown vehicle is `404`.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const query = parseHistoryPageQuery(new URL(request.url).searchParams);
  if (!query.ok) return apiError(400, query.error, query.message);
  const page = await maintenanceService.historyPage(
    guard.principal,
    guard.ids.vehicleId,
    query.filter,
    { after: query.after, limit: query.limit }
  );
  if (!page) return apiError(404, "not_found", "Not found.");
  return privateJson({
    data: page.entries,
    meta: {
      nextCursor: page.nextCursor,
      totalCount: page.totalCount,
      costs: page.costs,
      version: page.version
    }
  });
}
