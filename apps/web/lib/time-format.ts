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

/** Measurements this old or older show their date instead of a relative age (M5d). */
export const RELATIVE_AGE_WINDOW_MS = 7 * 24 * 60 * 60_000;

const calendarDayFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeZone: DISPLAY_TIME_ZONE
});

/** The Europe/Tallinn calendar day of an instant, for example "21 Nov 2026". */
export function formatCalendarDay(value: Date | string): string {
  const date = toDate(value);
  return date ? calendarDayFormatter.format(date) : "Invalid time";
}

/**
 * A measurement's visible age (M5d): relative while newer than seven days ("just now", "5 min
 * ago", "2 h ago", "3 d ago"), otherwise only its Europe/Tallinn date ("21 Nov 2026"). The exact
 * time stays available through `measurementStamp` (tooltip and screen-reader text).
 */
export function formatMeasurementAge(value: Date | string, now: Date): string {
  const date = toDate(value);
  if (!date) return "Invalid time";
  return now.getTime() - date.getTime() >= RELATIVE_AGE_WINDOW_MS
    ? formatCalendarDay(date)
    : formatAge(date, now);
}

/** What a `<time>` element needs to show a measurement age with its exact time. */
export type MeasurementStamp = {
  /** ISO 8601 instant for the `datetime` attribute. */
  dateTime: string;
  /** Visible text: a relative age or, from seven days, the date. */
  text: string;
  /** Exact Europe/Tallinn time for the tooltip and screen readers, "28 Nov 2026, 14:09". */
  exact: string;
  relative: boolean;
};

export function measurementStamp(value: Date | string, now: Date): MeasurementStamp | null {
  const date = toDate(value);
  if (!date) return null;
  return {
    dateTime: date.toISOString(),
    text: formatMeasurementAge(date, now),
    exact: formatAbsoluteTime(date),
    relative: now.getTime() - date.getTime() < RELATIVE_AGE_WINDOW_MS
  };
}

/**
 * The screen-reader form of a stamp, which always states the exact time: "2 d ago, at 28 Nov 2026,
 * 14:09 Tallinn time", or "at 21 Nov 2026, 09:30 Tallinn time" once only the date is shown.
 */
export function accessibleStamp(stamp: MeasurementStamp): string {
  const exact = `at ${stamp.exact} Tallinn time`;
  return stamp.relative ? `${stamp.text}, ${exact}` : exact;
}
