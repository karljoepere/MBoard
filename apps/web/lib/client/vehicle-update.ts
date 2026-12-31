import type { SendResult } from "./maintenance-forms";

/** UI copy for the server's `vin_locked` conflict (same wording as the domain message). */
export const VIN_LOCKED_UI_MESSAGE =
  "This VIN was verified by BMW. To track a different car, add it as a new vehicle.";

export type VehicleUpdateOutcome =
  | { kind: "saved"; updatedAt: string }
  | { kind: "confirmation_required" }
  | { kind: "failed"; message: string; code: string };

/** Interprets the answer to a vehicle PATCH, including the two VIN-policy conflicts. */
export function vehicleUpdateOutcome(
  result: SendResult<{ updatedAt: string }>
): VehicleUpdateOutcome {
  if (result.ok) return { kind: "saved", updatedAt: result.data.updatedAt };
  if (result.code === "vin_correction_confirmation_required")
    return { kind: "confirmation_required" };
  return {
    kind: "failed",
    message: result.code === "vin_locked" ? VIN_LOCKED_UI_MESSAGE : result.message,
    code: result.code
  };
}
