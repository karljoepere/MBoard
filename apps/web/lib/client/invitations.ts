import { INVITATION_HOURS } from "../invitation-rules";

/** The new invitation's link, or `null` when the request failed in any way. */
export async function issueInvitation(email: string): Promise<string | null> {
  try {
    const response = await fetch("/api/v1/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, expiresInHours: INVITATION_HOURS })
    });
    const body = (await response.json()) as { data?: { invitationUrl?: string } } | null;
    return response.ok ? (body?.data?.invitationUrl ?? null) : null;
  } catch {
    // No connection, or an answer that isn't JSON.
    return null;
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
