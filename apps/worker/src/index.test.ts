import { describe, expect, it } from "vitest";

import {
  createObservedFailureSignal,
  environmentSchema,
  nextRestRetryDelay,
  shouldLogMqttIngestionSummary
} from "./index";

describe("worker REST retry policy", () => {
  it("uses bounded exponential backoff with jitter", () => {
    expect(nextRestRetryDelay(1, undefined, () => 0)).toBe(48_000);
    expect(nextRestRetryDelay(3, undefined, () => 1)).toBe(288_000);
    expect(nextRestRetryDelay(99, undefined, () => 0.5)).toBe(900_000);
  });

  it("honors Retry-After within conservative bounds", () => {
    expect(nextRestRetryDelay(1, 1)).toBe(60_000);
    expect(nextRestRetryDelay(1, 120)).toBe(120_000);
    expect(nextRestRetryDelay(1, 99_999)).toBe(99_999_000);
  });
});

describe("worker stream failure observation", () => {
  it("observes a failure immediately even before the later race is installed", async () => {
    const signal = createObservedFailureSignal();
    signal.fail(new Error("synthetic_early_stream_failure"));
    await Promise.resolve();
    await signal.promise;
    expect(() => signal.throwIfFailed()).toThrow("synthetic_early_stream_failure");
  });
});

describe("worker lifecycle observability", () => {
  it("bounds MQTT ingestion summaries and ignores duplicate-only envelopes", () => {
    expect(shouldLogMqttIngestionSummary({ inserted: 1, conflicts: 0 }, 0, 60_000)).toBe(true);
    expect(shouldLogMqttIngestionSummary({ inserted: 1, conflicts: 0 }, 60_000, 119_999)).toBe(
      false
    );
    expect(shouldLogMqttIngestionSummary({ inserted: 0, conflicts: 0 }, 0, 120_000)).toBe(false);
    expect(shouldLogMqttIngestionSummary({ inserted: 0, conflicts: 1 }, 60_000, 120_000)).toBe(
      true
    );
  });
});

describe("worker database boundary", () => {
  it("rejects migration roles and the wrong database", () => {
    expect(
      environmentSchema.safeParse({
        APP_ENV: "development",
        DATABASE_WORKER_URL: "postgres://mboard_migrator:synthetic@127.0.0.1:54329/mboard_dev"
      }).success
    ).toBe(false);
    expect(
      environmentSchema.safeParse({
        APP_ENV: "development",
        DATABASE_WORKER_URL: "postgres://mboard_worker:synthetic@127.0.0.1:54329/mboard_test"
      }).success
    ).toBe(false);
  });
});
