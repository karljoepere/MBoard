import { describe, expect, it } from "vitest";

import {
  acceptableAfterCorrection,
  exceedsDailyLimit,
  fitsChronology,
  odometerIsOld,
  odometerJump,
  odometerJumpOnDay,
  odometerNeighbours,
  type OdometerPoint
} from "./odometer";
import { RECORD_CHANGED_MESSAGE, recordChanged } from "./record-version";

// Synthetic values only.
const at = (day: string, km: number): OdometerPoint => ({
  km,
  measuredAt: new Date(`${day}T10:00:00Z`)
});
const last = at("2026-12-01", 84_100);
const jump = (reading: OdometerPoint, accepted = [last]) =>
  odometerJump(reading, odometerNeighbours(accepted, reading.measuredAt));

describe("chronology", () => {
  it("allows only what lies between the accepted readings around it", () => {
    const accepted = [at("2026-12-10", 85_000), last];
    const fits = (day: string, km: number) =>
      fitsChronology(km, odometerNeighbours(accepted, at(day, km).measuredAt));
    expect(fits("2026-12-05", 84_500)).toBe(true);
    expect(fits("2026-12-05", 84_099)).toBe(false);
    expect(fits("2026-12-05", 85_001)).toBe(false);
    // The same moment: only the same value.
    expect(fits("2026-12-01", 84_100)).toBe(true);
    expect(fits("2026-12-01", 84_200)).toBe(false);
    expect(fitsChronology(5, odometerNeighbours([], last.measuredAt))).toBe(true);
  });
});

describe("the question about a jump", () => {
  it("asks above 5,000 km, however long ago the last reading is", () => {
    expect(jump(at("2027-06-01", 89_100))).toBeNull();
    expect(jump(at("2027-06-01", 89_101))).toEqual({
      differenceKm: 5_001,
      lastKm: 84_100,
      lastMeasuredAt: last.measuredAt
    });
  });

  it("asks above 1,000 km for each day; less than a day counts as one", () => {
    const soon = { km: 85_100, measuredAt: new Date("2026-12-01T12:00:00Z") };
    expect(jump(soon)).toBeNull();
    expect(jump({ ...soon, km: 85_101 })?.differenceKm).toBe(1_001);
    expect(jump(at("2026-12-04", 87_100))).toBeNull();
    expect(jump(at("2026-12-04", 87_101))?.differenceKm).toBe(3_001);
  });

  it("asks about the typing error of the review", () => {
    expect(jump(at("2026-12-02", 842_100))?.differenceKm).toBe(758_000);
  });

  it("has nothing to ask about a first, lower or older reading", () => {
    expect(jump(at("2026-12-02", 900_000), [])).toBeNull();
    expect(jump(at("2026-12-02", 100))).toBeNull();
    expect(jump(at("2026-11-01", 900_000))).toBeNull();
  });

  it("compares records with a day only against the newest accepted reading up to that day", () => {
    const readings = [
      { ...last, reviewStatus: "accepted" },
      { ...at("2026-12-03", 841_500), reviewStatus: "rejected" },
      { ...at("2026-12-04", 700_000), reviewStatus: "needs_review" }
    ];
    expect(odometerJumpOnDay("2026-12-10", 84_900, readings)).toBeNull();
    expect(odometerJumpOnDay("2026-12-10", 849_000, readings)?.lastKm).toBe(84_100);
    expect(odometerJumpOnDay("2026-12-01", 85_100, readings)).toBeNull();
    expect(odometerJumpOnDay("2026-12-01", 85_101, readings)?.differenceKm).toBe(1_001);
    // A later accepted reading bounds it already.
    expect(odometerJumpOnDay("2026-11-30", 849_000, readings)).toBeNull();
    expect(odometerJumpOnDay("2026-12-10", 849_000, [])).toBeNull();
  });
});

describe("the rule for BMW values", () => {
  it("has the daily limit only, so a value after a long gap is still accepted", () => {
    const exceeds = (reading: OdometerPoint) =>
      exceedsDailyLimit(reading, odometerNeighbours([last], reading.measuredAt));
    expect(exceeds(at("2026-12-02", 841_500))).toBe(true);
    expect(exceeds(at("2026-12-02", 84_200))).toBe(false);
    expect(exceeds(at("2027-03-01", 94_000))).toBe(false);
  });
});

describe("after a correction", () => {
  it("accepts the readings that fit, oldest first (the numbers of the review)", () => {
    const setAside = [at("2026-12-04", 84_350), at("2026-12-03", 84_200)];
    expect(acceptableAfterCorrection([last], setAside).map(({ km }) => km)).toEqual([
      84_200, 84_350
    ]);
  });

  it("keeps a second wrong one aside", () => {
    const setAside = [
      at("2026-12-03", 84_200),
      at("2026-12-04", 842_000),
      at("2026-12-05", 84_300)
    ];
    expect(acceptableAfterCorrection([last], setAside).map(({ km }) => km)).toEqual([
      84_200, 84_300
    ]);
    expect(acceptableAfterCorrection([last], [at("2026-12-03", 80_000)])).toEqual([]);
  });
});

describe("an old reading (M12i)", () => {
  // 1 July 2026, 00:30 in Tallinn; still 30 June in UTC.
  const now = new Date("2026-06-30T21:30:00Z");

  it("is old from the 31st Tallinn day", () => {
    expect(odometerIsOld(new Date("2026-06-01T09:00:00Z"), now)).toBe(false);
    expect(odometerIsOld(new Date("2026-05-31T09:00:00Z"), now)).toBe(true);
    expect(odometerIsOld(now, now)).toBe(false);
  });

  it("counts days in Tallinn, not hours or UTC days", () => {
    // 23:59 on 31 May and 00:00 on 1 June in Tallinn.
    expect(odometerIsOld(new Date("2026-05-31T20:59:00Z"), now)).toBe(true);
    expect(odometerIsOld(new Date("2026-05-31T21:00:00Z"), now)).toBe(false);
  });

  it("isn't said without a reading", () => {
    expect(odometerIsOld(null, now)).toBe(false);
  });
});

describe("the version of a record", () => {
  it("differs only when another one was saved, and isn't checked without an expected one", () => {
    const current = { updatedAt: new Date("2026-12-30T10:00:00.123Z") };
    expect(recordChanged(current, new Date("2026-12-30T10:00:00.123Z"))).toBe(false);
    expect(recordChanged(current, new Date("2026-12-30T10:00:00.122Z"))).toBe(true);
    expect(recordChanged(current, undefined)).toBe(false);
    expect(RECORD_CHANGED_MESSAGE).toBe("This record was changed elsewhere. Reload it.");
  });
});
