import { DatabaseRateLimiter, InvitationRepository } from "@mboard/db";

import { apiError, invalidRequest, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { database } from "@/lib/server/database";
import { getServerEnvironment } from "@/lib/server/env";
import { requireAdministrator } from "@/lib/server/session";
import { ACCOUNT_EXISTS, accessRepository } from "@/lib/server/user-access";
import { invitationIssueSchema } from "@/lib/server/validation";

const invitations = new InvitationRepository(database.db);
const limiter = new DatabaseRateLimiter(database.db);

export async function GET(): Promise<Response> {
  const administrator = await requireAdministrator();
  if (!administrator) return apiError(403, "forbidden", "Administrator permission is required.");
  return Response.json({ data: await invitations.listForAdministration() });
}

export async function POST(request: Request): Promise<Response> {
  const administrator = await requireAdministrator();
  if (!administrator) return apiError(403, "forbidden", "Administrator permission is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  try {
    const allowed = await limiter.take({
      key: administrator.userId,
      bucket: "invitation-issuance",
      max: 10,
      windowSeconds: 60
    });
    if (!allowed) return apiError(429, "rate_limited", "Too many invitations. Try again later.");
    const body = invitationIssueSchema.parse(await request.json());
    const access = await accessRepository.status({ email: body.email });
    if (access === "admitted" || access === "withdrawn") {
      const { code, message } = ACCOUNT_EXISTS[access];
      return apiError(409, code, message);
    }
    const invitation = await invitations.issue({
      email: body.email,
      expiresAt: new Date(Date.now() + body.expiresInHours * 60 * 60 * 1000),
      inviterUserId: administrator.userId
    });
    const url = new URL("/accept-invitation", getServerEnvironment().APP_BASE_URL);
    url.searchParams.set("email", invitation.email);
    url.searchParams.set("token", invitation.token);
    return Response.json(
      {
        data: {
          id: invitation.id,
          email: invitation.email,
          expiresAt: invitation.expiresAt,
          invitationUrl: url.toString()
        }
      },
      { status: 201 }
    );
  } catch (error) {
    return invalidRequest(error);
  }
}
