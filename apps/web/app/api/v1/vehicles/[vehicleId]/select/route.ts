import { z } from "zod";
import { apiError } from "@/lib/server/api";
import { currentPrincipal } from "@/lib/server/session";
import { vehicleService } from "@/lib/server/services";

export async function POST(
  _request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const id = z.uuid().safeParse((await context.params).vehicleId);
  if (!id.success) return apiError(400, "invalid_request", "Invalid vehicle identifier.");
  if (!(await vehicleService.select(principal, id.data)))
    return apiError(404, "not_found", "Vehicle not found.");
  return Response.json({ data: { selected: true } });
}
