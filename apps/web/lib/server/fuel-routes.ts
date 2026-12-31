import "server-only";

import type { FuelErrorCode } from "@mboard/domain";

import { RECORD_CHANGED, apiError } from "./api";

const FUEL_ERRORS: Record<FuelErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Not found." },
  future_time: { status: 400, message: "The refuel time cannot be in the future." },
  invalid_time: { status: 400, message: "Enter a valid date and time." },
  invalid_litres: {
    status: 400,
    message: "Litres must be more than 0 and at most 200, with at most two decimals."
  },
  invalid_total: { status: 400, message: "Enter the total paid, more than €0 and at most €1,000." },
  invalid_grade: { status: 400, message: "This grade is not offered for this vehicle." },
  refuels_unsupported: {
    status: 409,
    message: "This vehicle's fuel type has no refuels. Set a petrol or diesel fuel type first."
  },
  invalid_station: { status: 400, message: "The station is not available." },
  invalid_location: {
    status: 400,
    message: "Enter the station's location, up to 60 characters."
  },
  station_exists: {
    status: 409,
    message: "Another station already has this chain and location."
  },
  idempotency_conflict: {
    status: 409,
    message: "This request key was already used for a different record."
  },
  invalid_odometer: { status: 400, message: "Enter the odometer in whole kilometres (0 or more)." },
  odometer_from_bmw: {
    status: 409,
    message:
      "This car gets its kilometres from BMW now. Clear the odometer field to save the refuel."
  },
  record_changed: RECORD_CHANGED
};

export function fuelErrorResponse(code: FuelErrorCode): Response {
  const { status, message } = FUEL_ERRORS[code];
  return apiError(status, code, message);
}
