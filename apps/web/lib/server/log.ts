import "server-only";

import { DatabaseQueryError } from "@mboard/db";

/**
 * A bounded code for an error, never its message: a message can quote what somebody typed, an
 * address or a token (M12g, ADR-031). A database error keeps its SQLSTATE and constraint.
 */
export function errorCode(error: unknown): string {
  if (error instanceof DatabaseQueryError)
    return ["database", error.code, error.constraint].filter(Boolean).join(":");
  if (typeof error !== "object" || error === null) return "unknown";
  const { code, name } = error as { code?: unknown; name?: unknown };
  if (typeof code === "string" && /^[A-Za-z][A-Za-z0-9_]{1,59}$/.test(code)) return code;
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(name) ? name : "unknown";
}

/** One line per event: a fixed event name and, if there is an error, its code. */
export function logEvent(level: "warn" | "error", event: string, error?: unknown): void {
  console[level](`[mboard] ${event}${error === undefined ? "" : ` code=${errorCode(error)}`}`);
}

/** Code locations only: the first line of a stack holds the message and is left out. */
function frames(error: Error): string {
  return (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 8)
    .map((line) => `\n${line.trimEnd()}`)
    .join("");
}

const REDUCED = Symbol.for("mboard.reducedConsoleErrors");

/**
 * Next.js and Better Auth print an unhandled error with `console.error`, message included. In
 * production every error that is printed becomes its code and its code locations. Text that is
 * printed stays as it is.
 */
export function reduceConsoleErrors(target: Pick<Console, "error" | "warn"> = console): void {
  const marked = target as typeof target & { [REDUCED]?: true };
  if (marked[REDUCED]) return;
  for (const level of ["error", "warn"] as const) {
    const print = target[level].bind(target);
    target[level] = (...values: unknown[]) =>
      print(
        ...values.map((value) =>
          value instanceof Error ? `[error ${errorCode(value)}]${frames(value)}` : value
        )
      );
  }
  marked[REDUCED] = true;
}

/** Better Auth's own messages, some of which end with a value from the request. */
const AUTH_MESSAGES: ReadonlyArray<readonly [start: string, code: string]> = [
  ["Invalid origin", "invalid_origin"],
  ["Invalid callbackURL", "invalid_callback_url"],
  ["Invalid redirectURL", "invalid_redirect_url"],
  ["Invalid errorCallbackURL", "invalid_error_callback_url"],
  ["Invalid newUserCallbackURL", "invalid_new_user_callback_url"],
  ["Invalid password", "wrong_password"],
  ["User not found", "unknown_user"],
  ["Reset Password: User not found", "reset_for_unknown_user"],
  ["Failed to create session", "session_not_created"],
  ["Failed to send the sign-up verification email", "verification_email_failed"],
  ["Failed to run background task", "background_task_failed"],
  ["Rate limiting", "rate_limit_notice"]
];

/** Better Auth's `logger.log`: a fixed code for its message and codes for its errors. */
export function logAuthMessage(level: string, message: unknown, ...details: unknown[]): void {
  if (level !== "warn" && level !== "error") return;
  const text = typeof message === "string" ? message : "";
  const event = AUTH_MESSAGES.find(([start]) => text.startsWith(start))?.[1] ?? "notice";
  const error = [message, ...details].find((value) => value instanceof Error);
  logEvent(level, `auth.${event}`, error);
}
