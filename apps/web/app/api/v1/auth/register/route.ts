import { DatabaseRateLimiter, IdentityRepository, InvitationRepository } from "@mboard/db";
import { isAPIError } from "better-auth/api";

import { auth } from "@/lib/auth";
import { withRegistrationEmail } from "@/lib/server/account-email";
import { apiError, invalidRequest, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { database } from "@/lib/server/database";
import { getServerEnvironment } from "@/lib/server/env";
import { accessRepository } from "@/lib/server/user-access";
import { invitationRegistrationSchema } from "@/lib/server/validation";

const invitations = new InvitationRepository(database.db);
const limiter = new DatabaseRateLimiter(database.db);
const identities = new IdentityRepository(database.db);

export async function POST(request: Request): Promise<Response> {
  const environment = getServerEnvironment();
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  try {
    const body = invitationRegistrationSchema.parse(await request.json());
    const allowed = await limiter.take({
      key: body.email,
      bucket: "invitation-registration",
      max: 5,
      windowSeconds: 60
    });
    if (!allowed)
      return apiError(429, "rate_limited", "Too many registration attempts. Try again later.");

    const reservation = await invitations.reserve({
      email: body.email,
      token: body.token,
      now: new Date()
    });
    if (!reservation) {
      return apiError(
        400,
        "invalid_invitation",
        "The invitation is invalid, expired, revoked, or already used."
      );
    }

    let userId: string | undefined;
    try {
      // Somebody with an account keeps it, with everything in it, also after their access was
      // withdrawn. Only the holder of a valid invitation for this address gets this far.
      const access = await accessRepository.status({ email: body.email });
      if (access === "admitted" || access === "withdrawn") {
        await invitations.release(reservation.redemptionId);
        return apiError(
          409,
          "account_exists",
          access === "admitted"
            ? "You already have an account. Sign in instead."
            : "You already have an account, but its access was withdrawn. Ask the administrator to give it back."
        );
      }
      await identities.deleteUnadmittedRegistrationByEmail(body.email);
      const { result, emailSent } = await withRegistrationEmail(() =>
        auth.api.signUpEmail({
          body: {
            callbackURL: `${environment.APP_BASE_URL}/login?verified=1`,
            email: body.email,
            name: body.name,
            password: body.password
          },
          headers: new Headers({
            "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET
          })
        })
      );
      userId = result.user.id;
      const consumed = await invitations.consume({
        invitationId: reservation.invitationId,
        redemptionId: reservation.redemptionId,
        userId,
        now: new Date()
      });
      if (!consumed) {
        await identities.deleteUnadmittedRegistration(userId);
        return apiError(
          409,
          "registration_conflict",
          "Registration could not be completed. Request a new invitation."
        );
      }
      return Response.json(
        {
          data: {
            email: body.email,
            verificationRequired: true,
            // `false`: the account exists, but its email could not be sent (M12g).
            verificationEmailSent: emailSent
          }
        },
        { status: 201 }
      );
    } catch (error) {
      if (userId) await identities.deleteUnadmittedRegistration(userId);
      await invitations.release(reservation.redemptionId);
      // Only what Better Auth refuses is about the details; anything else is the server's fault.
      if (!isAPIError(error) || error.statusCode >= 500) return invalidRequest(error);
      return apiError(
        400,
        "registration_failed",
        "Registration could not be completed. Check the details or retry later."
      );
    }
  } catch (error) {
    return invalidRequest(error);
  }
}
