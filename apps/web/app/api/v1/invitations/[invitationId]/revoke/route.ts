import { z } from "zod";
import { InvitationRepository } from "@mboard/db";

import { apiError, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { database } from "@/lib/server/database";
import { requireAdministrator } from "@/lib/server/session";

const invitations = new InvitationRepository(database.db);

export async function POST(
  request: Request,
  context: { params: Promise<{ invitationId: string }> }
): Promise<Response> {
  const administrator = await requireAdministrator();
  if (!administrator) return apiError(403, "forbidden", "Administrator permission is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  const invitationId = z.uuid().safeParse((await context.params).invitationId);
  if (!invitationId.success)
    return apiError(400, "invalid_request", "Invalid invitation identifier.");
  const revoked = await invitations.revoke(invitationId.data, administrator.userId);
  if (!revoked) return apiError(404, "not_found", "Active invitation not found.");
  return Response.json({ data: { revoked: true } });
}
