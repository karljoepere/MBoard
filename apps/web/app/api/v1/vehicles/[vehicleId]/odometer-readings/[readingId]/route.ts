import { z } from "zod";

import { apiError } from "@/lib/server/api";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { vehicleService } from "@/lib/server/services";

const reviewSchema = z.object({ action: z.enum(["reject", "restore"]) }).strict();

type Context = { params: Promise<{ vehicleId: string; readingId: string }> };

/**
 * Marks a reading as wrong or restores it (M12h, ADR-032). Nothing else about a reading can be
 * changed and none is deleted. `meta.accepted` is the number of set-aside readings that fit now.
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, reviewSchema);
  if (!body.ok) return body.response;
  const result = await vehicleService.reviewOdometer(guard.principal, {
    ...guard.ids,
    action: body.data.action
  });
  if (!result) return apiError(404, "not_found", "Reading not found.");
  return privateJson({ data: result.reading, meta: { accepted: result.acceptedCount } });
}
