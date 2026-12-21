import type { AuthFailure } from "@/lib/two-factor-presentation";

/**
 * Milestone 12b: the browser's calls to Better Auth's two-factor routes. Codes, the setup URI and
 * backup codes live only in the calling component's state; nothing is written to `localStorage`,
 * `sessionStorage` or a URL. Better Auth sends every answer with `Cache-Control: no-store`.
 */
export type AuthResult<T> = { ok: true; data: T } | { ok: false; failure: AuthFailure };

async function post<T>(path: string, body: Record<string, unknown>): Promise<AuthResult<T>> {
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

export type PasswordSignIn =
  { kind: "signed-in" } | { kind: "code-required" } | { kind: "failed"; failure: AuthFailure };

/** The password step. With two-factor on, Better Auth keeps no session and asks for a code. */
export async function signInWithPassword(email: string, password: string): Promise<PasswordSignIn> {
  const result = await post<{ twoFactorRedirect?: boolean }>("/sign-in/email", {
    email,
    password,
    rememberMe: true
  });
  if (!result.ok) return { kind: "failed", failure: result.failure };
  return result.data?.twoFactorRedirect === true
    ? { kind: "code-required" }
    : { kind: "signed-in" };
}

/** The code step with a code from the authenticator app. */
export function verifySignInCode(code: string, rememberDevice: boolean) {
  return post<unknown>("/two-factor/verify-totp", { code, trustDevice: rememberDevice });
}

/** The code step with a backup code. */
export function verifySignInBackupCode(code: string, rememberDevice: boolean) {
  return post<unknown>("/two-factor/verify-backup-code", { code, trustDevice: rememberDevice });
}

/** Setup step 1: the password. Two-factor stays off until `confirmTwoFactor` succeeds. */
export function startTwoFactorSetup(password: string) {
  return post<{ totpURI: string; backupCodes: string[] }>("/two-factor/enable", { password });
}

/** Setup step 3: the first code turns two-factor on and signs the other devices out. */
export function confirmTwoFactor(code: string) {
  return post<unknown>("/two-factor/verify-totp", { code });
}

export function createNewBackupCodes(password: string) {
  return post<{ backupCodes: string[] }>("/two-factor/generate-backup-codes", { password });
}

export function turnOffTwoFactor(password: string) {
  return post<unknown>("/two-factor/disable", { password });
}
