import type { AuthFailure } from "@/lib/two-factor-presentation";

export type AuthResult<T> = { ok: true; data: T } | { ok: false; failure: AuthFailure };

/** One POST to a Better Auth route; a failure without an answer (no connection) is `null`. */
export async function authPost<T>(
  path: string,
  body: Record<string, unknown>
): Promise<AuthResult<T>> {
  let response: Response;
  try {
    response = await fetch(`/api/auth${path}`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch {
    return { ok: false, failure: null };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      payload && typeof payload === "object" && "code" in payload
        ? String((payload as { code: unknown }).code)
        : undefined;
    return { ok: false, failure: { status: response.status, code } };
  }
  return { ok: true, data: payload as T };
}

/** The same answer for every address (M12g). */
export function requestPasswordReset(email: string) {
  return authPost<unknown>("/request-password-reset", { email, redirectTo: "/reset-password" });
}

export function resetPassword(token: string, newPassword: string) {
  return authPost<unknown>("/reset-password", { token, newPassword });
}

/** "Send the verification email again", offered after a sign-in with the right password. */
export function requestVerificationEmail(email: string) {
  return authPost<unknown>("/send-verification-email", { email, callbackURL: "/login?verified=1" });
}
