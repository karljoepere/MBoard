import "server-only";

import type { ModificationErrorCode } from "@mboard/domain";

import { RECORD_CHANGED, apiError } from "./api";

const MODIFICATION_ERRORS: Record<ModificationErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Not found." },
  invalid_name: { status: 400, message: "Enter a name of up to 120 characters." },
  invalid_text: { status: 400, message: "Check the brand, part number and notes." },
  invalid_url: { status: 400, message: "Enter a link that starts with http:// or https://." },
  invalid_custom_fields: {
    status: 400,
    message:
      "Use up to 10 custom fields, each with its own label (up to 40 characters) and a value (up to 200)."
  },
  invalid_date: { status: 400, message: "Enter a valid date." },
  invalid_precision: {
    status: 400,
    message: "A date needs its precision, and an odometer value needs About or Exactly."
  },
  future_date: { status: 400, message: "Dates cannot be in the future." },
  invalid_date_range: {
    status: 400,
    message: "The removal date cannot be before the installation date."
  },
  invalid_km_range: {
    status: 400,
    message: "The odometer at removal cannot be lower than at installation."
  },
  removed_fields_not_allowed: {
    status: 400,
    message: "Only a removed modification has a removal date or odometer."
  },
  installed_after_acquisition: {
    status: 400,
    message:
      "A part fitted before you bought the car cannot have been installed after the acquisition date or odometer."
  },
  idempotency_conflict: {
    status: 409,
    message: "This request key was already used for a different record."
  },
  modification_in_use: {
    status: 409,
    message:
      "This modification has linked expenses or attached files and cannot be deleted. Mark it as removed instead."
  },
  record_changed: RECORD_CHANGED
};

export function modificationErrorResponse(code: ModificationErrorCode): Response {
  const { status, message } = MODIFICATION_ERRORS[code];
  return apiError(status, code, message);
}
