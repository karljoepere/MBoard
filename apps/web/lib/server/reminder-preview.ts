import "server-only";

import { DatabaseRateLimiter, type StoredReminderFacts } from "@mboard/db";
import {
  REMINDER_PREVIEWS_PER_DAY,
  buildReminderDigest,
  dueReminders,
  localCalendarDate,
  type ApplicationPrincipal,
  type ReminderDigest
} from "@mboard/domain";

import { database } from "./database";
import { deliverReminderPreview } from "./email";
import { reminderSettingsRepository } from "./services";

const limiter = new DatabaseRateLimiter(database.db);

/**
 * Today's digest for the preview: what today's email says, or already said. Reminders of earlier
 * days are left out, because the daily email wouldn't repeat them either.
 */
export function previewDigest(facts: StoredReminderFacts, today: string): ReminderDigest {
  const records = facts.records.filter(
    (record) => record.digestId === null || record.recordedOn !== today
  );
  return buildReminderDigest(facts, dueReminders({ ...facts, records }, today));
}

export type PreviewResult =
  { ok: true; empty: boolean } | { ok: false; error: "limit" | "delivery_failed" };

/** Sends the signed-in user their own preview; records nothing about the reminders in it. */
export async function sendReminderPreview(
  principal: ApplicationPrincipal,
  now: Date = new Date()
): Promise<PreviewResult> {
  const today = localCalendarDate(now);
  const allowed = await limiter.take({
    key: `reminder-preview:${principal.userId}:${today}`,
    bucket: "reminder-preview",
    max: REMINDER_PREVIEWS_PER_DAY,
    windowSeconds: 24 * 60 * 60,
    // The key holds the Tallinn day; a fixed instant keeps the whole day in one window.
    now: new Date(`${today}T12:00:00Z`)
  });
  if (!allowed) return { ok: false, error: "limit" };
  const digest = previewDigest(await reminderSettingsRepository.facts(principal.userId), today);
  try {
    await deliverReminderPreview(principal.email, digest);
  } catch {
    // The adapter already logged the status code.
    return { ok: false, error: "delivery_failed" };
  }
  return { ok: true, empty: digest.vehicles.length === 0 };
}
