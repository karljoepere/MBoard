import type { DataAlarmFacts } from "@mboard/db";
import { encryptCredential, parseCredentialKeyring } from "@mboard/integrations";
import { describe, expect, it } from "vitest";

import { HOUR, MINUTE, SimulatedClock } from "../test/bmw-harness";
import {
  anyCredentialUnreadable,
  dataAlarmCodes,
  failureUrl,
  runDataAlarm,
  startDataAlarm,
  type DataAlarmDependencies
} from "./data-alarm";

const NOW = new Date("2026-12-27T12:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
type Connection = DataAlarmFacts["connections"][number];

const connection = (overrides: Partial<Connection> = {}): Connection => ({
  status: "ready",
  since: ago(500),
  lastDataAt: ago(1),
  refreshFailingSince: null,
  ...overrides
});
const codes = (
  connections: Connection[],
  options: { remindersFailed?: boolean; remindersOn?: boolean; unreadable?: boolean } = {}
) =>
  dataAlarmCodes(
    { connections, remindersFailed: options.remindersFailed ?? false },
    {
      now: NOW,
      credentialsUnreadable: options.unreadable ?? false,
      remindersOn: options.remindersOn ?? true
    }
  );

describe("the data alarm's conditions", () => {
  it.each<[string, Partial<Connection>, string[]]>([
    ["data an hour ago", {}, []],
    ["data exactly 24 hours ago", { lastDataAt: ago(24) }, []],
    ["data 25 hours ago", { lastDataAt: ago(25) }, ["bmw_no_data"]],
    ["no data ever", { lastDataAt: null }, ["bmw_no_data"]],
    ["ready since an hour ago, no data yet", { since: ago(1), lastDataAt: null }, []],
    ["ready again since an hour ago, old data", { since: ago(1), lastDataAt: ago(90) }, []],
    ["a refresh failing for 23 hours", { refreshFailingSince: ago(23) }, []],
    [
      "a refresh failing for 25 hours",
      { refreshFailingSince: ago(25) },
      ["bmw_token_refresh_failing"]
    ],
    [
      "a refused sign-in for 25 hours",
      { status: "reauthorization_required", since: ago(25), lastDataAt: ago(26) },
      ["bmw_sign_in_needed"]
    ],
    ["a refused sign-in for 23 hours", { status: "reauthorization_required", since: ago(23) }, []],
    [
      "an unfinished sign-in",
      { status: "authorization_pending", since: ago(25) },
      ["bmw_sign_in_unfinished"]
    ],
    ["an unlinked car", { status: "mapping_required", since: ago(25) }, ["bmw_sign_in_unfinished"]]
  ])("%s", (_name, overrides, expected) => {
    expect(codes([connection(overrides)])).toEqual(expected);
  });

  it("is quiet without connections and reports every failing condition once", () => {
    expect(codes([])).toEqual([]);
    expect(
      codes([connection({ lastDataAt: null }), connection({ lastDataAt: null })], {
        remindersFailed: true,
        unreadable: true
      })
    ).toEqual(["bmw_credentials_unreadable", "bmw_no_data", "reminders_failed"]);
  });

  it("ignores an old failed reminder run while reminders are off", () => {
    expect(codes([], { remindersFailed: true })).toEqual(["reminders_failed"]);
    expect(codes([], { remindersFailed: true, remindersOn: false })).toEqual([]);
  });
});

describe("the stored credentials", () => {
  const OWNER = "00000000-0000-4000-8000-000000000001";
  const CONNECTION = "00000000-0000-4000-8000-000000000002";
  const key = Buffer.alloc(32, 7).toString("base64");
  const other = Buffer.alloc(32, 8).toString("base64");
  const keyring = parseCredentialKeyring(`1:${key}`, 1);
  const stored = [
    {
      ownerId: OWNER,
      connectionId: CONNECTION,
      streaming_username: null,
      access_token: null,
      id_token: null,
      refresh_token: encryptCredential(
        "synthetic",
        { ownerId: OWNER, connectionId: CONNECTION, kind: "refresh_token" },
        keyring
      )
    }
  ];

  it("are readable with the key that encrypted them, also as an older key", () => {
    expect(anyCredentialUnreadable(stored, keyring)).toBe(false);
    expect(anyCredentialUnreadable(stored, parseCredentialKeyring(`1:${key},2:${other}`, 2))).toBe(
      false
    );
  });

  it.each([
    ["a missing key", parseCredentialKeyring(`2:${other}`, 2)],
    ["a changed key", parseCredentialKeyring(`1:${other}`, 1)],
    ["no keyring", null]
  ])("are unreadable with %s", (_name, changed) => {
    expect(anyCredentialUnreadable(stored, changed)).toBe(true);
    expect(anyCredentialUnreadable([], changed)).toBe(false);
  });
});

describe("the ping", () => {
  it("adds /fail to the check's own address", () => {
    expect(failureUrl("https://hc.example.invalid/abc")).toBe(
      "https://hc.example.invalid/abc/fail"
    );
    expect(failureUrl("https://hc.example.invalid/abc/")).toBe(
      "https://hc.example.invalid/abc/fail"
    );
  });

  const setup = (facts: () => Promise<DataAlarmFacts>, options: { ping?: boolean } = {}) => {
    const clock = new SimulatedClock();
    const pings: { url: string; at: number }[] = [];
    const lines: unknown[] = [];
    const recorded: (readonly string[])[] = [];
    const state = { pingFails: false };
    const dependencies: DataAlarmDependencies = {
      repository: {
        facts,
        record: async (_now, failureCodes) => void recorded.push(failureCodes)
      },
      storedCredentials: async () => [],
      keyring: null,
      remindersOn: true,
      ...(options.ping === false
        ? {}
        : {
            ping: {
              url: "https://hc.example.invalid/abc",
              send: async (url: string) => {
                pings.push({ url, at: clock.elapsed() });
                if (state.pingFails) throw new Error("no answer");
              }
            }
          }),
      clock,
      log: (level, event, details) => void lines.push({ level, event, ...details })
    };
    return { clock, pings, lines, recorded, state, dependencies };
  };
  const fine = async () => ({ connections: [connection()], remindersFailed: false });
  const failing = async () => ({ connections: [], remindersFailed: true });

  it("reports success, or failure with its codes in the log and in the record", async () => {
    const good = setup(async () => ({ connections: [], remindersFailed: false }));
    await expect(runDataAlarm(good.dependencies)).resolves.toBe("ok");
    expect(good.pings).toMatchObject([{ url: "https://hc.example.invalid/abc" }]);
    expect(good.recorded).toEqual([[]]);

    const bad = setup(failing);
    await expect(runDataAlarm(bad.dependencies)).resolves.toBe("failing");
    expect(bad.pings).toMatchObject([{ url: "https://hc.example.invalid/abc/fail" }]);
    expect(bad.recorded).toEqual([["reminders_failed"]]);
    expect(bad.lines).toEqual([
      { level: "error", event: "data_alarm_failing", errorCode: "reminders_failed" }
    ]);
  });

  it("pings nothing without an address, and still records", async () => {
    const { dependencies, pings, recorded } = setup(failing, { ping: false });
    await expect(runDataAlarm(dependencies)).resolves.toBe("failing");
    expect(pings).toEqual([]);
    expect(recorded).toEqual([["reminders_failed"]]);
  });

  it("pings nothing when the check itself fails: the silence is the alarm", async () => {
    const { dependencies, pings, lines } = setup(async () => {
      throw new Error("synthetic owner@example.invalid");
    });
    await expect(runDataAlarm(dependencies)).resolves.toBe("check_failed");
    expect(pings).toEqual([]);
    expect(JSON.stringify(lines)).not.toContain("example.invalid");
  });

  it("checks at start and hourly, sooner after a lost ping, until shutdown", async () => {
    const { clock, pings, state, dependencies } = setup(fine);
    const abort = new AbortController();
    const done = startDataAlarm(dependencies, abort.signal);
    await clock.runTo(2.5 * HOUR);
    expect(pings.map(({ at }) => at)).toEqual([0, HOUR, 2 * HOUR]);
    state.pingFails = true;
    await clock.runTo(3 * HOUR + 1);
    state.pingFails = false;
    await clock.runTo(3 * HOUR + 6 * MINUTE);
    expect(pings.map(({ at }) => at).slice(3)).toEqual([3 * HOUR, 3 * HOUR + 5 * MINUTE]);
    abort.abort();
    await done;
  });
});
