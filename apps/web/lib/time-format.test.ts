import { describe, expect, it } from "vitest";

import { formatAbsoluteTime, formatAge } from "./time-format";

const now = new Date("2026-11-28T12:00:00.000Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("relative measurement age", () => {
  it("clamps small future clock skew to just now and labels larger future times", () => {
    expect(formatAge(new Date(now.getTime() + 1_000), now)).toBe("just now");
    expect(formatAge(new Date(now.getTime() + 5 * 60_000), now)).toBe("just now");
    expect(formatAge(new Date(now.getTime() + 5 * 60_000 + 1), now)).toBe("future time");
  });

  it("uses minute boundaries", () => {
    expect(formatAge(now, now)).toBe("just now");
    expect(formatAge(ago(59_999), now)).toBe("just now");
    expect(formatAge(ago(60_000), now)).toBe("1 min ago");
    expect(formatAge(ago(59 * 60_000 + 59_999), now)).toBe("59 min ago");
  });

  it("uses hour and day boundaries", () => {
    expect(formatAge(ago(60 * 60_000), now)).toBe("1 h ago");
    expect(formatAge(ago(2 * 60 * 60_000), now)).toBe("2 h ago");
    expect(formatAge(ago(24 * 60 * 60_000 - 1), now)).toBe("23 h ago");
    expect(formatAge(ago(24 * 60 * 60_000), now)).toBe("1 d ago");
    expect(formatAge(ago(10 * 24 * 60 * 60_000 + 5), now)).toBe("10 d ago");
  });

  it("accepts serialized timestamps and rejects invalid input", () => {
    expect(formatAge(ago(3 * 60_000).toISOString(), now)).toBe("3 min ago");
    expect(formatAge("not-a-date", now)).toBe("Invalid time");
  });
});

describe("absolute Europe/Tallinn time", () => {
  it("formats winter (EET, UTC+2) and summer (EEST, UTC+3) offsets", () => {
    expect(formatAbsoluteTime(new Date("2026-11-28T12:09:31Z"))).toBe("28 Nov 2026, 14:09");
    expect(formatAbsoluteTime(new Date("2026-07-01T12:00:00Z"))).toBe("1 Jul 2026, 15:00");
  });

  it("skips the local hour at the spring transition (29 Mar 2026)", () => {
    expect(formatAbsoluteTime(new Date("2026-03-29T00:59:00Z"))).toBe("29 Mar 2026, 02:59");
    expect(formatAbsoluteTime(new Date("2026-03-29T01:00:00Z"))).toBe("29 Mar 2026, 04:00");
  });

  it("repeats the local hour at the autumn transition (25 Oct 2026)", () => {
    expect(formatAbsoluteTime(new Date("2026-10-25T00:30:00Z"))).toBe("25 Oct 2026, 03:30");
    expect(formatAbsoluteTime(new Date("2026-10-25T01:30:00Z"))).toBe("25 Oct 2026, 03:30");
    expect(formatAbsoluteTime(new Date("2026-10-25T02:00:00Z"))).toBe("25 Oct 2026, 04:00");
  });

  it("formats serialized Settings timestamps and refuses invalid values", () => {
    expect(formatAbsoluteTime("2026-11-28T11:45:22.550Z")).toBe("28 Nov 2026, 13:45");
    expect(formatAbsoluteTime("garbage")).toBe("Invalid time");
  });

  it("measures age across a DST transition in elapsed time, not wall-clock time", () => {
    const afterSpring = new Date("2026-03-29T01:30:00Z");
    expect(formatAge(new Date("2026-03-29T00:30:00Z"), afterSpring)).toBe("1 h ago");
  });
});
