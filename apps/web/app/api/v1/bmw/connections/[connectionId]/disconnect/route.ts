import { z } from "zod";

import { apiError, privateJson, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { currentPrincipal } from "@/lib/server/session";
import { bmwService } from "@/lib/server/services";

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
  if (!(await bmwService.disconnect(principal, id.data)))
    return apiError(404, "not_found", "Connection not found.");
  return privateJson({ data: { disconnected: true } });
}
