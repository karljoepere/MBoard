import "server-only";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A session that isn't used ends after this many days; use moves the end (Better Auth). */
export const SESSION_IDLE_DAYS = 30;
/** However much it is used, a session ends this many days after the sign-in (M12g, ADR-031). */
export const SESSION_MAX_DAYS = 90;

/** The earlier of the wished end and the last possible one for a session started at `startedAt`. */
export function cappedSessionEnd(wished: Date, startedAt: Date): Date {
  return new Date(Math.min(wished.getTime(), startedAt.getTime() + SESSION_MAX_DAYS * DAY_MS));
}
