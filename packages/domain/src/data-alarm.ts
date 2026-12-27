/**
 * Milestone 12f (ADR-030): what the hourly data alarm can report. The worker logs and stores these
 * codes; Administration → Health shows each as a sentence. Most telling first: the ones after it
 * are often only its consequences.
 */
export const DATA_ALARM_CODES = [
  "bmw_credentials_unreadable",
  "bmw_sign_in_needed",
  "bmw_sign_in_unfinished",
  "bmw_token_refresh_failing",
  "bmw_no_data",
  "reminders_failed"
] as const;
export type DataAlarmCode = (typeof DATA_ALARM_CODES)[number];
