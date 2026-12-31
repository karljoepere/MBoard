import { OdometerJumpError } from "@mboard/domain";
import { z } from "zod";
import {
  ODOMETER_JUMP,
  apiError,
  errorWithDetail,
  invalidRequest,
  rejectUntrustedMutationOrigin
} from "@/lib/server/api";
import { currentPrincipal } from "@/lib/server/session";
import { vehicleService } from "@/lib/server/services";
import { odometerWriteSchema } from "@/lib/server/validation";

export async function GET(
  _request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const id = z.uuid().safeParse((await context.params).vehicleId);
  if (!id.success) return apiError(400, "invalid_request", "Invalid vehicle identifier.");
  return Response.json({ data: await vehicleService.odometerHistory(principal, id.data) });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  const id = z.uuid().safeParse((await context.params).vehicleId);
  if (!id.success) return apiError(400, "invalid_request", "Invalid vehicle identifier.");
  try {
    const input = odometerWriteSchema.parse(await request.json());
    const result = await vehicleService.addManualOdometer(principal, {
      vehicleId: id.data,
      ...input
    });
    if (!result) return apiError(404, "not_found", "Vehicle not found.");
    return Response.json(
      { data: result.reading, meta: { duplicate: !result.created } },
      { status: result.created ? 201 : 200 }
    );
  } catch (error) {
    if (error instanceof OdometerJumpError)
      return errorWithDetail(
        ODOMETER_JUMP.status,
        "odometer_jump_confirmation_required",
        ODOMETER_JUMP.message,
        { jump: error.jump }
      );
    return invalidRequest(error);
  }
}
