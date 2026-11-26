import { z } from "zod";
import { apiError, invalidRequest, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { currentPrincipal } from "@/lib/server/session";
import { vehicleService } from "@/lib/server/services";
import { vehicleWriteSchema } from "@/lib/server/validation";

async function vehicleId(context: { params: Promise<{ vehicleId: string }> }) {
  return z.uuid().safeParse((await context.params).vehicleId);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  const id = await vehicleId(context);
  if (!id.success) return apiError(400, "invalid_request", "Invalid vehicle identifier.");
  try {
    const input = vehicleWriteSchema.parse(await request.json());
    const updated = await vehicleService.update(principal, id.data, input);
    if (!updated) return apiError(404, "not_found", "Vehicle not found.");
    return Response.json({ data: updated });
  } catch (error) {
    return invalidRequest(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  const id = await vehicleId(context);
  if (!id.success) return apiError(400, "invalid_request", "Invalid vehicle identifier.");
  if (!(await vehicleService.archive(principal, id.data)))
    return apiError(404, "not_found", "Vehicle not found.");
  return Response.json({ data: { archived: true } });
}
