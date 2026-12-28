import "server-only";

import {
  AccessRepository,
  type AccessRefusal,
  type AccessResult,
  type WithdrawnCounts
} from "@mboard/db";
import { z } from "zod";

import { apiError, privateJson, rejectUntrustedMutationOrigin } from "./api";
import { database } from "./database";
import { currentPrincipal } from "./session";

export const accessRepository = new AccessRepository(database.db);

/** What an administrator is told when the address of a new invitation already has an account. */
export const ACCOUNT_EXISTS = {
  admitted: {
    code: "account_exists",
    message: "This person already has an account and can sign in."
  },
  withdrawn: {
    code: "access_withdrawn",
    message: "This person already has an account; give access back in Administration."
  }
} as const;

const REFUSALS: Record<AccessRefusal, { status: number; message: string }> = {
  // The acting administrator lost access a moment ago: the same answer as for a member.
  forbidden: { status: 404, message: "Not found." },
  not_found: { status: 404, message: "This account doesn't exist any more." },
  own_access: { status: 409, message: "You can't withdraw your own access." },
  last_administrator: {
    status: 409,
    message: "The last administrator's access can't be withdrawn."
  },
  already_withdrawn: { status: 409, message: "This person's access is already withdrawn." },
  already_admitted: { status: 409, message: "This person already has access." },
  never_admitted: {
    status: 409,
    message: "This registration was never finished. Send a new invitation instead."
  }
};

type Context = { params: Promise<{ userId: string }> };

/** The two access routes: administrators only; a member gets the same 404 as an unknown route. */
export async function changeAccess(
  request: Request,
  context: Context,
  change: (userId: string, administratorId: string) => Promise<AccessResult<WithdrawnCounts | true>>
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  if (principal.role !== "administrator") return apiError(404, "not_found", "Not found.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  const userId = z.uuid().safeParse((await context.params).userId);
  if (!userId.success) return apiError(400, "invalid_request", "Invalid user identifier.");
  const result = await change(userId.data, principal.userId);
  if (!result.ok) {
    const { status, message } = REFUSALS[result.error];
    return apiError(status, result.error === "forbidden" ? "not_found" : result.error, message);
  }
  return privateJson({ data: result.value === true ? { restored: true } : result.value });
}
