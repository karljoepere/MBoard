import type { AuthFailure } from "./two-factor-presentation";

/**
 * Milestone 12g (ADR-031): what the sign-in, reset and registration forms say. Pure functions; a
 * `null` failure means that no answer came back at all.
 */

export const PASSWORD_RESET_SENT =
  "If this address has an account, an email is on its way. Check your inbox. The link works for one hour.";

export const VERIFICATION_SENT =
  "Check your inbox. The link works for 24 hours. If nothing arrives, look in the spam folder.";

export const REGISTERED = "Account created. Confirm your email address before you sign in.";

export const REGISTERED_WITHOUT_EMAIL =
  "Account created. We couldn't send the email; try again from the sign-in page.";

/** The failures every form shares, or `null` when the answer is about the form's own fields. */
function commonFailure(failure: AuthFailure): string | null {
  if (!failure) return "MBoard couldn't be reached. Check your connection and try again.";
  if (failure.status === 429) return "Too many attempts. Wait a few minutes and try again.";
  // Better Auth answers 500 when the database is down (M12h).
  if (failure.status >= 500) return "MBoard can't be reached right now. Try again in a moment.";
  return null;
}

export type SignInFailure = {
  message: string;
  /** The password was right, but the address isn't verified: offer a new verification email. */
  unverified: boolean;
};

export function signInFailure(failure: AuthFailure): SignInFailure {
  if (failure?.code === "EMAIL_NOT_VERIFIED")
    return {
      message: "Confirm your email address first: open the link in the email we sent you.",
      unverified: true
    };
  return {
    message: commonFailure(failure) ?? "Sign-in failed. Check your email and password.",
    unverified: false
  };
}

/** Asking for an email (reset or verification). */
export function emailRequestFailure(failure: AuthFailure): string {
  return commonFailure(failure) ?? "The email could not be requested. Check the address.";
}

export function passwordResetFailure(failure: AuthFailure): string {
  return (
    commonFailure(failure) ??
    (failure?.code === "PASSWORD_TOO_SHORT" || failure?.code === "PASSWORD_TOO_LONG"
      ? "Choose a password of 12 to 128 characters."
      : "The reset link is invalid or expired. Ask for a new one.")
  );
}

/** `message` is MBoard's own answer, for the two cases that the person can act on. */
export function registrationFailure(failure: AuthFailure, message?: string): string {
  const common = commonFailure(failure);
  if (common) return common;
  if (message && (failure?.code === "account_exists" || failure?.code === "invalid_invitation"))
    return message;
  return "Registration failed. The invitation may be invalid or the submitted details need attention.";
}
