import "server-only";

import type { ApplicationPrincipal, MaintenanceErrorCode } from "@mboard/domain";
import { z } from "zod";

import { apiError, invalidRequest, privateJson, rejectUntrustedMutationOrigin } from "./api";
import { currentPrincipal } from "./session";

const MAINTENANCE_ERRORS: Record<MaintenanceErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Not found." },
  future_date: { status: 400, message: "Dates cannot be in the future." },
  invalid_schedule: {
    status: 400,
    message: "A work item refers to a schedule that is not available for this vehicle."
  },
  invalid_custom_type: { status: 400, message: "The maintenance type is not available." },
  invalid_event: {
    status: 400,
    message: "The linked service event is not available for this vehicle."
  },
  invalid_tire_set: {
    status: 400,
    message: "The tire set is not available for this vehicle."
  },
  invalid_modification: {
    status: 400,
    message:
      "The modification is not available for this vehicle, or the expense is a fuel expense (fuel cannot belong to a modification)."
  },
  expense_link_conflict: {
    status: 400,
    message: "An expense can belong to a tire set or a modification, not both."
  },
  duplicate_active_schedule: {
    status: 409,
    message: "This vehicle already has an active schedule for that maintenance type."
  },
  idempotency_conflict: {
    status: 409,
    message: "This request key was already used for a different record."
  },
  linked_expenses_confirmation_required: {
    status: 409,
    message: "This event has linked expenses. Confirm that they should be deleted with it."
  },
  attachment_deletion_confirmation_required: {
    status: 409,
    message:
      "Deleting this record deletes attached files that are not attached anywhere else. Confirm that they should be deleted."
  },
  invalid_date_range: {
    status: 400,
    message: "The latest possible date cannot be before the earliest date."
  },
  invalid_precision: {
    status: 400,
    message:
      "Odometer precision needs an odometer value, and an approximate amount needs an amount."
  },
  invalid_source_reference: { status: 400, message: "The source reference is not valid." },
  previous_owner_costs: {
    status: 409,
    message:
      "Work done by a previous owner cannot carry costs. Expenses cannot be linked to it, and an event with expenses cannot be marked as a previous owner's."
  },
  refuel_owned: {
    status: 409,
    message: "This expense belongs to a refuel. Edit or delete the refuel on the Fuel page."
  }
};

export function maintenanceErrorResponse(code: MaintenanceErrorCode): Response {
  const { status, message } = MAINTENANCE_ERRORS[code];
  return apiError(status, code, message);
}

type Context<K extends string> = { params: Promise<Record<K, string>> };

/** Validates every path identifier as a UUID; foreign and malformed IDs never reach queries. */
export async function routeIds<K extends string>(
  context: Context<K>
): Promise<Record<K, string> | null> {
  const params = await context.params;
  const entries = Object.entries(params) as Array<[K, string]>;
  for (const [, value] of entries) if (!z.uuid().safeParse(value).success) return null;
  return params;
}

type Guarded<K extends string> =
  | { ok: true; principal: ApplicationPrincipal; ids: Record<K, string> }
  | { ok: false; response: Response };

/** Session, same-origin check for mutations, and identifier validation, in that order. */
export async function guardRoute<K extends string>(
  request: Request,
  context: Context<K>,
  { mutation }: { mutation: boolean }
): Promise<Guarded<K>> {
  const principal = await currentPrincipal();
  if (!principal)
    return { ok: false, response: apiError(401, "unauthorized", "Sign in is required.") };
  if (mutation) {
    const rejection = rejectUntrustedMutationOrigin(request);
    if (rejection) return { ok: false, response: rejection };
  }
  const ids = await routeIds(context);
  if (!ids) return { ok: false, response: apiError(400, "invalid_request", "Invalid identifier.") };
  return { ok: true, principal, ids };
}

/** Parses a JSON body with a Zod schema; invalid JSON or fields become a 400 response. */
export async function parseBody<T>(
  request: Request,
  schema: z.ZodType<T>
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  try {
    return { ok: true, data: schema.parse(await request.json()) };
  } catch (error) {
    const response = invalidRequest(error);
    response.headers.set("cache-control", "private, no-store");
    return { ok: false, response };
  }
}

export { privateJson };
