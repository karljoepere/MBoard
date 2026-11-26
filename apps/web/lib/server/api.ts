import "server-only";

import { ZodError } from "zod";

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

export function requestAddress(request: Request): string {
  return request.headers.get("x-real-ip") ?? "local-development";
}
