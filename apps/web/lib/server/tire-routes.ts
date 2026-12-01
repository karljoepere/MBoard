import "server-only";

import type { TireErrorCode, TireErrorDetail } from "@mboard/domain";

const TIRE_ERRORS: Record<TireErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Not found." },
  future_date: { status: 400, message: "Dates cannot be in the future." },
  invalid_date: { status: 400, message: "Enter a valid date." },
  invalid_date_range: { status: 400, message: "The end date cannot be before the start date." },
  invalid_km_range: {
    status: 400,
    message: "The end odometer cannot be lower than the start odometer."
  },
  invalid_precision: {
    status: 400,
    message: "Give the odometer precision with an odometer value, and an amount with About."
  },
  period_overlap: {
    status: 409,
    message: "This period overlaps another tire usage period of this vehicle."
  },
  km_chronology: {
    status: 409,
    message: "The odometer values run backwards compared with another usage period."
  },
  invalid_distance: {
    status: 400,
    message: "New tires have 0 km, Unknown has no value, and About or Exactly needs a value."
  },
  invalid_tire_marking: { status: 400, message: "Use a short marking such as 94V or 92Y XL." },
  date_before_open_start: {
    status: 400,
    message: "The date cannot be before the current set was mounted."
  },
  km_below_open_start: {
    status: 400,
    message: "The odometer cannot be lower than when the current set was mounted."
  },
  stale_tire_state: {
    status: 409,
    message: "The tires on the car changed meanwhile. Review the refreshed details and try again."
  },
  idempotency_conflict: {
    status: 409,
    message: "This request key was already used for a different record."
  },
  tire_set_archived: { status: 409, message: "This tire set is archived." },
  not_mounted_on_wheels: {
    status: 409,
    message: "This tire set is not mounted on wheels. Choose its wheels first."
  },
  already_on_car: { status: 409, message: "This tire set is already on the car." },
  not_on_car: { status: 409, message: "This tire set is not on the car." },
  invalid_wheel_set: { status: 400, message: "These wheels are not available for this vehicle." },
  wheels_in_use: {
    status: 409,
    message: "These wheels are the current wheels of another tire set."
  },
  wheels_on_car: {
    status: 409,
    message: "These wheels are on the car with another tire set. Switch tires first."
  },
  same_wheels: { status: 400, message: "The set is already on these wheels." },
  use_change_wheels: {
    status: 409,
    message: "This set is on the car. Use Change wheels to move it to other wheels."
  },
  tire_set_on_car: {
    status: 409,
    message: "This tire set is on the car. Switch to another set first."
  },
  tire_set_in_use: {
    status: 409,
    message:
      "This tire set has usage periods, expenses or photos and can only be archived, not deleted."
  },
  wheel_set_in_use: {
    status: 409,
    message:
      "These wheels are in use: archive only wheels no set is mounted on, and delete only wheels that were never used."
  },
  chronology_review_required: {
    status: 409,
    message:
      "This odometer value conflicts with other readings. Check it or confirm to save anyway."
  },
  period_end_change: {
    status: 400,
    message: "A current period is ended by a tire switch; a past period must keep its end."
  }
};

/** The documented error body plus a safe detail (another set's name, the conflicting readings). */
export function tireErrorResponse(error: TireErrorCode, detail?: TireErrorDetail): Response {
  const { status, message } = TIRE_ERRORS[error];
  return Response.json(
    { error: { code: error, message, ...(detail ? { detail } : {}) } },
    { status, headers: { "cache-control": "private, no-store" } }
  );
}
