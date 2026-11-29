/** UI copy for the server's `vin_locked` conflict (same wording as the domain message). */
export const VIN_LOCKED_UI_MESSAGE =
  "This VIN was verified by BMW. To track a different car, add it as a new vehicle.";

export type VehicleUpdateOutcome = "saved" | "confirmation_required" | "vin_locked" | "failed";

/** Interprets a vehicle PATCH response, including the two VIN-policy conflicts. */
export async function vehicleUpdateOutcome(
  response: Response | null
): Promise<VehicleUpdateOutcome> {
  if (!response) return "failed";
  if (response.ok) return "saved";
  if (response.status !== 409) return "failed";
  const payload = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
  if (payload?.error?.code === "vin_locked") return "vin_locked";
  if (payload?.error?.code === "vin_correction_confirmation_required")
    return "confirmation_required";
  return "failed";
}
