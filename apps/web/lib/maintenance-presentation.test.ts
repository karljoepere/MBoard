import { evaluateDueStatus } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import {
  dueDetailLines,
  eventChoiceLabel,
  formatCalendarDate,
  formatEuroCents,
  intervalText,
  lastPerformedText,
  progressText,
  recordedCostsLine
} from "./maintenance-presentation";

const evaluate = (currentKm: number | null, today: string, km: number | null = 20_000) =>
  evaluateDueStatus({
    schedule: { intervalKm: 6_000, intervalMonths: 12, baselineOn: null, baselineKm: null },
    performed: [
      { scheduleId: "s", performed: true, eventId: "e", occurredOn: "2026-01-31", odometerKm: km }
    ],
    currentKm,
    today
  });

describe("maintenance presentation", () => {
  it("formats money, dates and intervals without inventing values", () => {
    expect(formatEuroCents(null)).toBe("Amount unknown");
    expect(formatEuroCents(0)).toBe("€0.00");
    expect(formatEuroCents(123_456)).toBe("€1,234.56");
    expect(formatCalendarDate("2026-05-02")).toBe("2 May 2026");
    expect(intervalText({ intervalKm: 6_000, intervalMonths: 12 })).toBe(
      "Every 6,000 km or 12 months"
    );
    expect(intervalText({ intervalKm: null, intervalMonths: 1 })).toBe("Every 1 month");
  });

  it("describes remaining and overdue amounts per dimension", () => {
    expect(dueDetailLines(evaluate(24_000, "2026-06-01"))).toEqual([
      "Next at 26,000 km · 2,000 km remaining",
      "Next by 31 Jan 2027 · 244 days remaining"
    ]);
    expect(dueDetailLines(evaluate(27_500, "2027-02-02"))).toEqual([
      "Next at 26,000 km · 1,500 km overdue",
      "Next by 31 Jan 2027 · 2 days overdue"
    ]);
    expect(dueDetailLines(evaluate(null, "2026-06-01"))[0]).toBe(
      "Next at 26,000 km · current odometer unknown"
    );
    expect(dueDetailLines(evaluate(30_000, "2026-06-01", null))[0]).toMatch(/no baseline km/);
  });

  it("states the progress in text so it never relies on colour", () => {
    expect(progressText(evaluate(23_000, "2026-02-01"))).toBe("50 % of interval used");
    expect(progressText(evaluate(32_000, "2026-02-01"))).toBe("200 % of interval used (past due)");
    expect(
      progressText(
        evaluateDueStatus({
          schedule: { intervalKm: 6_000, intervalMonths: null, baselineOn: null, baselineKm: null },
          performed: [],
          currentKm: 20_000,
          today: "2026-02-01"
        })
      )
    ).toBeNull();
  });

  it("labels the last-performed source", () => {
    expect(lastPerformedText(null)).toBe("Never recorded");
    expect(lastPerformedText({ source: "baseline", eventId: null, date: null, km: 9_000 })).toBe(
      "9,000 km · user-entered baseline"
    );
    expect(
      lastPerformedText({ source: "event", eventId: "e", date: "2026-01-31", km: 20_000 })
    ).toBe("31 Jan 2026 at 20,000 km · service event");
  });

  it("reports recorded costs with unknown counts and never claims ownership totals", () => {
    const line = recordedCostsLine({ recordedCents: 25_000, knownCount: 2, unknownCount: 1 });
    expect(line).toBe("Recorded costs: €250.00 across 2 entries · 1 entry with unknown amount");
    expect(line).not.toMatch(/ownership/i);
    expect(recordedCostsLine({ recordedCents: 0, knownCount: 1, unknownCount: 0 })).toBe(
      "Recorded costs: €0.00 across 1 entry"
    );
  });

  it("labels event choices compactly", () => {
    expect(
      eventChoiceLabel({
        occurredOn: "2026-05-02",
        workItems: [{ description: "Oil" }, { description: "Filter" }]
      })
    ).toBe("2 May 2026 · Oil +1");
  });
});
