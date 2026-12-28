/** Presentation of the worker's hourly data alarm in Administration → Health (M12f; pure). */
import { DATA_ALARM_CODES, type DataAlarmCode } from "@mboard/domain";

import { formatShortTime, type StatusLine } from "./settings-presentation";

export type DataAlarmStatusInput = { lastCheckedAt: string | null; failureCodes: string[] };

/** The check is hourly; twice that without one means the worker or its check stands still. */
export const DATA_ALARM_LATE_AFTER_MS = 2 * 60 * 60_000;

const TEXT: Record<DataAlarmCode, string> = {
  bmw_credentials_unreadable: "The saved BMW sign-in can't be read with the server's current key",
  bmw_sign_in_needed: "A BMW connection has needed a new sign-in for more than a day",
  bmw_sign_in_unfinished: "A BMW sign-in has been unfinished for more than a day",
  bmw_token_refresh_failing: "BMW hasn't renewed the sign-in for more than a day",
  bmw_no_data: "No BMW data for more than a day",
  reminders_failed: "The last reminder emails weren't sent"
};

/** One line: "OK · checked 27 Dec 14:05", or every failing condition as a sentence. */
export function dataAlarmStatusLine(
  status: DataAlarmStatusInput,
  now: Date
): StatusLine & { detail: string | null } {
  if (!status.lastCheckedAt) return { text: "Not checked yet", tone: "normal", detail: null };
  const checked = formatShortTime(status.lastCheckedAt);
  if (now.getTime() - new Date(status.lastCheckedAt).getTime() > DATA_ALARM_LATE_AFTER_MS)
    return { text: `Not checked since ${checked}`, tone: "danger", detail: null };
  if (status.failureCodes.length === 0)
    return { text: `OK · checked ${checked}`, tone: "normal", detail: null };
  const sentences = DATA_ALARM_CODES.filter((code) => status.failureCodes.includes(code)).map(
    (code) => TEXT[code]
  );
  return {
    text: `${sentences.length > 0 ? sentences.join(". ") : "A check failed"}.`,
    tone: "danger",
    detail: `Checked ${checked}`
  };
}
