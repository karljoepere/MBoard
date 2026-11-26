import { z } from "zod";

import { apiError, privateJson } from "@/lib/server/api";
import { currentPrincipal } from "@/lib/server/session";
import { telemetryRepository } from "@/lib/server/services";

export async function GET(
  _request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const id = z.uuid().safeParse((await context.params).vehicleId);
  if (!id.success) return apiError(400, "invalid_request", "Invalid vehicle identifier.");
  return privateJson({ data: await telemetryRepository.latest(principal.userId, id.data) });
}
