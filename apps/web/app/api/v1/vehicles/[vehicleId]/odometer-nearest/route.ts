import { apiError } from "@/lib/server/api";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { tireService } from "@/lib/server/services";
import { nearestReadingQuery } from "@/lib/server/tire-validation";

type Context = { params: Promise<{ vehicleId: string }> };

/**
 * The known reading nearest to ?date=YYYY-MM-DD within 60 days (canonical odometer readings and
 * the owner's own service events), or null. Read-only; a foreign vehicle also yields null.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: false });
  if (!guard.ok) return guard.response;
  const query = nearestReadingQuery.safeParse({
    date: new URL(request.url).searchParams.get("date")
  });
  if (!query.success) return apiError(400, "invalid_request", "Give a date as YYYY-MM-DD.");
  return privateJson({
    data: await tireService.nearestReading(guard.principal, guard.ids.vehicleId, query.data.date)
  });
}
