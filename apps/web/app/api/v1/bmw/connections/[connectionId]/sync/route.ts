import { DatabaseRateLimiter } from "@mboard/db";
import { z } from "zod";

import {
  apiError,
  invalidRequest,
  privateJson,
  rejectUntrustedMutationOrigin
} from "@/lib/server/api";
import { database } from "@/lib/server/database";
import { currentPrincipal } from "@/lib/server/session";
import { bmwService } from "@/lib/server/services";

const bodySchema = z.object({ vehicleId: z.uuid() }).strict();

export async function POST(
  request: Request,
  context: { params: Promise<{ connectionId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  const id = z.uuid().safeParse((await context.params).connectionId);
  if (!id.success) return apiError(400, "invalid_request", "Invalid connection identifier.");
  try {
    const { vehicleId } = bodySchema.parse(await request.json());
    const allowed = await new DatabaseRateLimiter(database.db).take({
      key: principal.userId,
      bucket: "bmw-sync",
      max: 4,
      windowSeconds: 60 * 60
    });
    if (!allowed) return apiError(429, "rate_limited", "Sync requests are temporarily limited.");
    const sync = await bmwService.requestSync(principal, id.data, vehicleId);
    if (!sync) return apiError(404, "not_found", "Connection or vehicle link not found.");
    return privateJson({ data: { requested: true, ...sync } }, { status: 202 });
  } catch (error) {
    return invalidRequest(error);
  }
}
