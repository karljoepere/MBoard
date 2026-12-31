import "server-only";

import { DatabaseQueryError } from "@mboard/db";
import { RECORD_CHANGED_MESSAGE, type OdometerJumpError } from "@mboard/domain";
import { ZodError } from "zod";

import { getServerEnvironment } from "./env";
import { logEvent } from "./log";

export function apiError(status: number, code: string, message: string): Response {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "cache-control": "private, no-store" } }
  );
}

/** The error body with a safe detail that the form needs for its question. */
export function errorWithDetail(
  status: number,
  code: string,
  message: string,
  detail: object | undefined
): Response {
  return privateJson({ error: { code, message, ...(detail ? { detail } : {}) } }, { status });
}

/** Every edit whose record was saved elsewhere since the form was filled (M12h). */
export const RECORD_CHANGED = { status: 409, message: RECORD_CHANGED_MESSAGE } as const;

/** An odometer far above the last reading: nothing is saved until the person confirms (M12h). */
export const ODOMETER_JUMP = {
  status: 409,
  message: "This odometer value is far above the last reading. Check it or confirm to save anyway."
} as const;

/** Nothing is saved: the form asks, and repeats the request with `confirmJump`. */
export function odometerJumpResponse(error: OdometerJumpError): Response {
  return errorWithDetail(
    ODOMETER_JUMP.status,
    "odometer_jump_confirmation_required",
    ODOMETER_JUMP.message,
    { jump: error.jump }
  );
}

export function privateJson(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("cache-control", "private, no-store");
  return Response.json(data, { ...init, headers });
}

/** The one mistake in a vehicle's fields that only the database can see. */
export function duplicateVin(error: unknown): Response | null {
  return error instanceof DatabaseQueryError && error.constraint === "vehicles_owner_vin_unique"
    ? apiError(409, "duplicate_vin", "You already have a vehicle with this VIN.")
    : null;
}

/**
 * The answer to an error of a mutation route: 400 only when the request itself is wrong, that is
 * its fields or its JSON. Anything else is the server's fault (M12g): it is logged as a code, and
 * the browser learns only that it can try again.
 */
export function invalidRequest(error: unknown): Response {
  if (error instanceof ZodError) {
    return Response.json(
      {
        error: {
          code: "invalid_request",
          message: "Check the submitted fields.",
          issues: error.issues
        }
      },
      { status: 400 }
    );
  }
  if (error instanceof SyntaxError)
    return apiError(400, "invalid_request", "The request could not be processed.");
  logEvent("error", "request.failed", error);
  return apiError(500, "internal_error", "Something went wrong. Try again.");
}

export function rejectUntrustedMutationOrigin(request: Request): Response | null {
  const suppliedOrigin = request.headers.get("origin");
  if (!suppliedOrigin) {
    return apiError(403, "invalid_origin", "A same-origin browser request is required.");
  }
  try {
    if (new URL(suppliedOrigin).origin !== new URL(getServerEnvironment().APP_BASE_URL).origin) {
      return apiError(403, "invalid_origin", "A same-origin browser request is required.");
    }
  } catch {
    return apiError(403, "invalid_origin", "A same-origin browser request is required.");
  }
  return null;
}
