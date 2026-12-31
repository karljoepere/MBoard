import { RecordChangedError, VinPolicyError, type VehicleDeletionErrorCode } from "@mboard/domain";
import { z } from "zod";
import {
  RECORD_CHANGED,
  apiError,
  duplicateVin,
  invalidRequest,
  rejectUntrustedMutationOrigin
} from "@/lib/server/api";
import { parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { currentPrincipal } from "@/lib/server/session";
import { vehicleDeletionService, vehicleService } from "@/lib/server/services";
import { parseVehicleUpdate } from "@/lib/server/validation";

const deletionSchema = z.object({ confirmModel: z.string().max(200) }).strict();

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
    const { input, confirmVinCorrection, updatedAt } = parseVehicleUpdate(await request.json());
    const updated = await vehicleService.update(principal, id.data, input, {
      confirmVinCorrection,
      expectedUpdatedAt: updatedAt
    });
    if (!updated) return apiError(404, "not_found", "Vehicle not found.");
    return Response.json({ data: updated });
  } catch (error) {
    if (error instanceof RecordChangedError)
      return apiError(RECORD_CHANGED.status, "record_changed", RECORD_CHANGED.message);
    if (error instanceof VinPolicyError)
      return error.decision === "locked"
        ? apiError(409, "vin_locked", error.message)
        : apiError(409, "vin_correction_confirmation_required", error.message);
    return duplicateVin(error) ?? invalidRequest(error);
  }
}

const DELETION_ERRORS: Record<VehicleDeletionErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Vehicle not found." },
  vehicle_not_archived: {
    status: 409,
    message: "Only archived vehicles can be deleted. Archive it first."
  },
  vehicle_bmw_linked: {
    status: 409,
    message: "This vehicle has BMW CarData history and can't be deleted yet."
  },
  confirmation_mismatch: {
    status: 400,
    message: "The typed model doesn't match this vehicle."
  }
};

/**
 * Permanently deletes an ARCHIVED vehicle with everything recorded for it (M11a, ADR-024). The
 * body must repeat the vehicle's model; archiving is `POST …/archive`.
 */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ vehicleId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  const id = await vehicleId(context);
  if (!id.success) return apiError(404, "not_found", DELETION_ERRORS.not_found.message);
  const body = await parseBody(request, deletionSchema);
  if (!body.ok) return body.response;
  const result = await vehicleDeletionService.deleteArchived(
    principal,
    id.data,
    body.data.confirmModel
  );
  if (!result.ok) {
    const { status, message } = DELETION_ERRORS[result.error];
    return apiError(status, result.error, message);
  }
  return privateJson({ data: { deleted: true } });
}
