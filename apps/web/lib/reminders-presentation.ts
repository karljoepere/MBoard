/** Presentation of the daily reminder run in Administration → Health (M12d; pure). */
import { localCalendarDate, reminderRunDay } from "@mboard/domain";

import { formatShortTime, type StatusLine } from "./settings-presentation";

export type RemindersStatusInput = {
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  emailsSent: number | null;
};

/** The daily run counts as missed when it hasn't happened this long after 08:00. */
export const REMINDERS_LATE_AFTER_MS = 60 * 60_000;

/**
 * M12d: "Sent 1 today 08:00", "Sent 0 on 26 Dec 08:00", "Last run failed 27 Dec 08:00", "Not run
 * since 25 Dec 08:00" (danger, once today's run is an hour late) or "Not run yet".
 */
export function remindersStatusLine(status: RemindersStatusInput, now: Date): StatusLine {
  if (!status.lastRunAt) return { text: "Not run yet", tone: "normal" };
  const time = (value: string | null) => (value ? new Date(value).getTime() : null);
  const success = time(status.lastSuccessAt);
  const failure = time(status.lastFailureAt);
  const expectedDay = reminderRunDay(new Date(now.getTime() - REMINDERS_LATE_AFTER_MS));
  if (expectedDay !== null && localCalendarDate(new Date(status.lastRunAt)) < expectedDay)
    return { text: `Not run since ${formatShortTime(status.lastRunAt)}`, tone: "danger" };
  if (failure !== null && (success === null || failure >= success))
    return { text: `Last run failed ${formatShortTime(status.lastFailureAt!)}`, tone: "danger" };
  const at = new Date(status.lastSuccessAt ?? status.lastRunAt);
  const short = formatShortTime(at);
  const when =
    localCalendarDate(at) === localCalendarDate(now) ? `today ${short.slice(-5)}` : `on ${short}`;
  return { text: `Sent ${status.emailsSent ?? 0} ${when}`, tone: "normal" };
}
