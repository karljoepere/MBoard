/**
 * Milestone 12b (ADR-027): wording and input clean-up for two-factor sign-in. Pure functions,
 * shared by the sign-in code step and Settings › Account; nothing here stores a code.
 */

/** Better Auth's error as the client sees it: HTTP status and the error code, when there is one. */
export type AuthFailure = { status: number; code?: string | undefined } | null;

/** The six digits of a code typed or pasted with spaces ("123 456"), or `null`. */
export function cleanAuthenticatorCode(input: string): string | null {
  const digits = input.replace(/[\s\u00a0\u2009\u202f-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * A backup code as Better Auth issues it (`ABCDE-12345`, case-sensitive), from what was typed or
 * pasted: spaces are dropped and a missing dash is put back; `null` if it can't be one.
 */
export function cleanBackupCode(input: string): string | null {
  const compact = input.replace(/[\s\u00a0\u2009\u202f]/g, "");
  if (/^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/.test(compact)) return compact;
  if (/^[A-Za-z0-9]{10}$/.test(compact)) return `${compact.slice(0, 5)}-${compact.slice(5)}`;
  return null;
}

/** What the code step should do after a refused code. */
export type CodeStepOutcome = {
  message: string;
  /** The code step is over: return to the password form (with this message). */
  restart: boolean;
};

export function codeStepFailure(failure: AuthFailure, kind: "app" | "backup"): CodeStepOutcome {
  switch (failure?.code) {
    case "INVALID_CODE":
      return { message: "That code isn't right. Check the app and try again.", restart: false };
    case "INVALID_BACKUP_CODE":
      return {
        message: "That backup code isn't right, or it was used already.",
        restart: false
      };
    case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
      return { message: "Too many wrong codes. Sign in again.", restart: true };
    case "ACCOUNT_TEMPORARILY_LOCKED":
      return {
        message: "Too many wrong codes. Sign-in is locked for 15 minutes; try again later.",
        restart: true
      };
    case "INVALID_TWO_FACTOR_COOKIE":
      return { message: "This sign-in has expired. Sign in again.", restart: true };
    case "SIGN_IN_NOT_ALLOWED":
    case "TOTP_NOT_ENABLED":
    case "BACKUP_CODES_NOT_ENABLED":
      return { message: "This sign-in can't be completed. Sign in again.", restart: true };
    default:
      break;
  }
  if (failure?.status === 429)
    return { message: "Too many attempts. Wait a minute and try again.", restart: false };
  if (failure?.status === 409)
    return { message: "That backup code was just used. Try another one.", restart: false };
  if (failure?.status === 401)
    return { message: "This sign-in has expired. Sign in again.", restart: true };
  return {
    message:
      kind === "app"
        ? "The code could not be checked. Try again."
        : "The backup code could not be checked. Try again.",
    restart: false
  };
}

/** Messages of the Settings dialogs (turn on, new backup codes, turn off). */
export function twoFactorSettingsFailure(failure: AuthFailure): string {
  if (failure?.status === 429) return "Too many attempts. Wait a minute and try again.";
  switch (failure?.code) {
    case "INVALID_PASSWORD":
      return "That password isn't right.";
    case "INVALID_CODE":
      return "That code isn't right. Check the app and enter the current code.";
    case "TOTP_ALREADY_ENABLED":
      return "Two-factor sign-in is already on. Reload the page.";
    case "TWO_FACTOR_NOT_ENABLED":
    case "TOTP_NOT_ENABLED":
      return "Two-factor sign-in isn't on. Reload the page.";
    case "SESSION_NOT_FRESH":
      return "For your security, sign out, then sign in again first.";
    case "UNAUTHORIZED":
      return "Your session has ended. Sign in again.";
    default:
      return failure?.status === 401
        ? "Your session has ended. Sign in again."
        : "That didn't work. Try again.";
  }
}

/** The setup key (base32) from the `otpauth://` URI, or `null`. */
export function setupKeyFromUri(uri: string): string | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== "otpauth:") return null;
    const secret = url.searchParams.get("secret");
    return secret && /^[A-Z2-7]+=*$/.test(secret) ? secret.replace(/=+$/, "") : null;
  } catch {
    return null;
  }
}

/** The setup key in groups of four, as authenticator apps show it ("ABCD EFGH …"). */
export function groupSetupKey(key: string): string {
  return key.match(/.{1,4}/g)?.join(" ") ?? "";
}

/** Backup codes at or below this number show a warning on the card. */
export const LOW_BACKUP_CODES = 3;

export function backupCodesLine(remaining: number | null): string {
  if (remaining === null) return "The number of unused backup codes isn't available.";
  if (remaining === 0) return "No unused backup codes left.";
  return remaining === 1 ? "1 unused backup code" : `${remaining} unused backup codes`;
}

export function backupCodesWarning(remaining: number | null): string | null {
  if (remaining === null || remaining > LOW_BACKUP_CODES) return null;
  return remaining === 0
    ? "Create new backup codes now: without them, a lost phone locks you out."
    : "Only a few backup codes are left. Create new ones soon.";
}

/** The text of the downloaded (and copied) backup codes. */
export function backupCodesText(codes: readonly string[], createdAt: Date): string {
  const date = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/Tallinn"
  }).format(createdAt);
  return [
    "MBoard backup codes",
    `Created ${date}. Each code works once.`,
    "Keep them somewhere other than your phone.",
    "",
    ...codes,
    ""
  ].join("\n");
}

export const BACKUP_CODES_FILE_NAME = "mboard-backup-codes.txt";
