import { describe, expect, it } from "vitest";

import {
  decodeRefuelCursor,
  encodeRefuelCursor,
  filterRefuelsByYear,
  formatPricePerLitre,
  fuelStationName,
  isValidRefuelLitres,
  isValidRefuelTotal,
  isValidStationLocation,
  litresToCentilitres,
  monthlyChartMeaningful,
  monthAxis,
  monthlySpending,
  normalizeStationLocation,
  paginateRefuels,
  priceChartMeaningful,
  pricePerLitreMilli,
  pricePoints,
  refuelExpenseDescription,
  refuelGradeOptions,
  refuelListVersion,
  refuelMonth,
  refuelPriceMilli,
  refuelYear,
  refuelYears,
  stationChips,
  stationLocationKey,
  summarizeRefuels,
  topStations,
  zonedDateTimeInputValue,
  zonedDateTimeToInstant,
  type FuelStationUsage,
  type RefuelRecord
} from "./fuel";

// Synthetic values only.

let sequence = 0;
function refuel(overrides: Partial<RefuelRecord> = {}): RefuelRecord {
  sequence += 1;
  const id = `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
  return {
    id,
    ownerId: "owner",
    vehicleId: "vehicle",
    stationId: "station-a",
    refuelledAt: new Date("2026-05-10T09:00:00Z"),
    grade: "98",
    litres: 40,
    totalCents: 7000,
    expenseId: `expense-${sequence}`,
    createdAt: new Date("2026-05-10T09:00:00Z"),
    updatedAt: new Date("2026-05-10T09:00:00Z"),
    ...overrides
  };
}

function usage(id: string, refuelCount: number, last: string | null): FuelStationUsage {
  return {
    station: {
      id,
      ownerId: "owner",
      chain: "neste",
      location: `Place ${id}`,
      createdAt: new Date(0),
      updatedAt: new Date(0)
    },
    refuelCount,
    lastRefuelledAt: last === null ? null : new Date(last)
  };
}

describe("price per litre", () => {
  it("derives thousandths of a euro from cents per centilitre and rounds half up", () => {
    expect(pricePerLitreMilli(8108, 4532)).toBe(1789); // 1.78905…
    expect(pricePerLitreMilli(3579, 2000)).toBe(1790); // exactly 1.7895
    expect(pricePerLitreMilli(3578, 2000)).toBe(1789); // exactly 1.789
    expect(pricePerLitreMilli(100, 0)).toBeNull();
    expect(refuelPriceMilli({ litres: 45.32, totalCents: 8108 })).toBe(1789);
  });

  it("formats three decimals", () => {
    expect(formatPricePerLitre(1789)).toBe("€1.789/L");
    expect(formatPricePerLitre(1005)).toBe("€1.005/L");
    expect(formatPricePerLitre(2000)).toBe("€2.000/L");
    expect(formatPricePerLitre(950)).toBe("€0.950/L");
  });

  it("weights the average by litres instead of averaging the prices", () => {
    // 10 L at €2.000/L and 40 L at €1.500/L: €80 for 50 L is €1.600/L (a mean of prices: 1.750).
    const summary = summarizeRefuels([
      { litres: 10, totalCents: 2000 },
      { litres: 40, totalCents: 6000 }
    ]);
    expect(summary).toEqual({ totalCents: 8000, centilitres: 5000, count: 2, averageMilli: 1600 });
    expect(summarizeRefuels([])).toEqual({
      totalCents: 0,
      centilitres: 0,
      count: 0,
      averageMilli: null
    });
  });
});

describe("litres and totals", () => {
  it("accepts more than 0 and at most 200 litres with at most two decimals", () => {
    expect(litresToCentilitres(45.32)).toBe(4532);
    expect(litresToCentilitres(0.1 + 0.2)).toBe(30);
    expect(litresToCentilitres(45.325)).toBeNull();
    expect(isValidRefuelLitres(0.01)).toBe(true);
    expect(isValidRefuelLitres(200)).toBe(true);
    for (const value of [0, -1, 200.01, 45.325, Number.NaN, Number.POSITIVE_INFINITY])
      expect(isValidRefuelLitres(value)).toBe(false);
  });

  it("accepts whole cents from 1 to €1,000", () => {
    expect(isValidRefuelTotal(1)).toBe(true);
    expect(isValidRefuelTotal(100_000)).toBe(true);
    for (const value of [0, -5, 100_001, 12.5]) expect(isValidRefuelTotal(value)).toBe(false);
  });
});

describe("grade options per fuel type", () => {
  it("offers 98 and 95 for gasoline and hybrid, defaulting to the preferred grade or 98", () => {
    expect(refuelGradeOptions("gasoline", null)).toEqual({
      supported: true,
      grades: ["98", "95"],
      defaultGrade: "98"
    });
    expect(refuelGradeOptions("gasoline", "95")).toMatchObject({ defaultGrade: "95" });
    expect(refuelGradeOptions("hybrid", "Super 95 E10")).toMatchObject({
      supported: true,
      grades: ["98", "95"],
      defaultGrade: "95"
    });
    expect(refuelGradeOptions("gasoline", "98")).toMatchObject({ defaultGrade: "98" });
    expect(refuelGradeOptions("gasoline", "1950")).toMatchObject({ defaultGrade: "98" });
  });

  it("offers Diesel for diesel vehicles", () => {
    expect(refuelGradeOptions("diesel", "98")).toEqual({
      supported: true,
      grades: ["diesel"],
      defaultGrade: "diesel"
    });
  });

  it("offers no refuels for electric, other or unset fuel types, with the reason", () => {
    for (const fuelType of ["electric", "other", null] as const) {
      const options = refuelGradeOptions(fuelType, null);
      expect(options.supported).toBe(false);
      if (!options.supported) expect(options.reason.length).toBeGreaterThan(10);
    }
    const unset = refuelGradeOptions(null, null);
    expect(!unset.supported && unset.reason).toContain("Settings");
  });
});

describe("stations", () => {
  it("normalizes whitespace and compares locations case-insensitively", () => {
    expect(normalizeStationLocation("  Kvissentali   tee ")).toBe("Kvissentali tee");
    expect(stationLocationKey(" KVISSENTALI  Tee")).toBe(stationLocationKey("kvissentali tee"));
    expect(isValidStationLocation("  Tartu  ")).toBe(true);
    expect(isValidStationLocation("   ")).toBe(false);
    expect(isValidStationLocation("x".repeat(61))).toBe(false);
    expect(isValidStationLocation(`  ${"x".repeat(60)}  `)).toBe(true);
    expect(isValidStationLocation("Tartu\u0007")).toBe(false);
  });

  it("names a station by chain and location, an Other station by its location", () => {
    expect(fuelStationName({ chain: "circle_k", location: "Kvissentali" })).toBe(
      "Circle K Kvissentali"
    );
    expect(fuelStationName({ chain: "other", location: "Synthetic Fuel Tartu" })).toBe(
      "Synthetic Fuel Tartu"
    );
    expect(
      refuelExpenseDescription({ chain: "circle_k", location: "Kvissentali" }, "98", 45.32)
    ).toBe("Circle K Kvissentali, 98, 45.32 L");
    expect(refuelExpenseDescription({ chain: "neste", location: "Riia" }, "diesel", 50)).toBe(
      "Neste Riia, Diesel, 50.00 L"
    );
  });

  it("orders chips by refuel count, then the most recent refuel, at most four", () => {
    const chips = stationChips([
      usage("unused", 0, null),
      usage("old-two", 2, "2026-01-01T10:00:00Z"),
      usage("new-two", 2, "2026-03-01T10:00:00Z"),
      usage("five", 5, "2025-01-01T10:00:00Z"),
      usage("one-a", 1, "2026-02-01T10:00:00Z"),
      usage("one-b", 1, "2026-04-01T10:00:00Z")
    ]);
    expect(chips.map((station) => station.id)).toEqual(["five", "new-two", "old-two", "one-b"]);
  });

  it("ranks the top stations by refuels, ties by amount spent, at most three", () => {
    const ranking = topStations([
      refuel({ stationId: "a", totalCents: 5000 }),
      refuel({ stationId: "a", totalCents: 5000 }),
      refuel({ stationId: "b", totalCents: 4000 }),
      refuel({ stationId: "b", totalCents: 7000 }),
      refuel({ stationId: "c", totalCents: 9000 }),
      refuel({ stationId: "d", totalCents: 100 }),
      refuel({ stationId: "d", totalCents: 100 }),
      refuel({ stationId: "d", totalCents: 100 })
    ]);
    expect(ranking.map((entry) => [entry.stationId, entry.refuelCount, entry.totalCents])).toEqual([
      ["d", 3, 300],
      ["b", 2, 11000],
      ["a", 2, 10000]
    ]);
  });
});

describe("Europe/Tallinn months and years", () => {
  it("groups by local month across month boundaries and both DST changes", () => {
    // 31 Jan 22:30 UTC is 1 Feb 00:30 in Tallinn (EET, +2).
    expect(refuelMonth(new Date("2026-01-31T22:30:00Z"))).toBe("2026-02");
    expect(refuelMonth(new Date("2026-01-31T21:30:00Z"))).toBe("2026-01");
    // 31 Mar 21:30 UTC is 1 Apr 00:30 (EEST, +3 since 29 Mar).
    expect(refuelMonth(new Date("2026-03-31T21:30:00Z"))).toBe("2026-04");
    // 31 Oct 22:30 UTC is 1 Nov 00:30 (EET again since 25 Oct).
    expect(refuelMonth(new Date("2026-10-31T22:30:00Z"))).toBe("2026-11");
    expect(refuelMonth(new Date("2026-10-31T21:30:00Z"))).toBe("2026-10");
  });

  it("lists only months with refuels, never a €0 month", () => {
    const months = monthlySpending([
      refuel({ refuelledAt: new Date("2026-04-02T10:00:00Z"), totalCents: 6000 }),
      refuel({ refuelledAt: new Date("2026-01-31T22:30:00Z"), totalCents: 5000 }),
      refuel({ refuelledAt: new Date("2026-04-20T10:00:00Z"), totalCents: 1000 })
    ]);
    expect(months).toEqual([
      { month: "2026-02", totalCents: 5000, count: 1 },
      { month: "2026-04", totalCents: 7000, count: 2 }
    ]);
    expect(monthlySpending([])).toEqual([]);
    expect(
      monthlySpending([
        refuel({ refuelledAt: new Date("2025-12-10T10:00:00Z") }),
        refuel({ refuelledAt: new Date("2026-01-10T10:00:00Z") })
      ]).map((entry) => entry.month)
    ).toEqual(["2025-12", "2026-01"]);
  });

  it("builds a continuous month axis from the first to the last month, across a year end", () => {
    expect(monthAxis([{ month: "2026-02" }, { month: "2025-11" }])).toEqual([
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02"
    ]);
    expect(monthAxis([{ month: "2026-04" }])).toEqual(["2026-04"]);
    expect(monthAxis([])).toEqual([]);
  });

  it("filters by the local year and lists the years with refuels, newest first", () => {
    const newYear = refuel({ refuelledAt: new Date("2025-12-31T22:30:00Z") });
    const old = refuel({ refuelledAt: new Date("2024-06-01T10:00:00Z") });
    const late = refuel({ refuelledAt: new Date("2025-12-31T21:30:00Z") });
    expect(refuelYear(newYear.refuelledAt)).toBe(2026);
    expect(refuelYears([old, newYear, late])).toEqual([2026, 2025, 2024]);
    expect(filterRefuelsByYear([old, newYear, late], 2025)).toEqual([late]);
    expect(filterRefuelsByYear([old, newYear], null)).toHaveLength(2);
  });

  it("shows charts only when they are meaningful", () => {
    const one = [refuel()];
    expect(priceChartMeaningful(pricePoints(one))).toBe(false);
    expect(monthlyChartMeaningful(monthlySpending(one))).toBe(false);
    const sameMonth = [refuel(), refuel({ refuelledAt: new Date("2026-05-20T09:00:00Z") })];
    expect(priceChartMeaningful(pricePoints(sameMonth))).toBe(true);
    expect(monthlyChartMeaningful(monthlySpending(sameMonth))).toBe(false);
  });

  it("orders price points oldest first with the grade", () => {
    const later = refuel({ refuelledAt: new Date("2026-06-01T10:00:00Z"), grade: "95" });
    const earlier = refuel({ refuelledAt: new Date("2026-02-01T10:00:00Z") });
    expect(pricePoints([later, earlier]).map((point) => [point.refuelId, point.grade])).toEqual([
      [earlier.id, "98"],
      [later.id, "95"]
    ]);
  });
});

describe("Europe/Tallinn wall time", () => {
  it("converts wall time to UTC in winter and summer and back", () => {
    expect(zonedDateTimeToInstant("2026-01-15T10:00")?.toISOString()).toBe(
      "2026-01-15T08:00:00.000Z"
    );
    expect(zonedDateTimeToInstant("2026-07-15T10:00")?.toISOString()).toBe(
      "2026-07-15T07:00:00.000Z"
    );
    expect(zonedDateTimeInputValue(new Date("2026-07-15T07:00:00Z"))).toBe("2026-07-15T10:00");
    expect(zonedDateTimeInputValue(new Date("2026-12-31T22:15:00Z"))).toBe("2027-01-01T00:15");
  });

  it("resolves the repeated hour to the earlier instant and the skipped hour forward", () => {
    // 25 Oct 2026: 03:30 happens twice (EEST, then EET); the earlier is 00:30 UTC.
    expect(zonedDateTimeToInstant("2026-10-25T03:30")?.toISOString()).toBe(
      "2026-10-25T00:30:00.000Z"
    );
    // 29 Mar 2026: 03:30 does not exist; it is read as EET and shows 04:30 EEST.
    const skipped = zonedDateTimeToInstant("2026-03-29T03:30");
    expect(skipped?.toISOString()).toBe("2026-03-29T01:30:00.000Z");
    expect(zonedDateTimeInputValue(skipped as Date)).toBe("2026-03-29T04:30");
  });

  it("refuses malformed or impossible values", () => {
    for (const value of ["2026-02-30T10:00", "2026-13-01T10:00", "2026-01-01T24:00", "2026-01-01"])
      expect(zonedDateTimeToInstant(value)).toBeNull();
  });
});

describe("refuel list paging", () => {
  it("pages newest first with a stable cursor and a version that changes with edits", () => {
    const list = Array.from({ length: 25 }, (_, index) =>
      refuel({ refuelledAt: new Date(Date.UTC(2026, 0, 1 + index, 10)) })
    ).reverse();
    const first = paginateRefuels(list, null, 20);
    expect(first.entries).toHaveLength(20);
    expect(first.nextCursor).not.toBeNull();
    const after = decodeRefuelCursor(first.nextCursor as string);
    expect(after).not.toBeNull();
    const second = paginateRefuels(list, after, 20);
    expect(second.entries.map((entry) => entry.id)).toEqual(
      list.slice(20).map((entry) => entry.id)
    );
    expect(second.nextCursor).toBeNull();
    expect(encodeRefuelCursor(list[0] as RefuelRecord)).toMatch(/^r1_\d+_[0-9a-f-]{36}$/);
    expect(decodeRefuelCursor("r1_x_y")).toBeNull();
    const edited = list.map((entry, index) =>
      index === 3 ? { ...entry, updatedAt: new Date("2026-06-01T00:00:00Z") } : entry
    );
    expect(refuelListVersion(edited)).not.toBe(refuelListVersion(list));
  });

  it("breaks ties at the same instant by id", () => {
    const at = new Date("2026-03-01T10:00:00Z");
    const a = refuel({ refuelledAt: at, id: "00000000-0000-4000-8000-00000000000a" });
    const b = refuel({ refuelledAt: at, id: "00000000-0000-4000-8000-00000000000b" });
    const sorted = [b, a];
    const page = paginateRefuels(sorted, null, 1);
    expect(page.entries).toEqual([b]);
    expect(
      paginateRefuels(sorted, decodeRefuelCursor(page.nextCursor as string), 1).entries
    ).toEqual([a]);
  });
});
