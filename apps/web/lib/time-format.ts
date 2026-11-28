/**
 * Shared, environment-neutral timestamp presentation. Storage stays UTC; MBoard initially presents
 * absolute times in Europe/Tallinn. A fixed time zone keeps server and client output identical.
 */
export const DISPLAY_TIME_ZONE = "Europe/Tallinn";

/** Future timestamps within this window are treated as clock skew and shown as "just now". */
export const FUTURE_SKEW_TOLERANCE_MS = 5 * 60_000;

const absoluteFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DISPLAY_TIME_ZONE
});

function toDate(value: Date | string): Date | null {
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Absolute Europe/Tallinn time, for example "28 Nov 2026, 14:09". */
export function formatAbsoluteTime(value: Date | string): string {
  const date = toDate(value);
  return date ? absoluteFormatter.format(date) : "Invalid time";
}

/** Neutral relative age such as "just now", "5 min ago", "2 h ago" or "3 d ago". */
export function formatAge(value: Date | string, now: Date): string {
  const date = toDate(value);
  if (!date) return "Invalid time";
  const elapsedMs = now.getTime() - date.getTime();
  if (elapsedMs < 0) return -elapsedMs <= FUTURE_SKEW_TOLERANCE_MS ? "just now" : "future time";
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}
