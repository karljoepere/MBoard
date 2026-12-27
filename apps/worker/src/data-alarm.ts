import type { BmwConnectionRepository, DataAlarmFacts, DataAlarmRepository } from "@mboard/db";
import { DATA_ALARM_CODES, type DataAlarmCode } from "@mboard/domain";
import { decryptCredential, type CredentialKeyring } from "@mboard/integrations";

import type { Clock } from "./clock";
import type { WorkerLog } from "./log";

/**
 * Milestone 12f (ADR-030): the data alarm. Once an hour the worker checks whether BMW data still
 * arrives and whether the reminder emails go out, records the result for Administration › Health
 * and pings a Healthchecks check of its own: the URL when everything is fine, `URL/fail` when not.
 * Healthchecks sends the email, so the alarm also works when MBoard's own email doesn't.
 */

export const DATA_ALARM_INTERVAL_MS = 60 * 60_000;
/** After an error of MBoard's own or a ping that didn't get through. */
export const DATA_ALARM_RETRY_MS = 5 * 60_000;
const LIMIT_MS = 24 * 60 * 60_000;

export function dataAlarmCodes(
  facts: DataAlarmFacts,
  input: { now: Date; credentialsUnreadable: boolean; remindersOn: boolean }
): DataAlarmCode[] {
  const found = new Set<DataAlarmCode>();
  const tooLong = (since: Date | null) =>
    since !== null && input.now.getTime() - since.getTime() > LIMIT_MS;
  if (input.credentialsUnreadable) found.add("bmw_credentials_unreadable");
  for (const connection of facts.connections) {
    if (connection.status === "ready") {
      // A connection that has just become ready gets a day for its first data.
      const lastSign =
        connection.lastDataAt && connection.lastDataAt > connection.since
          ? connection.lastDataAt
          : connection.since;
      if (tooLong(lastSign)) found.add("bmw_no_data");
      if (tooLong(connection.refreshFailingSince)) found.add("bmw_token_refresh_failing");
    } else if (tooLong(connection.since))
      found.add(
        connection.status === "reauthorization_required"
          ? "bmw_sign_in_needed"
          : "bmw_sign_in_unfinished"
      );
  }
  if (input.remindersOn && facts.remindersFailed) found.add("reminders_failed");
  return DATA_ALARM_CODES.filter((code) => found.has(code));
}

type StoredCredentials = Awaited<ReturnType<BmwConnectionRepository["listStoredCredentials"]>>;

/** Whether a connection in use has a credential that the configured keyring can't decrypt. */
export function anyCredentialUnreadable(
  stored: StoredCredentials,
  keyring: CredentialKeyring | null
): boolean {
  return stored.some(({ ownerId, connectionId, ...credentials }) =>
    (["streaming_username", "access_token", "id_token", "refresh_token"] as const).some((kind) => {
      const envelope = credentials[kind];
      if (!envelope) return false;
      if (!keyring) return true;
      try {
        decryptCredential(envelope, { ownerId, connectionId, kind }, keyring);
        return false;
      } catch {
        return true;
      }
    })
  );
}

/** Healthchecks' failure address: `/fail` after the check's own path. */
export function failureUrl(url: string): string {
  const failure = new URL(url);
  failure.pathname = `${failure.pathname.replace(/\/+$/, "")}/fail`;
  return failure.href;
}

export type DataAlarmDependencies = {
  repository: Pick<DataAlarmRepository, "facts" | "record">;
  storedCredentials: () => Promise<StoredCredentials>;
  keyring: CredentialKeyring | null;
  remindersOn: boolean;
  /** Absent: nothing is pinged; the result is still logged and shown in Administration. */
  ping?: { url: string; send: (url: string) => Promise<void> };
  clock: Clock;
  log: WorkerLog;
};

export type DataAlarmOutcome = "ok" | "failing" | "check_failed" | "ping_failed";

/** One check. Never throws; a check that couldn't run pings nothing (its silence is an alarm). */
export async function runDataAlarm(dependencies: DataAlarmDependencies): Promise<DataAlarmOutcome> {
  const { repository, clock, log, ping } = dependencies;
  let codes: DataAlarmCode[];
  try {
    const now = clock.now();
    codes = dataAlarmCodes(await repository.facts(now), {
      now,
      credentialsUnreadable: anyCredentialUnreadable(
        await dependencies.storedCredentials(),
        dependencies.keyring
      ),
      remindersOn: dependencies.remindersOn
    });
    await repository.record(now, codes);
  } catch {
    log("error", "data_alarm_check_failed", { errorCode: "data_alarm_check_failed" });
    return "check_failed";
  }
  for (const errorCode of codes) log("error", "data_alarm_failing", { errorCode });
  if (codes.length === 0) log("info", "data_alarm_ok");
  if (ping)
    try {
      await ping.send(codes.length > 0 ? failureUrl(ping.url) : ping.url);
    } catch {
      log("error", "data_alarm_ping_failed", { errorCode: "ping_failed" });
      return "ping_failed";
    }
  return codes.length > 0 ? "failing" : "ok";
}

/** Checks at once and then hourly until the signal aborts. */
export async function startDataAlarm(
  dependencies: DataAlarmDependencies,
  signal: AbortSignal
): Promise<void> {
  while (!signal.aborted) {
    const outcome = await runDataAlarm(dependencies);
    await dependencies.clock.delay(
      outcome === "check_failed" || outcome === "ping_failed"
        ? DATA_ALARM_RETRY_MS
        : DATA_ALARM_INTERVAL_MS,
      signal
    );
  }
}
