import { INVITATION_HOURS } from "../invitation-rules";

export type IssuedInvitation = { ok: true; url: string } | { ok: false; message: string };

const NOT_ISSUED = "Invitation could not be issued.";

/** The new invitation's link, or why there is none (M12g: the person may have an account). */
export async function issueInvitation(email: string): Promise<IssuedInvitation> {
  try {
    const response = await fetch("/api/v1/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, expiresInHours: INVITATION_HOURS })
    });
    const body = (await response.json()) as {
      data?: { invitationUrl?: string };
      error?: { message?: string };
    } | null;
    if (response.ok && body?.data?.invitationUrl) return { ok: true, url: body.data.invitationUrl };
    return {
      ok: false,
      message: response.status === 409 ? (body?.error?.message ?? NOT_ISSUED) : NOT_ISSUED
    };
  } catch {
    // No connection, or an answer that isn't JSON.
    return { ok: false, message: NOT_ISSUED };
  }
}

export async function revokeInvitation(invitationId: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/v1/invitations/${invitationId}/revoke`, { method: "POST" });
    return response.ok;
  } catch {
    return false;
  }
}
