import { describe, expect, it } from "vitest";

import { nextRestRetryDelay } from "./index";

describe("worker REST retry policy", () => {
  it("uses bounded exponential backoff with jitter", () => {
    expect(nextRestRetryDelay(1, undefined, () => 0)).toBe(48_000);
    expect(nextRestRetryDelay(3, undefined, () => 1)).toBe(288_000);
    expect(nextRestRetryDelay(99, undefined, () => 0.5)).toBe(900_000);
  });

  it("honors Retry-After within conservative bounds", () => {
    expect(nextRestRetryDelay(1, 1)).toBe(60_000);
    expect(nextRestRetryDelay(1, 120)).toBe(120_000);
    expect(nextRestRetryDelay(1, 99_999)).toBe(21_600_000);
  });
});
