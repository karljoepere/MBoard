import {
  buildReminderDigest,
  dueReminders,
  reminderRunDay,
  type DueReminder,
  type ReminderKey
} from "@mboard/domain";
import {
  ReminderEvaluationError,
  type ReminderClaim,
  type ReminderOutcome,
  type ReminderRunRepository
} from "@mboard/db";
import {
  EmailDeliveryError,
  buildReminderEmail,
  type DeliverEmail
} from "@mboard/integrations/email";

/**
 * Milestone 12d (ADR-028): the daily reminder email. The loop looks every minute whether the
 * local time is 08:00 or later and somebody's email for today is still open; the database claim
 * per user and day keeps it to one email, whatever number of workers or restarts there are.
 */

export const REMINDER_CHECK_INTERVAL_MS = 60_000;
/** After a pass that failed inside MBoard (not at the email provider), so it isn't repeated hotly. */
export const REMINDER_ERROR_DELAY_MS = 15 * 60_000;
/** A safety net only; each pass ends when nobody is left. */
const MAX_CLAIMS_PER_PASS = 1_000;

export type ReminderDependencies = {
  repository: Pick<ReminderRunRepository, "claimNext" | "finish" | "recordRun">;
  deliver: DeliverEmail;
  appBaseUrl: string;
  now?: () => Date;
  signal?: AbortSignal;
  log: (level: "info" | "error", event: string, details?: Record<string, unknown>) => void;
};

export type ReminderPass = {
  /** `null` before 08:00. */
  day: string | null;
  sent: number;
  nothing: number;
  failed: number;
  /** The pass hit an error of MBoard's own. */
  internalError: boolean;
};

const sameReminder = (a: ReminderKey, b: ReminderKey) =>
  a.kind === b.kind && a.subjectId === b.subjectId && a.cycleKey === b.cycleKey;

/**
 * What goes into a claimed email. A repeated attempt says only what the first one said and is
 * still true: anything new would be lost if the first email did arrive.
 */
export function remindersForClaim(claim: ReminderClaim, day: string): readonly DueReminder[] {
  if (!claim.repeat) return dueReminders(claim.facts, day);
  const own = claim.facts.records.filter((record) => record.digestId === claim.digestId);
  const others = claim.facts.records.filter((record) => record.digestId !== claim.digestId);
  return dueReminders({ ...claim.facts, records: others }, day).filter((reminder) =>
    own.some((record) => sameReminder(record, reminder))
  );
}

function failureOf(error: unknown): ReminderOutcome {
  // Anything but a definite refusal counts as "may have been delivered".
  if (!(error instanceof EmailDeliveryError))
    return { status: "uncertain", failureCode: "delivery_error" };
  const code = typeof error.status === "number" ? `email_http_${error.status}` : "email_network";
  return { status: error.failure === "refused" ? "failed" : "uncertain", failureCode: code };
}

async function sendClaimed(
  dependencies: ReminderDependencies,
  claim: ReminderClaim,
  reminders: readonly DueReminder[],
  day: string,
  now: () => Date
): Promise<ReminderOutcome> {
  // Past midnight between the claim and the send: yesterday's email is never sent late.
  if (reminderRunDay(now()) !== day)
    return { status: claim.repeat ? "uncertain" : "failed", failureCode: "day_passed" };
  try {
    const email = buildReminderEmail(
      buildReminderDigest(claim.facts, reminders),
      dependencies.appBaseUrl
    );
    await dependencies.deliver({
      to: claim.recipient,
      purpose: "reminders",
      actionUrl: new URL("/settings/account", dependencies.appBaseUrl).href,
      email,
      idempotencyKey: `mboard-reminders-${claim.deliveryKey}`,
      ...(claim.repeat ? { repeatsEarlierAttempt: true } : {})
    });
    return { status: "sent" };
  } catch (error) {
    return failureOf(error);
  }
}

/** One look at everybody whose email for today is open. Never throws. */
export async function runReminderPass(dependencies: ReminderDependencies): Promise<ReminderPass> {
  const { repository, log } = dependencies;
  const now = dependencies.now ?? (() => new Date());
  const day = reminderRunDay(now());
  const pass: ReminderPass = { day, sent: 0, nothing: 0, failed: 0, internalError: false };
  if (day === null) return pass;
  const skipOwnerIds: string[] = [];
  let failureCode: string | null = null;

  for (let turn = 0; turn < MAX_CLAIMS_PER_PASS && !dependencies.signal?.aborted; turn += 1) {
    let claimed: Awaited<ReturnType<ReminderRunRepository["claimNext"]>>;
    try {
      claimed = await repository.claimNext({ day, now: now(), skipOwnerIds }, (claim) =>
        remindersForClaim(claim, day)
      );
    } catch (error) {
      pass.internalError = true;
      failureCode = error instanceof ReminderEvaluationError ? "evaluation_failed" : "claim_failed";
      log("error", "reminder_claim_failed", { errorCode: failureCode });
      if (!(error instanceof ReminderEvaluationError)) break;
      pass.failed += 1;
      skipOwnerIds.push(error.ownerId);
      continue;
    }
    if (!claimed) break;
    const { claim, reminders } = claimed;
    if (reminders.length === 0 && !claim.repeat) {
      pass.nothing += 1;
      continue;
    }
    const outcome: ReminderOutcome =
      reminders.length === 0
        ? { status: "uncertain", failureCode: "no_longer_due" }
        : await sendClaimed(dependencies, claim, reminders, day, now);
    if (outcome.status === "sent") pass.sent += 1;
    else if (outcome.failureCode !== "no_longer_due") {
      pass.failed += 1;
      failureCode = outcome.failureCode;
      log("error", "reminder_email_failed", {
        outcome: outcome.status,
        errorCode: outcome.failureCode
      });
    }
    try {
      if (!(await repository.finish(claim, outcome, now())))
        log("error", "reminder_claim_lost", { errorCode: "reminder_claim_lost" });
    } catch {
      // The claim runs out in five minutes and is then repeated with the same delivery key.
      pass.internalError = true;
      failureCode = "finish_failed";
      log("error", "reminder_finish_failed", { errorCode: failureCode });
      break;
    }
  }

  if (pass.sent + pass.nothing + pass.failed > 0 || failureCode !== null) {
    try {
      await repository.recordRun({ day, now: now(), sent: pass.sent, failureCode });
    } catch {
      pass.internalError = true;
      log("error", "reminder_run_not_recorded", { errorCode: "run_record_failed" });
    }
    log("info", "reminder_pass_completed", {
      sent: pass.sent,
      nothing: pass.nothing,
      failed: pass.failed
    });
  }
  return pass;
}

/** Runs a pass at once and then every minute until the signal aborts. Passes never overlap. */
export function startReminders(
  dependencies: ReminderDependencies & { signal: AbortSignal },
  intervalMs = REMINDER_CHECK_INTERVAL_MS
): Promise<void> {
  const { signal } = dependencies;
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    if (signal.aborted) return resolve();
    signal.addEventListener(
      "abort",
      () => {
        if (timer) clearTimeout(timer);
        // A pass in progress finishes the email it is sending, then ends the loop itself.
        if (!running) resolve();
      },
      { once: true }
    );
    const run = async () => {
      running = true;
      const pass = await runReminderPass(dependencies);
      running = false;
      if (signal.aborted) return resolve();
      timer = setTimeout(
        () => void run(),
        pass.internalError ? Math.max(intervalMs, REMINDER_ERROR_DELAY_MS) : intervalMs
      );
    };
    void run();
  });
}
