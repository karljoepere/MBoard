import "server-only";

import { ZodError } from "zod";

import { getServerEnvironment } from "./env";

export function apiError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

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
  return apiError(400, "invalid_request", "The request could not be processed.");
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
