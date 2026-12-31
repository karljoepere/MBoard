import { describe, expect, it } from "vitest";

import {
  NEAREST_READING_WINDOW_DAYS,
  TIRE_TYPES,
  earliestDay,
  formatSpacer,
  formatTireSize,
  formatTireSizeWithMarking,
  formatWheelSpec,
  isValidTireMarking,
  latestDay,
  nearestKnownReading,
  nearestReadingUsePrecision,
  periodFieldsError,
  periodPlacementError,
  periodsOverlap,
  rimDiameterMismatches,
  switchWheels,
  tireSetDistance,
  tireSetName,
  tireSetStatus,
  tireTypeLabel,
  wheelSetName,
  type KnownReading,
  type PeriodBoundary,
  type PeriodCandidate,
  type TireUsagePeriodRecord
} from "./tires";

// All values are synthetic examples invented for these tests.

const exact = (on: string, km: number | null = null): PeriodBoundary => ({
  on,
  precision: "exact",
  km,
  kmPrecision: km === null ? null : "exact"
});
const about = (on: string, km: number): PeriodBoundary => ({
  on,
  precision: "exact",
  km,
  kmPrecision: "approximate"
});
const month = (on: string, km: number | null = null): PeriodBoundary => ({
  on,
  precision: "month",
  km,
  kmPrecision: km === null ? null : "exact"
});

let periodCounter = 0;
function period(start: PeriodBoundary, end: PeriodBoundary | null): TireUsagePeriodRecord {
  periodCounter += 1;
  return {
    id: `p${periodCounter}`,
    ownerId: "o",
    vehicleId: "v",
    tireSetId: "t",
    wheelSetId: "w",
    start,
    end,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z")
  };
}

describe("tire types", () => {
  it("labels every type and distinguishes the two winter types", () => {
    expect(TIRE_TYPES.map((entry) => tireTypeLabel(entry.key))).toEqual([
      "Summer",
      "Winter – friction",
      "Winter – studded",
      "All-season",
      "Track",
      "Other"
    ]);
  });

  it("derives the set status from the open period and the archive", () => {
    const open = { tireSetId: "a" };
    expect(tireSetStatus({ id: "a", archivedAt: null }, open)).toBe("on_car");
    expect(tireSetStatus({ id: "b", archivedAt: null }, open)).toBe("stored");
    expect(tireSetStatus({ id: "b", archivedAt: null }, null)).toBe("stored");
    expect(tireSetStatus({ id: "c", archivedAt: new Date() }, null)).toBe("archived");
  });
});

describe("names, sizes and specs", () => {
  it("names wheels from brand and model, whichever is set", () => {
    expect(wheelSetName({ brand: "Apex", model: "VS-5" })).toBe("Apex VS-5");
    expect(wheelSetName({ brand: null, model: "VS-5" })).toBe("VS-5");
    expect(wheelSetName({ brand: "Apex", model: null })).toBe("Apex");
    expect(tireSetName({ brand: "Synthetic", model: "Grip 2" })).toBe("Synthetic Grip 2");
  });

  it("formats tire sizes with and without the marking", () => {
    const size = { widthMm: 255, aspectRatio: 35, rimDiameterIn: 18, marking: "94Y" };
    expect(formatTireSize(size)).toBe("255/35 R18");
    expect(formatTireSizeWithMarking(size)).toBe("255/35 R18 94Y");
    expect(formatTireSizeWithMarking({ ...size, marking: null })).toBe("255/35 R18");
    expect(formatTireSize({ ...size, rimDiameterIn: 16.5 })).toBe("255/35 R16.5");
  });

  it("formats wheel specs omitting unknown parts", () => {
    expect(formatWheelSpec({ diameterIn: 18, widthIn: 9.5, offsetMm: 35 })).toBe("18×9.5 ET35");
    expect(formatWheelSpec({ diameterIn: 18, widthIn: null, offsetMm: 35 })).toBe("18 in ET35");
    expect(formatWheelSpec({ diameterIn: null, widthIn: 9, offsetMm: null })).toBe("9 in wide");
    expect(formatWheelSpec({ diameterIn: null, widthIn: null, offsetMm: -5 })).toBe("ET-5");
    expect(formatWheelSpec({ diameterIn: null, widthIn: null, offsetMm: null })).toBeNull();
  });

  it("shows a zero spacer as None", () => {
    expect(formatSpacer(0)).toBe("None");
    expect(formatSpacer(12)).toBe("12 mm");
  });

  it("validates short load/speed markings", () => {
    for (const marking of ["94V", "92Y XL", "(94Y)", "101/99Y"])
      expect(isValidTireMarking(marking)).toBe(true);
    for (const marking of [" 94V", "94V ", "", "94V;drop", "A".repeat(17), "94V\n"])
      expect(isValidTireMarking(marking)).toBe(false);
  });

  it("warns per axle when the tire rim differs from the wheels' known diameter", () => {
    const tires = {
      front: { widthMm: 245, aspectRatio: 40, rimDiameterIn: 18, marking: null },
      rear: { widthMm: 265, aspectRatio: 35, rimDiameterIn: 18, marking: null }
    };
    const wheels = {
      front: { diameterIn: 18, widthIn: 9, offsetMm: 30 },
      rear: { diameterIn: 19, widthIn: 10, offsetMm: 40 }
    };
    expect(rimDiameterMismatches(tires, wheels)).toEqual(["rear"]);
    expect(rimDiameterMismatches(tires, null)).toEqual([]);
    expect(
      rimDiameterMismatches(tires, {
        ...wheels,
        rear: { diameterIn: null, widthIn: 10, offsetMm: null }
      })
    ).toEqual([]);
  });
});

describe("the wheels a switch uses (M12i)", () => {
  it("keeps a set on its own wheels, whatever is on the car", () => {
    const own = { wheelSetId: "own" };
    expect(switchWheels(own, { wheelSetId: "car" })).toEqual({
      wheelSetId: "own",
      carWheels: false
    });
    expect(switchWheels(own, null)).toEqual({ wheelSetId: "own", carWheels: false });
  });

  it("puts a set without wheels onto the ones on the car, and nowhere without a car set", () => {
    expect(switchWheels({ wheelSetId: null }, { wheelSetId: "car" })).toEqual({
      wheelSetId: "car",
      carWheels: true
    });
    expect(switchWheels({ wheelSetId: null }, null)).toBeNull();
  });
});

describe("period boundaries and placement", () => {
  it("expands a month to its first and last day (leap years included)", () => {
    expect(earliestDay("2028-02-01", "month")).toBe("2028-02-01");
    expect(latestDay("2028-02-01", "month")).toBe("2028-02-29");
    expect(latestDay("2027-02-01", "month")).toBe("2027-02-28");
    expect(latestDay("2026-03-14", "exact")).toBe("2026-03-14");
  });

  it("lets a closed period's end equal the next start, and rejects definite overlaps", () => {
    const a = { start: exact("2025-04-01"), end: exact("2025-10-15") };
    expect(periodsOverlap(a, { start: exact("2025-10-15"), end: null })).toBe(false);
    expect(periodsOverlap(a, { start: exact("2025-10-14"), end: null })).toBe(true);
    expect(periodsOverlap(a, { start: exact("2025-01-01"), end: exact("2025-04-01") })).toBe(false);
    expect(periodsOverlap(a, { start: exact("2025-05-01"), end: exact("2025-06-01") })).toBe(true);
  });

  it("compares month-precision dates by their earliest and latest day", () => {
    // Both in October: the end may be on the 10th and the start on the 10th as well.
    const monthEnd = { start: month("2025-04-01"), end: month("2025-10-01") };
    expect(periodsOverlap(monthEnd, { start: month("2025-10-01"), end: null })).toBe(false);
    // An exact start in October before the month ends is still possible.
    expect(periodsOverlap(monthEnd, { start: exact("2025-10-20"), end: null })).toBe(false);
    // A start in September cannot follow an end that is in October at the earliest.
    expect(periodsOverlap(monthEnd, { start: exact("2025-09-30"), end: null })).toBe(true);
    // Two open periods always overlap.
    expect(
      periodsOverlap(
        { start: exact("2025-01-01"), end: null },
        { start: exact("2026-01-01"), end: null }
      )
    ).toBe(true);
  });

  it("validates one period's own fields", () => {
    const today = "2026-06-15";
    expect(
      periodFieldsError(
        { start: exact("2026-01-01", 10_000), end: exact("2026-03-01", 12_000) },
        today
      )
    ).toBeNull();
    expect(periodFieldsError({ start: exact("2026-03-01"), end: exact("2026-01-01") }, today)).toBe(
      "invalid_date_range"
    );
    expect(
      periodFieldsError(
        { start: exact("2026-01-01", 12_000), end: exact("2026-03-01", 11_000) },
        today
      )
    ).toBe("invalid_km_range");
    expect(periodFieldsError({ start: exact("2026-07-01"), end: null }, today)).toBe("future_date");
    // The current month at month precision starts in the past and is allowed.
    expect(periodFieldsError({ start: month("2026-06-01"), end: null }, today)).toBeNull();
    expect(periodFieldsError({ start: month("2026-06-15"), end: null }, today)).toBe(
      "invalid_date"
    );
    expect(
      periodFieldsError(
        { start: { on: "2026-01-01", precision: "exact", km: 5, kmPrecision: null }, end: null },
        today
      )
    ).toBe("invalid_precision");
    // A month-precision end in the start's month is possible even after an exact start.
    expect(
      periodFieldsError({ start: exact("2026-03-14"), end: month("2026-03-01") }, today)
    ).toBeNull();
  });

  it("rejects overlaps and a km chronology that runs backwards between periods", () => {
    const today = "2026-06-15";
    const others: PeriodCandidate[] = [
      { start: exact("2025-04-01", 10_000), end: exact("2025-10-15", 14_000) },
      { start: exact("2025-10-15", 14_000), end: null }
    ];
    expect(
      periodPlacementError(
        { start: exact("2024-04-01", 5_000), end: exact("2024-10-01", 8_000) },
        others,
        today
      )
    ).toBeNull();
    expect(
      periodPlacementError({ start: exact("2025-06-01"), end: exact("2025-07-01") }, others, today)
    ).toBe("period_overlap");
    // An earlier period may not end above the next period's start km.
    expect(
      periodPlacementError(
        { start: exact("2024-04-01", 5_000), end: exact("2024-10-01", 11_000) },
        others,
        today
      )
    ).toBe("km_chronology");
    // Unknown km never conflicts.
    expect(
      periodPlacementError({ start: exact("2024-04-01"), end: exact("2024-10-01") }, others, today)
    ).toBeNull();
  });
});

describe("same-day swaps", () => {
  it("orders a closed same-day period before the new open period (regression)", () => {
    const today = "2026-12-01";
    // Mounted today at ≈64,500 km and switched again today at 65,200 km.
    const closed = { start: about("2026-12-01", 64_500), end: exact("2026-12-01", 65_200) };
    expect(periodPlacementError(closed, [], today)).toBeNull();
    expect(
      periodPlacementError({ start: exact("2026-12-01", 65_200), end: null }, [closed], today)
    ).toBeNull();
    // A genuinely lower km after the same-day closed period still runs backwards.
    expect(
      periodPlacementError({ start: exact("2026-12-01", 65_000), end: null }, [closed], today)
    ).toBe("km_chronology");
  });
});

describe("distance on a tire set", () => {
  const none = null;

  it("is exact when everything is known and exact", () => {
    const result = tireSetDistance({
      distanceBefore: { kind: "exact", km: 3_000 },
      periods: [period(exact("2025-04-01", 10_000), exact("2025-10-01", 15_420))],
      latestReading: none
    });
    expect(result.distance).toEqual({ state: "exact", km: 8_420 });
    expect(result.trackedKm).toBe(5_420);
    expect(result.periods[0]).toMatchObject({ km: 5_420, approximate: false, note: null });
  });

  it("is zero km for new tires that were never mounted (a known value, not unknown)", () => {
    expect(
      tireSetDistance({ distanceBefore: { kind: "new", km: 0 }, periods: [], latestReading: none })
        .distance
    ).toEqual({ state: "exact", km: 0 });
  });

  it("adds the open period up to the latest canonical reading", () => {
    const result = tireSetDistance({
      distanceBefore: { kind: "new", km: 0 },
      periods: [period(exact("2026-04-10", 20_000), null)],
      latestReading: { km: 21_140, localDate: "2026-05-02" }
    });
    expect(result.distance).toEqual({ state: "exact", km: 1_140 });
  });

  it("propagates an approximate part to the total", () => {
    const fromBefore = tireSetDistance({
      distanceBefore: { kind: "approximate", km: 7_000 },
      periods: [period(exact("2025-04-01", 10_000), exact("2025-10-01", 15_640))],
      latestReading: none
    });
    expect(fromBefore.distance).toEqual({ state: "approximate", km: 12_640 });
    const fromPeriod = tireSetDistance({
      distanceBefore: { kind: "new", km: 0 },
      periods: [period(about("2025-04-01", 10_000), exact("2025-10-01", 11_000))],
      latestReading: none
    });
    expect(fromPeriod.distance).toEqual({ state: "approximate", km: 1_000 });
    expect(fromPeriod.periods[0]?.approximate).toBe(true);
  });

  it("is a lower bound when earlier use is unknown but tracked distance is known", () => {
    const result = tireSetDistance({
      distanceBefore: { kind: "unknown", km: null },
      periods: [period(exact("2025-04-01", 10_000), exact("2025-05-01", 11_240))],
      latestReading: none
    });
    expect(result.distance).toEqual({ state: "lower_bound", km: 1_240, approximate: false });
  });

  it("is a lower bound when one period's km is unknown, marking approximate parts", () => {
    const result = tireSetDistance({
      distanceBefore: { kind: "new", km: 0 },
      periods: [
        period(about("2024-04-01", 1_000), exact("2024-10-01", 2_000)),
        period(exact("2025-04-01"), exact("2025-10-01", 9_000))
      ],
      latestReading: none
    });
    expect(result.distance).toEqual({ state: "lower_bound", km: 1_000, approximate: true });
    expect(result.periods[1]).toMatchObject({ km: null, note: "unknown_km" });
  });

  it("is a lower bound when only the distance before tracking is known", () => {
    expect(
      tireSetDistance({
        distanceBefore: { kind: "exact", km: 5_000 },
        periods: [period(exact("2025-04-01"), null)],
        latestReading: { km: 9_000, localDate: "2025-05-01" }
      }).distance
    ).toEqual({ state: "lower_bound", km: 5_000, approximate: false });
  });

  it("is unknown when nothing is known, never zero", () => {
    expect(
      tireSetDistance({
        distanceBefore: { kind: "unknown", km: null },
        periods: [],
        latestReading: none
      }).distance
    ).toEqual({ state: "unknown" });
    expect(
      tireSetDistance({
        distanceBefore: { kind: "new", km: 0 },
        periods: [period(exact("2025-04-01"), exact("2025-10-01"))],
        latestReading: none
      }).distance
    ).toEqual({ state: "unknown" });
  });

  it("counts an open period without a newer reading as 0 and notes it", () => {
    const result = tireSetDistance({
      distanceBefore: { kind: "exact", km: 2_000 },
      periods: [period(exact("2026-05-10", 30_000), null)],
      latestReading: { km: 29_990, localDate: "2026-05-09" }
    });
    expect(result.distance).toEqual({ state: "exact", km: 2_000 });
    expect(result.periods[0]).toMatchObject({ km: 0, note: "no_reading_since_swap" });
    expect(result.conflict).toBe(false);
    expect(
      tireSetDistance({
        distanceBefore: { kind: "new", km: 0 },
        periods: [period(exact("2026-05-10", 30_000), null)],
        latestReading: null
      }).periods[0]?.note
    ).toBe("no_reading_since_swap");
  });

  it("excludes a conflicting reading below the open start km and reports the conflict", () => {
    const result = tireSetDistance({
      distanceBefore: { kind: "new", km: 0 },
      periods: [
        period(exact("2025-04-01", 10_000), exact("2025-10-01", 11_500)),
        period(exact("2026-04-01", 20_000), null)
      ],
      latestReading: { km: 19_000, localDate: "2026-04-20" }
    });
    expect(result.conflict).toBe(true);
    expect(result.periods[1]).toMatchObject({ km: null, note: "reading_conflict" });
    expect(result.distance).toEqual({ state: "lower_bound", km: 1_500, approximate: false });
  });

  it("treats a reading on the swap day as after the swap", () => {
    expect(
      tireSetDistance({
        distanceBefore: { kind: "new", km: 0 },
        periods: [period(exact("2026-04-01", 20_000), null)],
        latestReading: { km: 20_000, localDate: "2026-04-01" }
      }).distance
    ).toEqual({ state: "exact", km: 0 });
  });
});

describe("nearest known reading", () => {
  const odometer = (
    date: string,
    km: number,
    provenance: "manual" | "bmw" = "manual"
  ): KnownReading => ({
    km,
    precision: "exact",
    date,
    dateExact: true,
    source: { kind: "odometer", provenance }
  });
  const service = (
    date: string,
    km: number,
    approximate = false,
    dateExact = true
  ): KnownReading => ({
    km,
    precision: approximate ? "approximate" : "exact",
    date,
    dateExact,
    source: { kind: "service", performer: "Synthetic Garage" }
  });

  it("picks the closest reading by date within the window", () => {
    const readings = [
      odometer("2025-01-01", 10_000),
      odometer("2025-09-20", 18_000),
      service("2025-10-10", 18_400)
    ];
    expect(nearestKnownReading("2025-09-25", readings)?.km).toBe(18_000);
    expect(nearestKnownReading("2025-10-08", readings)?.km).toBe(18_400);
  });

  it("ignores readings more than 60 days away", () => {
    expect(NEAREST_READING_WINDOW_DAYS).toBe(60);
    const readings = [odometer("2025-01-01", 10_000)];
    expect(nearestKnownReading("2025-03-02", readings)?.km).toBe(10_000);
    expect(nearestKnownReading("2025-03-03", readings)).toBeNull();
    expect(nearestKnownReading("2024-11-01", readings)).toBeNull();
  });

  it("breaks ties: exact first, then odometer over service, then later date, then higher km", () => {
    expect(
      nearestKnownReading("2025-05-10", [
        service("2025-05-05", 5_000, true),
        odometer("2025-05-15", 5_200)
      ])?.km
    ).toBe(5_200);
    expect(
      nearestKnownReading("2025-05-10", [
        service("2025-05-05", 5_000),
        odometer("2025-05-15", 5_200)
      ])?.km
    ).toBe(5_200);
    expect(
      nearestKnownReading("2025-05-10", [
        odometer("2025-05-05", 5_000),
        odometer("2025-05-15", 5_200)
      ])?.km
    ).toBe(5_200);
    expect(
      nearestKnownReading("2025-05-10", [
        odometer("2025-05-10", 5_000),
        odometer("2025-05-10", 5_050)
      ])?.km
    ).toBe(5_050);
  });

  it("uses Exactly only for an exact reading on the same date", () => {
    expect(nearestReadingUsePrecision(odometer("2025-05-10", 5_000), "2025-05-10")).toBe("exact");
    expect(nearestReadingUsePrecision(odometer("2025-05-09", 5_000), "2025-05-10")).toBe(
      "approximate"
    );
    expect(nearestReadingUsePrecision(service("2025-05-10", 5_000, true), "2025-05-10")).toBe(
      "approximate"
    );
    expect(
      nearestReadingUsePrecision(service("2025-05-10", 5_000, false, false), "2025-05-10")
    ).toBe("approximate");
  });
});
