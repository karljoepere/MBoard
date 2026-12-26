import { evaluateDueStatus } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import {
  activeHistoryFilterCount,
  dueDetailLines,
  eventChoiceLabel,
  formatCalendarDate,
  formatDateRange,
  formatEuroCents,
  formatEuroCentsWithPrecision,
  formatKmWithPrecision,
  historyFiltersLabel,
  intervalText,
  lastPerformedShortText,
  lastPerformedText,
  maintenanceOdometerLine,
  previousOwnersHeading,
  primaryDueLine,
  progressText,
  recordedCostsLine
} from "./maintenance-presentation";

const evaluate = (currentKm: number | null, today: string, km: number | null = 20_000) =>
  evaluateDueStatus({
    schedule: { intervalKm: 6_000, intervalMonths: 12, baselineOn: null, baselineKm: null },
    performed: [
      {
        scheduleId: "s",
        performed: true,
        eventId: "e",
        occurredOn: "2026-01-31",
        occurredOnLatest: null,
        odometerKm: km,
        odometerPrecision: km === null ? null : "exact"
      }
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

  it("explains a stale odometer as an unknown distance and keeps the time line", () => {
    // The latest reading (19,500 km) is lower than the last service (20,000 km).
    expect(dueDetailLines(evaluate(19_500, "2026-06-01"))).toEqual([
      "Distance unknown — the latest odometer reading is older than the last service",
      "Next by 31 Jan 2027 · 244 days remaining"
    ]);
    // An equal reading is a known 0 km driven.
    expect(dueDetailLines(evaluate(20_000, "2026-06-01"))[0]).toBe(
      "Next at 26,000 km · 6,000 km remaining"
    );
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
    expect(
      lastPerformedText({
        source: "baseline",
        eventId: null,
        date: null,
        dateLatest: null,
        km: 9_000,
        kmApproximate: false
      })
    ).toBe("9,000 km · user-entered baseline");
    expect(
      lastPerformedText({
        source: "event",
        eventId: "e",
        date: "2026-01-31",
        dateLatest: null,
        km: 20_000,
        kmApproximate: false
      })
    ).toBe("31 Jan 2026 at 20,000 km · service event");
  });

  it("picks the one line that decides the status (guest page, M11b follow-up)", () => {
    // Both remaining: time is further through its interval (4 of 12 months vs 1,000 of 6,000 km).
    expect(primaryDueLine(evaluate(21_000, "2026-06-01"))).toBe(
      "Next by 31 Jan 2027 · 244 days remaining"
    );
    // Distance approaching beats time ok.
    expect(primaryDueLine(evaluate(25_500, "2026-06-01"))).toBe(
      "Next at 26,000 km · 500 km remaining"
    );
    // Time overdue beats distance remaining.
    expect(primaryDueLine(evaluate(22_000, "2027-02-10"))).toBe(
      "Next by 31 Jan 2027 · 10 days overdue"
    );
    // Both overdue: the larger elapsed fraction (km 200 % vs time ≈ 103 %).
    expect(primaryDueLine(evaluate(32_000, "2027-02-10"))).toBe(
      "Next at 26,000 km · 6,000 km overdue"
    );
    // One known dimension decides; with none known the first line stays.
    expect(primaryDueLine(evaluate(19_500, "2026-06-01"))).toBe(
      "Next by 31 Jan 2027 · 244 days remaining"
    );
    const unknown = evaluateDueStatus({
      schedule: { intervalKm: 6_000, intervalMonths: null, baselineOn: null, baselineKm: null },
      performed: [],
      currentKm: 10_000,
      today: "2026-06-01"
    });
    expect(primaryDueLine(unknown)).toBe(dueDetailLines(unknown)[0]);
  });

  it("shortens the last-performed line for the guest page", () => {
    expect(lastPerformedShortText(null)).toBe("Last: never recorded");
    expect(
      lastPerformedShortText({
        source: "event",
        eventId: "e",
        date: "2025-09-23",
        dateLatest: null,
        km: 68_500,
        kmApproximate: true
      })
    ).toBe("Last: 23 Sept 2025 · ≈68,500 km");
    expect(
      lastPerformedShortText({
        source: "baseline",
        eventId: null,
        date: null,
        dateLatest: null,
        km: 9_000,
        kmApproximate: false
      })
    ).toBe("Last: 9,000 km · user-entered baseline");
  });

  it("reports recorded costs with unknown counts and never claims ownership totals", () => {
    const line = recordedCostsLine({
      recordedCents: 25_000,
      knownCount: 2,
      approximateCount: 0,
      unknownCount: 1
    });
    expect(line).toBe("Recorded costs: €250.00 across 2 entries · 1 entry with unknown amount");
    expect(line).not.toMatch(/ownership/i);
    // A known amount of zero is a real recorded sum and keeps "€0.00".
    expect(
      recordedCostsLine({
        recordedCents: 0,
        knownCount: 1,
        approximateCount: 0,
        unknownCount: 0
      })
    ).toBe("Recorded costs: €0.00 across 1 entry");
    expect(
      recordedCostsLine({
        recordedCents: 0,
        knownCount: 1,
        approximateCount: 0,
        unknownCount: 2
      })
    ).toBe("Recorded costs: €0.00 across 1 entry · 2 entries with unknown amount");
  });

  it("never shows €0.00 when no entry in the view has a known amount", () => {
    const onlyUnknown = recordedCostsLine({
      recordedCents: 0,
      knownCount: 0,
      approximateCount: 0,
      unknownCount: 1
    });
    expect(onlyUnknown).toBe("No recorded amounts · 1 entry with unknown amount");
    expect(onlyUnknown).not.toContain("€");
    expect(
      recordedCostsLine({
        recordedCents: 0,
        knownCount: 0,
        approximateCount: 0,
        unknownCount: 3
      })
    ).toBe("No recorded amounts · 3 entries with unknown amount");
    expect(
      recordedCostsLine({
        recordedCents: 0,
        knownCount: 0,
        approximateCount: 0,
        unknownCount: 0
      })
    ).toBe("No recorded amounts");
  });

  it("counts active History filters for the phone Filters toggle", () => {
    const none = { type: "all", category: null, from: null, to: null } as const;
    expect(activeHistoryFilterCount(none)).toBe(0);
    expect(historyFiltersLabel(0)).toBe("Filters");
    expect(activeHistoryFilterCount({ ...none, type: "expenses", category: "insurance" })).toBe(2);
    expect(historyFiltersLabel(2)).toBe("Filters (2)");
    expect(
      activeHistoryFilterCount({
        type: "events",
        category: "repairs",
        from: "2026-01-01",
        to: "2026-02-01"
      })
    ).toBe(4);
    expect(activeHistoryFilterCount({ ...none, from: "2026-01-01" })).toBe(1);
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

describe("M5c precision presentation", () => {
  it("formats exact days, whole months, whole years and ranges", () => {
    expect(formatDateRange("2024-11-06", null)).toBe("6 Nov 2024");
    expect(formatDateRange("2024-11-06", "2024-11-06")).toBe("6 Nov 2024");
    expect(formatDateRange("2024-12-01", "2024-12-31")).toBe("Dec 2024");
    // February in leap and common years.
    expect(formatDateRange("2024-02-01", "2024-02-29")).toBe("Feb 2024");
    expect(formatDateRange("2025-02-01", "2025-02-28")).toBe("Feb 2025");
    expect(formatDateRange("2025-01-01", "2025-12-31")).toBe("2025");
    expect(formatDateRange("2023-01-01", "2024-12-31")).toBe("2023–2024");
    expect(formatDateRange("2025-03-01", "2025-05-31")).toBe("Mar–May 2025");
    expect(formatDateRange("2024-12-01", "2025-02-28")).toBe("Dec 2024–Feb 2025");
    expect(formatDateRange("2025-03-10", "2025-03-20")).toBe("10–20 Mar 2025");
    expect(formatDateRange("2025-03-28", "2025-04-03")).toBe("28 Mar–3 Apr 2025");
    expect(formatDateRange("2024-12-28", "2025-01-03")).toBe("28 Dec 2024–3 Jan 2025");
    // Not a whole month: starts on the 1st but ends early, or ends on the last day only.
    expect(formatDateRange("2025-03-01", "2025-03-30")).toBe("1–30 Mar 2025");
    expect(formatDateRange("2025-03-02", "2025-03-31")).toBe("2–31 Mar 2025");
  });

  it("marks approximate odometer readings and amounts with ≈", () => {
    expect(formatKmWithPrecision(61_500, "approximate")).toBe("≈61,500 km");
    expect(formatKmWithPrecision(61_500, "exact")).toBe("61,500 km");
    expect(formatEuroCentsWithPrecision(104_000, "approximate")).toBe("≈€1,040.00");
    expect(formatEuroCentsWithPrecision(104_000, "exact")).toBe("€1,040.00");
    expect(formatEuroCentsWithPrecision(null, "exact")).toBe("Amount unknown");
  });

  it("prefixes the recorded sum with ≈ and counts approximate amounts", () => {
    expect(
      recordedCostsLine({
        recordedCents: 125_000,
        knownCount: 6,
        approximateCount: 2,
        unknownCount: 0
      })
    ).toBe("Recorded costs: ≈€1,250.00 across 6 entries · 2 approximate");
    expect(
      recordedCostsLine({
        recordedCents: 125_000,
        knownCount: 6,
        approximateCount: 1,
        unknownCount: 2
      })
    ).toBe(
      "Recorded costs: ≈€1,250.00 across 6 entries · 1 approximate · 2 entries with unknown amount"
    );
    // The unknown-amount wording is unchanged.
    expect(
      recordedCostsLine({ recordedCents: 0, knownCount: 0, approximateCount: 0, unknownCount: 1 })
    ).toBe("No recorded amounts · 1 entry with unknown amount");
  });

  it("names the collapsed previous-owner section", () => {
    expect(previousOwnersHeading(11)).toBe("Previous owners · 11 known jobs");
    expect(previousOwnersHeading(1)).toBe("Previous owners · 1 known job");
  });

  it("marks last performed and next due with ≈ for approximate anchors", () => {
    expect(
      lastPerformedText({
        source: "event",
        eventId: "e",
        date: "2024-12-01",
        dateLatest: "2024-12-31",
        km: 61_500,
        kmApproximate: true
      })
    ).toBe("≈Dec 2024 at ≈61,500 km · service event");
    const evaluation = evaluateDueStatus({
      schedule: { intervalKm: 10_000, intervalMonths: 12, baselineOn: null, baselineKm: null },
      performed: [
        {
          scheduleId: "s",
          performed: true,
          eventId: "e",
          occurredOn: "2025-12-01",
          occurredOnLatest: "2025-12-31",
          odometerKm: 40_000,
          odometerPrecision: "approximate"
        }
      ],
      currentKm: 45_000,
      today: "2026-06-01"
    });
    expect(dueDetailLines(evaluation)).toEqual([
      "Next at ≈50,000 km · ≈5,000 km remaining",
      "Next by ≈1 Dec 2026 · ≈183 days remaining"
    ]);
    // Exact anchors keep the unchanged wording.
    expect(dueDetailLines(evaluate(21_000, "2026-06-01"))[0]).toBe(
      "Next at 26,000 km · 5,000 km remaining"
    );
  });
});

describe("Maintenance odometer line (M12c)", () => {
  const now = new Date("2026-12-26T12:00:00Z");
  it("names the reading, its source and its age in one short line", () => {
    const line = maintenanceOdometerLine(
      { km: 84555, provenance: "bmw", measuredAt: new Date("2026-12-26T11:26:00Z") },
      now
    );
    expect(line.text).toBe("Based on 84,555 km · BMW, 34 min ago");
    expect(line.stamp?.exact).toBe("26 Dec 2026, 13:26");
    expect(
      maintenanceOdometerLine(
        { km: 64000, provenance: "manual", measuredAt: new Date("2026-01-10T10:00:00Z") },
        now
      ).text
    ).toBe("Based on 64,000 km · Manual, 10 Jan 2026");
  });

  it("states an unknown distance status without a reading", () => {
    expect(maintenanceOdometerLine(null, now)).toEqual({
      text: "No odometer reading yet, so distance status is unknown.",
      stamp: null
    });
  });
});
