/** The message for a refused password change (Better Auth's error code and HTTP status). */
export function passwordChangeErrorMessage(
  error: { code?: string | undefined; status?: number | undefined } | null
): string {
  if (error?.status === 429) return "Too many attempts. Try again later.";
  switch (error?.code) {
    case "INVALID_PASSWORD":
      return "Your current password is incorrect.";
    case "PASSWORD_TOO_SHORT":
      return "The new password must be at least 12 characters.";
    case "PASSWORD_TOO_LONG":
      return "Passwords can be at most 128 characters.";
    // The same guidance as the session list gives for a session that is too old.
    case "SESSION_NOT_FRESH":
      return "For your security, sign out, then sign in again before changing your password.";
    case "UNAUTHORIZED":
      return "Your session has ended. Sign in again.";
    default:
      return error?.status === 401
        ? "Your session has ended. Sign in again."
        : "The password could not be changed. Try again.";
  }
}
