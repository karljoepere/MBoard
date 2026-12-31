import { describe, expect, it } from "vitest";

import {
  EXPENSE_CATEGORIES,
  addCalendarMonths,
  buildHistory,
  compareActionItems,
  compareDueUrgency,
  coverageLabel,
  isDateRange,
  isValidDateRange,
  isValidSourceReference,
  lastPerformedDateApproximate,
  lastPerformedKmApproximate,
  sourceLine,
  daysBetween,
  evaluateDueStatus,
  expenseCategoryChoices,
  historyCategoryChoices,
  lastPerformed,
  localCalendarDate,
  performedWorkForSchedule,
  selectOpenActionItems,
  selectOverviewMaintenance,
  sortActionItems,
  summarizeRecordedCosts,
  type ActionItemRecord,
  type DueEvaluation,
  type ExpenseRecord,
  type ScheduleIntervals,
  type ScheduleStatusView,
  type ScheduleWorkItem,
  type ServiceEventRecord
} from "./maintenance";

// All values below are synthetic examples invented for these tests.
const schedule = (overrides: Partial<ScheduleIntervals> = {}): ScheduleIntervals => ({
  intervalKm: null,
  intervalMonths: null,
  baselineOn: null,
  baselineKm: null,
  ...overrides
});

const work = (overrides: Partial<ScheduleWorkItem> = {}): ScheduleWorkItem => ({
  scheduleId: "s1",
  performed: true,
  eventId: "e1",
  occurredOn: "2026-03-01",
  occurredOnLatest: null,
  odometerKm: 30_000,
  odometerPrecision: "exact",
  ...overrides
});

describe("calendar date helpers", () => {
  it("adds calendar months with end-of-month clamping and leap years", () => {
    expect(addCalendarMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addCalendarMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addCalendarMonths("2028-02-29", 12)).toBe("2029-02-28");
    expect(addCalendarMonths("2026-08-31", 1)).toBe("2026-09-30");
    expect(addCalendarMonths("2026-11-15", 3)).toBe("2027-02-15");
    expect(addCalendarMonths("2026-05-10", 24)).toBe("2028-05-10");
    expect(() => addCalendarMonths("2026-02-30", 1)).toThrow(RangeError);
  });

  it("counts whole days across leap days and DST changes", () => {
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysBetween("2026-10-26", "2026-10-24")).toBe(-2);
  });

  it("derives the Europe/Tallinn local date across both 2026 DST transitions", () => {
    // Spring forward on 29 March 2026: UTC+2 until 01:00 UTC, then UTC+3.
    expect(localCalendarDate(new Date("2026-03-28T21:59:59Z"))).toBe("2026-03-28");
    expect(localCalendarDate(new Date("2026-03-28T22:00:00Z"))).toBe("2026-03-29");
    expect(localCalendarDate(new Date("2026-03-29T20:59:59Z"))).toBe("2026-03-29");
    expect(localCalendarDate(new Date("2026-03-29T21:00:00Z"))).toBe("2026-03-30");
    // Fall back on 25 October 2026: UTC+3 until 01:00 UTC, then UTC+2.
    expect(localCalendarDate(new Date("2026-10-24T20:59:59Z"))).toBe("2026-10-24");
    expect(localCalendarDate(new Date("2026-10-24T21:00:00Z"))).toBe("2026-10-25");
    expect(localCalendarDate(new Date("2026-10-25T21:59:59Z"))).toBe("2026-10-25");
    expect(localCalendarDate(new Date("2026-10-25T22:00:00Z"))).toBe("2026-10-26");
  });
});

describe("due status", () => {
  it("evaluates a km-only schedule against the canonical odometer", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 7_000 }),
      performed: [work({ odometerKm: 30_000 })],
      currentKm: 33_500,
      today: "2026-06-01"
    });
    expect(result.status).toBe("ok");
    expect(result.partial).toBe(false);
    expect(result.distance).toEqual({
      state: "known",
      level: "ok",
      nextDueKm: 37_000,
      remainingKm: 3_500,
      elapsedFraction: 0.5
    });
    expect(result.time).toEqual({ state: "not_configured" });
    expect(result.progress).toEqual({ raw: 0.5, display: 0.5 });
  });

  it("evaluates a months-only schedule with calendar months", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalMonths: 18 }),
      performed: [work({ occurredOn: "2025-01-31" })],
      currentKm: null,
      today: "2026-06-01"
    });
    expect(result.time).toMatchObject({ state: "known", nextDueOn: "2026-07-31", level: "ok" });
    expect(result.distance).toEqual({ state: "not_configured" });
    expect(result.status).toBe("ok");
    expect(result.partial).toBe(false);
  });

  it("uses the earliest threshold when both dimensions are configured", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 9_000, intervalMonths: 10 }),
      performed: [work({ occurredOn: "2026-01-10", odometerKm: 12_000 })],
      currentKm: 21_400,
      today: "2026-04-01"
    });
    expect(result.distance).toMatchObject({ level: "overdue", remainingKm: -400 });
    expect(result.time).toMatchObject({ level: "ok", nextDueOn: "2026-11-10" });
    expect(result.status).toBe("overdue");
  });

  it("is due exactly at a threshold and approaching within 1,000 km or 30 days", () => {
    const at = (currentKm: number) =>
      evaluateDueStatus({
        schedule: schedule({ intervalKm: 5_000 }),
        performed: [work({ odometerKm: 10_000 })],
        currentKm,
        today: "2026-06-01"
      });
    expect(at(15_000).status).toBe("due");
    expect(at(14_000).status).toBe("approaching");
    expect(at(13_999).status).toBe("ok");
    expect(at(15_001).status).toBe("overdue");

    const onDay = (today: string) =>
      evaluateDueStatus({
        schedule: schedule({ intervalMonths: 6 }),
        performed: [work({ occurredOn: "2026-01-15" })],
        currentKm: null,
        today
      });
    expect(onDay("2026-07-15").status).toBe("due");
    expect(onDay("2026-06-15").status).toBe("approaching");
    expect(onDay("2026-06-14").status).toBe("ok");
    expect(onDay("2026-07-16")).toMatchObject({
      status: "overdue",
      time: { remainingDays: -1 }
    });
  });

  it("clamps the displayed progress but keeps the raw overdue amount", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 2_000 }),
      performed: [work({ odometerKm: 1_000 })],
      currentKm: 6_000,
      today: "2026-06-01"
    });
    expect(result.progress).toEqual({ raw: 2.5, display: 1 });
    expect(result.distance).toMatchObject({ remainingKm: -3_000 });
  });

  it("reports unknown without a baseline for any configured dimension", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000, intervalMonths: 12 }),
      performed: [],
      currentKm: 40_000,
      today: "2026-06-01"
    });
    expect(result).toMatchObject({
      status: "unknown",
      partial: false,
      lastPerformed: null,
      progress: null,
      distance: { state: "unknown", reason: "no_baseline" },
      time: { state: "unknown", reason: "no_baseline" }
    });
  });

  it("reports the known dimension as partial when the other is unknown", () => {
    const kmOnlyBaseline = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000, intervalMonths: 12, baselineKm: 20_000 }),
      performed: [],
      currentKm: 21_000,
      today: "2026-06-01"
    });
    expect(kmOnlyBaseline).toMatchObject({
      status: "ok",
      partial: true,
      lastPerformed: { source: "baseline", date: null, km: 20_000 },
      time: { state: "unknown", reason: "no_baseline" }
    });
  });

  it("lets a known overdue dimension dominate an unknown one", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000, intervalMonths: 12, baselineOn: "2024-01-01" }),
      performed: [],
      currentKm: 50_000,
      today: "2026-06-01"
    });
    expect(result).toMatchObject({
      status: "overdue",
      partial: true,
      distance: { state: "unknown", reason: "no_baseline" },
      time: { state: "known", level: "overdue", nextDueOn: "2025-01-01" }
    });
  });

  it("treats an unknown current odometer as an unknown distance dimension", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000 }),
      performed: [work({ odometerKm: 8_000 })],
      currentKm: null,
      today: "2026-06-01"
    });
    expect(result).toMatchObject({
      status: "unknown",
      distance: { state: "unknown", reason: "no_current_odometer", nextDueKm: 13_000 }
    });
  });

  it("treats an odometer lower than the last-performed km as an unknown distance", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000 }),
      performed: [work({ odometerKm: 30_000 })],
      currentKm: 29_400,
      today: "2026-06-01"
    });
    expect(result).toEqual({
      status: "unknown",
      partial: false,
      lastPerformed: {
        source: "event",
        eventId: "e1",
        date: "2026-03-01",
        dateLatest: null,
        km: 30_000,
        kmApproximate: false
      },
      distance: {
        state: "unknown",
        reason: "odometer_older_than_last_service",
        nextDueKm: 35_000
      },
      time: { state: "not_configured" },
      progress: null
    });
  });

  it("applies the stale-odometer rule to a km baseline as well", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000, baselineKm: 12_000 }),
      performed: [],
      currentKm: 11_999,
      today: "2026-06-01"
    });
    expect(result.distance).toEqual({
      state: "unknown",
      reason: "odometer_older_than_last_service",
      nextDueKm: 17_000
    });
    expect(result.status).toBe("unknown");
  });

  it("treats a current odometer equal to the last-performed km as a known 0 km driven", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000 }),
      performed: [work({ odometerKm: 30_000 })],
      currentKm: 30_000,
      today: "2026-06-01"
    });
    expect(result).toMatchObject({
      status: "ok",
      partial: false,
      distance: {
        state: "known",
        level: "ok",
        nextDueKm: 35_000,
        remainingKm: 5_000,
        elapsedFraction: 0
      },
      progress: { raw: 0, display: 0 }
    });
  });

  it("keeps the time dimension unaffected by a stale odometer, and a known overdue dominates", () => {
    const overdue = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000, intervalMonths: 12 }),
      performed: [work({ occurredOn: "2025-01-15", odometerKm: 30_000 })],
      currentKm: 29_000,
      today: "2026-06-01"
    });
    expect(overdue).toMatchObject({
      status: "overdue",
      partial: true,
      distance: {
        state: "unknown",
        reason: "odometer_older_than_last_service",
        nextDueKm: 35_000
      },
      time: { state: "known", level: "overdue", nextDueOn: "2026-01-15", remainingDays: -137 }
    });
    const okTime = evaluateDueStatus({
      schedule: schedule({ intervalKm: 5_000, intervalMonths: 12 }),
      performed: [work({ occurredOn: "2026-03-01", odometerKm: 30_000 })],
      currentKm: 29_000,
      today: "2026-06-01"
    });
    expect(okTime).toMatchObject({
      status: "ok",
      partial: true,
      distance: { state: "unknown", reason: "odometer_older_than_last_service" },
      time: { state: "known", level: "ok", nextDueOn: "2027-03-01", remainingDays: 273 }
    });
    // Progress comes from the known time dimension only; the stale km never contributes.
    expect(okTime.progress?.raw).toBeCloseTo(92 / 365, 6);
  });

  it("evaluates end-of-month and leap-year due dates", () => {
    const result = evaluateDueStatus({
      schedule: schedule({ intervalMonths: 1 }),
      performed: [work({ occurredOn: "2028-01-31" })],
      currentKm: null,
      today: "2028-02-29"
    });
    expect(result.time).toMatchObject({ nextDueOn: "2028-02-29", remainingDays: 0, level: "due" });
  });

  it("uses Tallinn local dates at DST boundaries when deciding the calendar status", () => {
    const status = (instant: string) =>
      evaluateDueStatus({
        schedule: schedule({ intervalMonths: 1 }),
        performed: [work({ occurredOn: "2026-09-25" })],
        currentKm: null,
        today: localCalendarDate(new Date(instant))
      }).status;
    // 25 October 2026 starts at 2026-10-24T21:00Z in Tallinn (still UTC+3 at that moment).
    expect(status("2026-10-24T20:59:59Z")).toBe("approaching");
    expect(status("2026-10-24T21:00:00Z")).toBe("due");
    expect(status("2026-10-25T22:00:00Z")).toBe("overdue");
  });
});

describe("last performed", () => {
  it("prefers a later event over the manual baseline", () => {
    const anchor = lastPerformed({ baselineOn: "2025-02-01", baselineKm: 10_000 }, [
      work({ eventId: "e9", occurredOn: "2026-02-01", odometerKm: 17_000 })
    ]);
    expect(anchor).toEqual({
      source: "event",
      eventId: "e9",
      date: "2026-02-01",
      dateLatest: null,
      km: 17_000,
      kmApproximate: false
    });
  });

  it("keeps a newer baseline over an older event", () => {
    expect(
      lastPerformed({ baselineOn: "2026-04-01", baselineKm: 22_000 }, [
        work({ occurredOn: "2025-12-01", odometerKm: 18_000 })
      ])
    ).toMatchObject({ source: "baseline", date: "2026-04-01" });
  });

  it("orders events by date and then km", () => {
    const anchor = lastPerformed({ baselineOn: null, baselineKm: null }, [
      work({ eventId: "a", occurredOn: "2026-05-01", odometerKm: 25_000 }),
      work({ eventId: "b", occurredOn: "2026-05-01", odometerKm: 25_400 }),
      work({ eventId: "c", occurredOn: "2026-04-30", odometerKm: 26_000 })
    ]);
    expect(anchor).toMatchObject({ eventId: "b" });
  });

  it("compares a date-less baseline with the newest event by km", () => {
    const events = [work({ occurredOn: "2026-01-01", odometerKm: 14_000 })];
    expect(lastPerformed({ baselineOn: null, baselineKm: 15_000 }, events)).toMatchObject({
      source: "baseline"
    });
    expect(lastPerformed({ baselineOn: null, baselineKm: 13_000 }, events)).toMatchObject({
      source: "event"
    });
  });

  it("falls back to the previous event, then to the baseline, when the newest is deleted", () => {
    const baseline = { baselineOn: "2025-01-01", baselineKm: 5_000 };
    const older = work({ eventId: "older", occurredOn: "2025-08-01", odometerKm: 9_000 });
    const newest = work({ eventId: "newest", occurredOn: "2026-02-01", odometerKm: 14_000 });
    expect(lastPerformed(baseline, [older, newest])).toMatchObject({ eventId: "newest" });
    expect(lastPerformed(baseline, [older])).toMatchObject({ eventId: "older" });
    expect(lastPerformed(baseline, [])).toMatchObject({ source: "baseline", km: 5_000 });
  });

  it("ignores unperformed and unlinked work items", () => {
    const items = [
      work({ eventId: "skipped", performed: false, occurredOn: "2026-05-01" }),
      work({ eventId: "other", scheduleId: "s2", occurredOn: "2026-05-02" }),
      work({ eventId: "free", scheduleId: null, occurredOn: "2026-05-03" }),
      work({ eventId: "real", occurredOn: "2026-01-01" })
    ];
    const performed = performedWorkForSchedule("s1", items);
    expect(performed.map((item) => item.eventId)).toEqual(["real"]);
    expect(lastPerformed({ baselineOn: null, baselineKm: null }, performed)).toMatchObject({
      eventId: "real"
    });
  });
});

describe("urgency sort", () => {
  const view = (name: string, evaluation: Partial<DueEvaluation>) => ({
    name,
    evaluation: {
      status: "ok",
      partial: false,
      lastPerformed: null,
      distance: { state: "not_configured" },
      time: { state: "not_configured" },
      progress: null,
      ...evaluation
    } as DueEvaluation
  });

  it("orders overdue, due, approaching, unknown, ok, then by elapsed fraction", () => {
    const sorted = [
      view("ok-low", { status: "ok", progress: { raw: 0.2, display: 0.2 } }),
      view("unknown", { status: "unknown" }),
      view("approaching", { status: "approaching", progress: { raw: 0.9, display: 0.9 } }),
      view("overdue-small", { status: "overdue", progress: { raw: 1.1, display: 1 } }),
      view("ok-high", { status: "ok", progress: { raw: 0.7, display: 0.7 } }),
      view("due", { status: "due", progress: { raw: 1, display: 1 } }),
      view("overdue-large", { status: "overdue", progress: { raw: 1.8, display: 1 } })
    ].sort(compareDueUrgency);
    expect(sorted.map(({ name }) => name)).toEqual([
      "overdue-large",
      "overdue-small",
      "due",
      "approaching",
      "unknown",
      "ok-high",
      "ok-low"
    ]);
  });
});

const expense = (overrides: Partial<ExpenseRecord> = {}): ExpenseRecord => ({
  id: "x1",
  ownerId: "o",
  vehicleId: "v",
  occurredOn: "2026-04-01",
  occurredOnLatest: null,
  category: "maintenance",
  amountCents: 1_000,
  amountPrecision: "exact",
  description: null,
  eventId: null,
  tireSetId: null,
  modificationId: null,
  source: "app",
  sourceReference: null,
  createdAt: new Date("2026-04-01T10:00:00Z"),
  updatedAt: new Date("2026-04-01T10:00:00Z"),
  ...overrides
});

const serviceEvent = (overrides: Partial<ServiceEventRecord> = {}): ServiceEventRecord => ({
  id: "e1",
  ownerId: "o",
  vehicleId: "v",
  ownershipScope: "owner",
  occurredOn: "2026-04-02",
  occurredOnLatest: null,
  odometerKm: null,
  odometerPrecision: null,
  performer: null,
  notes: null,
  coverage: "none",
  source: "app",
  sourceReference: null,
  createdAt: new Date("2026-04-02T10:00:00Z"),
  updatedAt: new Date("2026-04-02T10:00:00Z"),
  workItems: [],
  expenses: [],
  ...overrides
});

describe("recorded costs", () => {
  it("sums known amounts and counts unknown amounts separately, never as zero", () => {
    expect(
      summarizeRecordedCosts([{ amountCents: 12_345 }, { amountCents: null }, { amountCents: 0 }])
    ).toEqual({ recordedCents: 12_345, knownCount: 2, approximateCount: 0, unknownCount: 1 });
    expect(summarizeRecordedCosts([])).toEqual({
      recordedCents: 0,
      knownCount: 0,
      approximateCount: 0,
      unknownCount: 0
    });
  });
});

describe("history timeline", () => {
  const linked = expense({ id: "linked", eventId: "e1", category: "repairs", amountCents: 9_900 });
  const events = [
    serviceEvent({ id: "e1", occurredOn: "2026-04-02", expenses: [linked] }),
    serviceEvent({ id: "e2", occurredOn: "2026-02-10", expenses: [] })
  ];
  const standalone = [
    expense({ id: "s1", occurredOn: "2026-03-05", category: "insurance", amountCents: 40_000 }),
    expense({ id: "s2", occurredOn: "2026-05-01", category: "detailing", amountCents: null })
  ];

  it("lists events and standalone expenses newest first and counts each payment once", () => {
    const view = buildHistory({
      events,
      standaloneExpenses: [...standalone, linked],
      filter: { type: "all", category: null, from: null, to: null }
    });
    expect(view.entries.map((entry) => entry.key)).toEqual([
      "expense:s2",
      "event:e1",
      "expense:s1",
      "event:e2"
    ]);
    expect(view.costs).toEqual({
      recordedCents: 49_900,
      knownCount: 2,
      approximateCount: 0,
      unknownCount: 1
    });
  });

  it("filters by type, category and date range", () => {
    expect(
      buildHistory({
        events,
        standaloneExpenses: standalone,
        filter: { type: "events", category: null, from: null, to: null }
      }).entries.map((entry) => entry.key)
    ).toEqual(["event:e1", "event:e2"]);
    const repairs = buildHistory({
      events,
      standaloneExpenses: standalone,
      filter: { type: "all", category: "repairs", from: null, to: null }
    });
    expect(repairs.entries.map((entry) => entry.key)).toEqual(["event:e1"]);
    expect(repairs.costs.recordedCents).toBe(9_900);
    const ranged = buildHistory({
      events,
      standaloneExpenses: standalone,
      filter: { type: "all", category: null, from: "2026-03-01", to: "2026-04-30" }
    });
    expect(ranged.entries.map((entry) => entry.key)).toEqual(["event:e1", "expense:s1"]);
    expect(ranged.costs).toEqual({
      recordedCents: 49_900,
      knownCount: 2,
      approximateCount: 0,
      unknownCount: 0
    });
  });
});

describe("Overview section selection", () => {
  const status = (name: string, value: DueEvaluation["status"]): ScheduleStatusView =>
    ({ name, evaluation: { status: value }, schedule: { id: name } }) as ScheduleStatusView;

  it("offers setup when there are no active schedules", () => {
    expect(selectOverviewMaintenance([])).toEqual({ kind: "setup" });
  });

  it("shows the most urgent schedule and up to two more non-OK schedules", () => {
    const section = selectOverviewMaintenance([
      status("a", "overdue"),
      status("b", "approaching"),
      status("c", "unknown"),
      status("d", "due"),
      status("e", "ok")
    ]);
    expect(section).toMatchObject({ kind: "schedules", next: [{ name: "a" }] });
    if (section.kind === "schedules")
      expect(section.attention.map(({ name }) => name)).toEqual(["b", "c"]);
  });

  /** A schedule with its real evaluation, on 1 Jan 2026 at 50,000 km. */
  const withRemaining = (
    name: string,
    left: { km?: number; days?: number },
    used: { km?: number; days?: number } = {}
  ): ScheduleStatusView => {
    const level = (remaining: number, soon: number) => (remaining <= soon ? "approaching" : "ok");
    const share = (remaining: number, done: number) => done / (done + remaining);
    const distance: DueEvaluation["distance"] =
      left.km === undefined
        ? { state: "not_configured" }
        : {
            state: "known",
            level: level(left.km, 1_000),
            nextDueKm: 50_000 + left.km,
            remainingKm: left.km,
            elapsedFraction: share(left.km, used.km ?? 1_000)
          };
    const time: DueEvaluation["time"] =
      left.days === undefined
        ? { state: "not_configured" }
        : {
            state: "known",
            level: level(left.days, 30),
            nextDueOn: "2027-01-01",
            remainingDays: left.days,
            elapsedFraction: share(left.days, used.days ?? 10)
          };
    const known = [distance, time].flatMap((part) => (part.state === "known" ? [part] : []));
    const raw = Math.max(...known.map((part) => part.elapsedFraction));
    return {
      name,
      schedule: { id: name },
      evaluation: {
        status: known.some((part) => part.level === "approaching") ? "approaching" : "ok",
        partial: false,
        lastPerformed: null,
        distance,
        time,
        progress: { raw, display: raw }
      }
    } as ScheduleStatusView;
  };
  /** The names on the card, for schedules in the Maintenance page's own order. */
  const nextService = (...views: ScheduleStatusView[]) => {
    const section = selectOverviewMaintenance([...views].sort(compareDueUrgency));
    if (section.kind !== "schedules") throw new Error("Expected schedules.");
    return {
      next: section.next.map(({ name }) => name),
      attention: section.attention.map(({ name }) => name)
    };
  };

  it("all OK: shows the nearest schedule, not the one with the largest used share", () => {
    const cabinFilter = withRemaining(
      "Cabin filter",
      { km: 17_000, days: 370 },
      { km: 13_000, days: 360 }
    );
    const engineOil = withRemaining(
      "Engine oil",
      { km: 6_000, days: 250 },
      { km: 1_000, days: 115 }
    );
    expect(compareDueUrgency(cabinFilter, engineOil)).toBeLessThan(0);
    expect(nextService(cabinFilter, engineOil)).toEqual({ next: ["Engine oil"], attention: [] });
  });

  it("all OK: shows two schedules when distance and time name different ones", () => {
    const brakeFluid = withRemaining("Brake fluid", { days: 90 }, { days: 640 });
    const engineOil = withRemaining("Engine oil", { km: 4_000, days: 200 }, { km: 3_000 });
    const sparkPlugs = withRemaining("Spark plugs", { km: 30_000 }, { km: 60_000 });
    // In the page's order: the used shares are 0.88, 0.67 and 0.43.
    expect(nextService(engineOil, sparkPlugs, brakeFluid)).toEqual({
      next: ["Brake fluid", "Engine oil"],
      attention: []
    });
    const wornOil = withRemaining("Engine oil", { km: 4_000, days: 200 }, { km: 96_000 });
    expect(nextService(wornOil, sparkPlugs, brakeFluid).next).toEqual([
      "Engine oil",
      "Brake fluid"
    ]);
  });

  it("all OK: uses distance alone or time alone when only one is known", () => {
    expect(
      nextService(
        withRemaining("a", { km: 9_000 }, { km: 90_000 }),
        withRemaining("b", { km: 5_000 })
      ).next
    ).toEqual(["b"]);
    expect(
      nextService(
        withRemaining("a", { days: 300 }, { days: 900 }),
        withRemaining("b", { days: 60 })
      ).next
    ).toEqual(["b"]);
  });

  it("all OK: a tie goes to the larger used share, then to the name", () => {
    const little = withRemaining("a", { km: 5_000 }, { km: 1_000 });
    const much = withRemaining("b", { km: 5_000 }, { km: 9_000 });
    expect(nextService(little, much).next).toEqual(["b"]);
    const same = withRemaining("c", { km: 5_000 }, { km: 9_000 });
    expect(nextService(same, much).next).toEqual(["b"]);
    // The same for days.
    expect(
      nextService(
        withRemaining("a", { days: 60 }, { days: 10 }),
        withRemaining("b", { days: 60 }, { days: 90 })
      ).next
    ).toEqual(["b"]);
  });

  it("keeps the most urgent schedule and up to two more when any schedule isn't OK", () => {
    const cabinFilter = withRemaining("Cabin filter", { km: 17_000 }, { km: 90_000 });
    const engineOil = withRemaining("Engine oil", { km: 6_000 });
    const approaching = withRemaining("Coolant", { days: 20 });
    expect(nextService(cabinFilter, engineOil, approaching)).toEqual({
      next: ["Coolant"],
      attention: []
    });
    // A schedule without a baseline is unknown: today's behaviour, with the first one shown.
    const unknown = status("Gearbox oil", "unknown");
    const [first, ...rest] = [cabinFilter, engineOil, approaching, unknown].sort(compareDueUrgency);
    expect(nextService(cabinFilter, engineOil, approaching, unknown)).toEqual({
      next: [first?.name],
      attention: rest.filter((view) => view.evaluation.status !== "ok").map(({ name }) => name)
    });
  });

  it("selects the top three open action items by priority and deadline", () => {
    const item = (id: string, overrides: Partial<ActionItemRecord>) =>
      ({
        id,
        status: "open",
        priority: "medium",
        deadlineOn: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        ...overrides
      }) as ActionItemRecord;
    const selected = selectOpenActionItems([
      item("done", { priority: "high", status: "completed" }),
      item("low", { priority: "low", deadlineOn: "2026-01-02" }),
      item("medium-late", { deadlineOn: "2026-09-01" }),
      item("medium-none", {}),
      item("medium-soon", { deadlineOn: "2026-02-01", status: "in_progress" }),
      item("high", { priority: "high" })
    ]);
    expect(selected.map(({ id }) => id)).toEqual(["high", "medium-soon", "medium-late"]);
  });
});

describe("Maintenance action-item order (M5d)", () => {
  const item = (id: string, overrides: Partial<ActionItemRecord>) =>
    ({
      id,
      status: "open",
      priority: "medium",
      deadlineOn: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      ...overrides
    }) as ActionItemRecord;

  it("sorts by priority, then the nearest deadline (none last), then newest first", () => {
    const sorted = sortActionItems([
      item("low-soon", { priority: "low", deadlineOn: "2026-01-02" }),
      item("medium-none-old", { createdAt: new Date("2026-01-01T00:00:00Z") }),
      item("medium-late", { deadlineOn: "2026-09-01" }),
      item("medium-none-new", { createdAt: new Date("2026-03-01T00:00:00Z") }),
      item("high-none", { priority: "high" }),
      item("medium-soon", { deadlineOn: "2026-02-01" }),
      item("high-soon", { priority: "high", deadlineOn: "2026-05-01" }),
      item("medium-late-new", {
        deadlineOn: "2026-09-01",
        createdAt: new Date("2026-02-01T00:00:00Z")
      })
    ]);
    expect(sorted.map(({ id }) => id)).toEqual([
      "high-soon",
      "high-none",
      "medium-soon",
      "medium-late-new",
      "medium-late",
      "medium-none-new",
      "medium-none-old",
      "low-soon"
    ]);
  });

  it("keeps completed items in the same order and does not mutate the input", () => {
    const input = [
      item("a", { status: "completed", priority: "low" }),
      item("b", { status: "completed", priority: "high" })
    ];
    expect(sortActionItems(input).map(({ id }) => id)).toEqual(["b", "a"]);
    expect(input.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(
      compareActionItems(input[1] as ActionItemRecord, input[0] as ActionItemRecord)
    ).toBeLessThan(0);
  });
});

describe("M5c provenance, precision and previous-owner rules", () => {
  it("validates date ranges and recognises a range of more than one day", () => {
    expect(isValidDateRange("2025-12-01", null)).toBe(true);
    expect(isValidDateRange("2025-12-01", "2025-12-01")).toBe(true);
    expect(isValidDateRange("2025-12-01", "2025-12-31")).toBe(true);
    expect(isValidDateRange("2025-12-01", "2025-11-30")).toBe(false);
    expect(isValidDateRange("2025-02-30", null)).toBe(false);
    expect(isValidDateRange("2025-12-01", "2025-13-01")).toBe(false);
    expect(isDateRange("2025-12-01", null)).toBe(false);
    expect(isDateRange("2025-12-01", "2025-12-01")).toBe(false);
    expect(isDateRange("2025-12-01", "2025-12-02")).toBe(true);
  });

  it("labels sources and coverage and validates source references like the database", () => {
    expect(sourceLine("invoice", "Synthetic invoice 1001")).toBe(
      "Source: Invoice · Synthetic invoice 1001"
    );
    expect(sourceLine("bmw_service_report", null)).toBe("Source: BMW service report");
    expect(sourceLine("bank_record", null)).toBe("Source: Bank record");
    expect(sourceLine("owner_record", null)).toBe("Source: Owner's record");
    expect(sourceLine("app", null)).toBe("Source: Entered in MBoard");
    expect(coverageLabel("warranty")).toBe("Covered by warranty");
    expect(coverageLabel("insurance")).toBe("Covered by insurance");
    expect(coverageLabel("none")).toBeNull();
    expect(isValidSourceReference("Synthetic invoice 1001")).toBe(true);
    expect(isValidSourceReference("x".repeat(120))).toBe(true);
    expect(isValidSourceReference("x".repeat(121))).toBe(false);
    expect(isValidSourceReference(" padded")).toBe(false);
    expect(isValidSourceReference("")).toBe(false);
    expect(isValidSourceReference("tab\there")).toBe(false);
  });

  it("uses the earliest date of a range for due status and flags approximate anchors", () => {
    const performed = [
      work({
        occurredOn: "2025-12-01",
        occurredOnLatest: "2025-12-31",
        odometerKm: 40_000,
        odometerPrecision: "approximate"
      })
    ];
    const result = evaluateDueStatus({
      schedule: schedule({ intervalKm: 10_000, intervalMonths: 12 }),
      performed,
      currentKm: 45_000,
      today: "2026-06-01"
    });
    expect(result.lastPerformed).toEqual({
      source: "event",
      eventId: "e1",
      date: "2025-12-01",
      dateLatest: "2025-12-31",
      km: 40_000,
      kmApproximate: true
    });
    expect(result.time).toMatchObject({ state: "known", nextDueOn: "2026-12-01" });
    expect(result.distance).toMatchObject({ state: "known", nextDueKm: 50_000 });
    expect(lastPerformedDateApproximate(result.lastPerformed)).toBe(true);
    expect(lastPerformedKmApproximate(result.lastPerformed)).toBe(true);
    const exact = evaluateDueStatus({
      schedule: schedule({ intervalKm: 10_000 }),
      performed: [work({ odometerKm: 40_000 })],
      currentKm: 45_000,
      today: "2026-06-01"
    });
    expect(lastPerformedDateApproximate(exact.lastPerformed)).toBe(false);
    expect(lastPerformedKmApproximate(exact.lastPerformed)).toBe(false);
    // A baseline is never approximate.
    const baseline = lastPerformed({ baselineOn: "2025-01-01", baselineKm: 10_000 }, []);
    expect(lastPerformedDateApproximate(baseline)).toBe(false);
    expect(lastPerformedKmApproximate(baseline)).toBe(false);
  });

  it("counts approximate amounts in recorded costs and reports how many", () => {
    expect(
      summarizeRecordedCosts([
        { amountCents: 1_000, amountPrecision: "approximate" },
        { amountCents: 2_000, amountPrecision: "exact" },
        { amountCents: null, amountPrecision: "exact" }
      ])
    ).toEqual({ recordedCents: 3_000, knownCount: 2, approximateCount: 1, unknownCount: 1 });
  });

  it("keeps previous-owner events out of the timeline, filters and costs", () => {
    const previousOlder = serviceEvent({
      id: "p1",
      ownershipScope: "previous_owner",
      occurredOn: "2020-01-01",
      odometerKm: 10_000,
      odometerPrecision: "exact"
    });
    const previousNewer = serviceEvent({
      id: "p2",
      ownershipScope: "previous_owner",
      occurredOn: "2021-01-01"
    });
    const owner = serviceEvent({
      id: "o1",
      occurredOn: "2026-01-01",
      expenses: [expense({ id: "x1", eventId: "o1", amountCents: 5_000 })]
    });
    const view = buildHistory({
      events: [previousOlder, owner, previousNewer],
      standaloneExpenses: [],
      filter: { type: "events", category: null, from: "2019-01-01", to: null }
    });
    expect(view.entries.map((entry) => entry.key)).toEqual(["event:o1"]);
    expect(view.previousOwnerEvents.map((event) => event.id)).toEqual(["p2", "p1"]);
    expect(view.costs).toEqual({
      recordedCents: 5_000,
      knownCount: 1,
      approximateCount: 0,
      unknownCount: 0
    });
    // Filters never hide them: a filter that excludes every owner entry keeps the section.
    const filtered = buildHistory({
      events: [previousOlder, owner],
      standaloneExpenses: [],
      filter: { type: "expenses", category: "fuel", from: null, to: null }
    });
    expect(filtered.entries).toEqual([]);
    expect(filtered.previousOwnerEvents).toHaveLength(1);
  });
});

describe("expense category choices (M7 follow-up)", () => {
  const keys = (choices: readonly { key: string }[]) => choices.map((choice) => choice.key);

  it("never offers Fuel for a new expense or another category, but keeps it when editing one", () => {
    expect(keys(expenseCategoryChoices(null))).not.toContain("fuel");
    expect(keys(expenseCategoryChoices("maintenance"))).not.toContain("fuel");
    expect(keys(expenseCategoryChoices(null))).toHaveLength(EXPENSE_CATEGORIES.length - 1);
    expect(keys(expenseCategoryChoices("fuel"))).toEqual(keys(EXPENSE_CATEGORIES));
  });

  it("lists Fuel in History only with standalone fuel expenses or as the active filter", () => {
    expect(keys(historyCategoryChoices(false, null))).not.toContain("fuel");
    expect(keys(historyCategoryChoices(false, "repairs"))).not.toContain("fuel");
    expect(keys(historyCategoryChoices(true, null))).toContain("fuel");
    expect(keys(historyCategoryChoices(false, "fuel"))).toContain("fuel");
  });
});
