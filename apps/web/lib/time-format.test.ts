import { describe, expect, it } from "vitest";

import {
  RELATIVE_AGE_WINDOW_MS,
  accessibleStamp,
  formatAbsoluteTime,
  formatRecentTime,
  formatAge,
  formatCalendarDay,
  formatMeasurementAge,
  measurementStamp
} from "./time-format";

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

describe("measurement age (M5d)", () => {
  const now = new Date("2026-11-28T12:00:00Z");

  it("is relative while newer than seven days and the Tallinn date from seven days", () => {
    const justUnder = new Date(now.getTime() - RELATIVE_AGE_WINDOW_MS + 1);
    expect(formatMeasurementAge(justUnder, now)).toBe("6 d ago");
    expect(formatMeasurementAge(new Date(now.getTime() - RELATIVE_AGE_WINDOW_MS), now)).toBe(
      "21 Nov 2026"
    );
    expect(formatMeasurementAge(new Date("2026-11-28T11:58:00Z"), now)).toBe("2 min ago");
    expect(formatMeasurementAge(new Date("2026-11-28T12:02:00Z"), now)).toBe("just now");
    expect(formatMeasurementAge("not a date", now)).toBe("Invalid time");
  });

  it("uses the Europe/Tallinn calendar day across midnight and DST", () => {
    // 22:30 UTC on 20 Nov is 00:30 on 21 Nov in Tallinn (EET, UTC+2).
    expect(formatCalendarDay(new Date("2026-11-20T22:30:00Z"))).toBe("21 Nov 2026");
    // 21:30 UTC on 28 Jun is 00:30 on 29 Jun in Tallinn (EEST, UTC+3).
    expect(formatCalendarDay("2026-06-28T21:30:00Z")).toBe("29 Jun 2026");
    expect(formatMeasurementAge(new Date("2026-11-20T22:30:00Z"), now)).toBe("21 Nov 2026");
  });

  it("keeps the exact time for the tooltip and screen readers", () => {
    expect(measurementStamp(new Date("2026-11-28T10:00:00Z"), now)).toEqual({
      dateTime: "2026-11-28T10:00:00.000Z",
      text: "2 h ago",
      exact: "28 Nov 2026, 12:00",
      relative: true
    });
    const old = measurementStamp("2026-11-01T08:15:00Z", now);
    expect(old).toEqual({
      dateTime: "2026-11-01T08:15:00.000Z",
      text: "1 Nov 2026",
      exact: "1 Nov 2026, 10:15",
      relative: false
    });
    if (!old) throw new Error("stamp");
    expect(accessibleStamp(old)).toBe("at 1 Nov 2026, 10:15 Tallinn time");
    expect(measurementStamp("invalid", now)).toBeNull();
  });
});

describe("status line time: today and yesterday in Tallinn (M12c)", () => {
  it("names today and yesterday and falls back to the date before that", () => {
    const now = new Date("2026-12-26T18:00:00Z"); // 20:00 in Tallinn (UTC+2)
    expect(formatRecentTime(new Date("2026-12-26T17:24:00Z"), now)).toBe("today, 19:24");
    expect(formatRecentTime(new Date("2026-12-25T21:25:00Z"), now)).toBe("yesterday, 23:25");
    expect(formatRecentTime(new Date("2026-12-24T21:25:00Z"), now)).toBe("24 Dec 2026, 23:25");
    expect(formatRecentTime("garbage", now)).toBe("Invalid time");
  });

  it("uses the Tallinn calendar day around midnight, not the UTC day or 24 hours", () => {
    // 00:05 in Tallinn on 27 Dec is still 26 Dec in UTC.
    const justAfterMidnight = new Date("2026-12-26T22:05:00Z");
    expect(formatRecentTime(new Date("2026-12-26T22:01:00Z"), justAfterMidnight)).toBe(
      "today, 00:01"
    );
    // Four minutes earlier, 23:59 in Tallinn, is yesterday although less than an hour ago.
    expect(formatRecentTime(new Date("2026-12-26T21:59:00Z"), justAfterMidnight)).toBe(
      "yesterday, 23:59"
    );
    // At 23:59, 00:01 the day before is still yesterday although almost 48 hours ago, and
    // 23:59 two evenings before is a date.
    const lateEvening = new Date("2026-12-26T21:59:00Z");
    expect(formatRecentTime(new Date("2026-12-24T22:01:00Z"), lateEvening)).toBe(
      "yesterday, 00:01"
    );
    expect(formatRecentTime(new Date("2026-12-24T21:59:00Z"), lateEvening)).toBe(
      "24 Dec 2026, 23:59"
    );
    expect(formatRecentTime(new Date("2026-12-25T21:59:00Z"), lateEvening)).toBe(
      "yesterday, 23:59"
    );
  });

  it("holds across the spring daylight-saving change (a 23-hour day)", () => {
    // 29 Mar 2026: Tallinn moves from 03:00 EET to 04:00 EEST.
    const now = new Date("2026-03-29T21:30:00Z"); // 00:30 on 30 Mar (UTC+3)
    expect(formatRecentTime(new Date("2026-03-29T00:59:00Z"), now)).toBe("yesterday, 02:59");
    expect(formatRecentTime(new Date("2026-03-29T01:00:00Z"), now)).toBe("yesterday, 04:00");
    expect(formatRecentTime(new Date("2026-03-28T21:59:00Z"), now)).toBe("28 Mar 2026, 23:59");
    expect(formatRecentTime(new Date("2026-03-29T21:00:00Z"), now)).toBe("today, 00:00");
  });

  it("holds across the autumn daylight-saving change (a 25-hour day)", () => {
    // 25 Oct 2026: Tallinn moves from 04:00 EEST back to 03:00 EET.
    const now = new Date("2026-10-25T21:30:00Z"); // 23:30 on 25 Oct (UTC+2)
    expect(formatRecentTime(new Date("2026-10-24T21:00:00Z"), now)).toBe("today, 00:00");
    expect(formatRecentTime(new Date("2026-10-25T00:30:00Z"), now)).toBe("today, 03:30");
    expect(formatRecentTime(new Date("2026-10-25T01:30:00Z"), now)).toBe("today, 03:30");
    expect(formatRecentTime(new Date("2026-10-24T20:59:00Z"), now)).toBe("yesterday, 23:59");
    // The next day just after midnight: 25 Oct is yesterday, 24 Oct is a date.
    const nextDay = new Date("2026-10-25T22:10:00Z");
    expect(formatRecentTime(new Date("2026-10-24T21:00:00Z"), nextDay)).toBe("yesterday, 00:00");
    expect(formatRecentTime(new Date("2026-10-24T20:59:00Z"), nextDay)).toBe("24 Oct 2026, 23:59");
  });

  it("calls a slightly future time on today's date today and crosses month and year ends", () => {
    const now = new Date("2027-01-01T10:00:00Z");
    expect(formatRecentTime(new Date("2027-01-01T10:02:00Z"), now)).toBe("today, 12:02");
    expect(formatRecentTime(new Date("2026-12-31T20:00:00Z"), now)).toBe("yesterday, 22:00");
    const march = new Date("2026-03-01T10:00:00Z");
    expect(formatRecentTime(new Date("2026-02-28T10:00:00Z"), march)).toBe("yesterday, 12:00");
  });
});
