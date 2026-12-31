import { describe, expect, it } from "vitest";

import {
  averagePerMonthCents,
  biggestExpenses,
  buildExpenseStatistics,
  categoryTotals,
  costOfOwnership,
  costPerKm,
  crossesPeriodEnd,
  expensePeriod,
  expenseYears,
  filterByPeriod,
  ownedDaysInPeriod,
  ownerPeriodExpenses,
  sameDayLastYear,
  summarizeAmounts,
  wholePercentShares,
  yearToDateComparison,
  yearlyChartMeaningful,
  yearlyTotals,
  type StatisticsExpense
} from "./expense-statistics";
import { ExpenseStatisticsService } from "./expense-statistics-service";
import type { GarageRepositoryPort, VehicleRecord } from "./vehicle-service";

// Synthetic values only.

let sequence = 0;

function expense(overrides: Partial<StatisticsExpense> = {}): StatisticsExpense {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    occurredOn: "2026-03-10",
    occurredOnLatest: null,
    category: "maintenance",
    amountCents: 10_000,
    amountPrecision: "exact",
    description: null,
    eventId: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)),
    refuelId: null,
    eventOwnershipScope: null,
    ...overrides
  };
}

describe("periods and years", () => {
  it("lists years with expenses newest first, without duplicates", () => {
    const rows = [
      expense({ occurredOn: "2024-12-31" }),
      expense({ occurredOn: "2026-01-01" }),
      expense({ occurredOn: "2024-01-01" }),
      expense({ occurredOn: "2025-06-15" })
    ];
    expect(expenseYears(rows)).toEqual([2026, 2025, 2024]);
    expect(expenseYears([])).toEqual([]);
  });

  it("filters a year by the stored Tallinn date, both ends inclusive", () => {
    const rows = [
      expense({ occurredOn: "2025-12-31" }),
      expense({ occurredOn: "2026-01-01" }),
      expense({ occurredOn: "2026-12-31" }),
      expense({ occurredOn: "2027-01-01" })
    ];
    expect(filterByPeriod(rows, expensePeriod(2026)).map((row) => row.occurredOn)).toEqual([
      "2026-01-01",
      "2026-12-31"
    ]);
    expect(filterByPeriod(rows, expensePeriod(null))).toHaveLength(4);
  });

  it("puts a date range in the year of its earliest date and marks it when it crosses the end", () => {
    const range = expense({ occurredOn: "2025-12-01", occurredOnLatest: "2026-01-31" });
    expect(filterByPeriod([range], expensePeriod(2025))).toHaveLength(1);
    expect(filterByPeriod([range], expensePeriod(2026))).toHaveLength(0);
    expect(crossesPeriodEnd(range, expensePeriod(2025))).toBe(true);
    expect(crossesPeriodEnd(range, expensePeriod(null))).toBe(false);
    expect(
      crossesPeriodEnd(
        expense({ occurredOn: "2025-12-01", occurredOnLatest: "2025-12-31" }),
        expensePeriod(2025)
      )
    ).toBe(false);
  });
});

describe("summarizeAmounts", () => {
  const year = expensePeriod(2026);

  it("sums known amounts exactly and counts unknown ones separately, never as zero", () => {
    const summary = summarizeAmounts(
      [
        expense({ amountCents: 12_345 }),
        expense({ amountCents: null }),
        expense({ amountCents: 55 })
      ],
      year
    );
    expect(summary).toEqual({
      cents: 12_400,
      count: 3,
      knownCount: 2,
      unknownCount: 1,
      approximate: false
    });
  });

  it("marks the sum approximate for an approximate amount", () => {
    expect(
      summarizeAmounts([expense(), expense({ amountPrecision: "approximate" })], year).approximate
    ).toBe(true);
  });

  it("marks the sum approximate for a date range past the period end", () => {
    const crossing = expense({ occurredOn: "2026-12-01", occurredOnLatest: "2027-02-28" });
    expect(summarizeAmounts([expense(), crossing], year).approximate).toBe(true);
    expect(summarizeAmounts([expense(), crossing], expensePeriod(null)).approximate).toBe(false);
  });

  it("ignores the boundary of a row whose amount is unknown", () => {
    const unknown = expense({
      amountCents: null,
      occurredOn: "2026-12-01",
      occurredOnLatest: "2027-01-31"
    });
    expect(summarizeAmounts([expense(), unknown], year).approximate).toBe(false);
  });
});

describe("ownedDaysInPeriod and the monthly average", () => {
  it("counts a partial first year from the acquisition date", () => {
    expect(
      ownedDaysInPeriod({
        period: expensePeriod(2025),
        acquiredOn: "2025-07-01",
        today: "2026-12-06",
        earliestExpenseOn: "2025-07-02"
      })
    ).toBe(184);
  });

  it("counts the current year up to today", () => {
    expect(
      ownedDaysInPeriod({
        period: expensePeriod(2026),
        acquiredOn: "2020-01-01",
        today: "2026-12-06",
        earliestExpenseOn: null
      })
    ).toBe(340);
  });

  it("uses the period alone without an acquisition date", () => {
    expect(
      ownedDaysInPeriod({
        period: expensePeriod(2025),
        acquiredOn: null,
        today: "2026-12-06",
        earliestExpenseOn: "2025-05-01"
      })
    ).toBe(365);
    // All time without an acquisition date starts at the earliest expense.
    expect(
      ownedDaysInPeriod({
        period: expensePeriod(null),
        acquiredOn: null,
        today: "2026-12-06",
        earliestExpenseOn: "2026-12-01"
      })
    ).toBe(6);
  });

  it("counts 366 days in a leap year", () => {
    expect(
      ownedDaysInPeriod({
        period: expensePeriod(2024),
        acquiredOn: null,
        today: "2026-12-06",
        earliestExpenseOn: null
      })
    ).toBe(366);
  });

  it("starts All time at the acquisition date", () => {
    expect(
      ownedDaysInPeriod({
        period: expensePeriod(null),
        acquiredOn: "2026-11-07",
        today: "2026-12-06",
        earliestExpenseOn: "2026-10-01"
      })
    ).toBe(30);
  });

  it("has no owned day in a year before the acquisition", () => {
    expect(
      ownedDaysInPeriod({
        period: expensePeriod(2024),
        acquiredOn: "2025-03-01",
        today: "2026-12-06",
        earliestExpenseOn: "2024-12-20"
      })
    ).toBeNull();
  });

  it("divides by owned days ÷ 30.4375 and rounds to whole cents", () => {
    // A whole common year is 365 / 30.4375 ≈ 11.99 months.
    expect(averagePerMonthCents(120_000, 365)).toBe(10_007);
    expect(averagePerMonthCents(120_000, 366)).toBe(9_980);
    expect(averagePerMonthCents(1_000, 30)).toBe(1_015);
  });
});

describe("yearToDateComparison", () => {
  const rows = [
    expense({ occurredOn: "2025-01-15", amountCents: 50_000 }),
    expense({ occurredOn: "2025-12-05", amountCents: 1_000 }),
    expense({ occurredOn: "2025-12-06", amountCents: 2_000 }),
    expense({ occurredOn: "2025-12-07", amountCents: 99_900 }),
    expense({ occurredOn: "2026-02-01", amountCents: 20_000 })
  ];

  it("compares this year so far with the same range last year", () => {
    expect(
      yearToDateComparison({ rows, year: 2026, today: "2026-12-06", acquiredOn: "2024-05-01" })
    ).toEqual({
      currentCents: 20_000,
      previousCents: 53_000,
      differenceCents: -33_000,
      previousEnd: "2025-12-06",
      approximate: false,
      unknownCount: 0
    });
  });

  it("accepts ownership from exactly 1 January last year", () => {
    expect(
      yearToDateComparison({ rows, year: 2026, today: "2026-12-06", acquiredOn: "2025-01-01" })
    ).not.toBeNull();
  });

  it("is hidden when the car was not owned for all of last year's range", () => {
    expect(
      yearToDateComparison({ rows, year: 2026, today: "2026-12-06", acquiredOn: "2025-01-02" })
    ).toBeNull();
    expect(
      yearToDateComparison({ rows, year: 2026, today: "2026-12-06", acquiredOn: null })
    ).toBeNull();
  });

  it("is only for the current year", () => {
    expect(
      yearToDateComparison({ rows, year: 2025, today: "2026-12-06", acquiredOn: "2020-01-01" })
    ).toBeNull();
    expect(
      yearToDateComparison({ rows, year: null, today: "2026-12-06", acquiredOn: "2020-01-01" })
    ).toBeNull();
  });

  it("compares 29 February with 28 February last year", () => {
    expect(sameDayLastYear("2028-02-29")).toBe("2027-02-28");
    expect(sameDayLastYear("2029-02-28")).toBe("2028-02-28");
    expect(sameDayLastYear("2026-12-06")).toBe("2025-12-06");
    const leap = [
      expense({ occurredOn: "2027-02-28", amountCents: 300 }),
      expense({ occurredOn: "2027-03-01", amountCents: 999 }),
      expense({ occurredOn: "2028-02-29", amountCents: 100 })
    ];
    expect(
      yearToDateComparison({
        rows: leap,
        year: 2028,
        today: "2028-02-29",
        acquiredOn: "2026-01-01"
      })
    ).toMatchObject({ currentCents: 100, previousCents: 300, previousEnd: "2027-02-28" });
  });

  it("is approximate when either side includes an estimate or crosses its range end", () => {
    const approximate = [
      ...rows,
      expense({ occurredOn: "2025-12-01", occurredOnLatest: "2025-12-31", amountCents: 1 })
    ];
    expect(
      yearToDateComparison({
        rows: approximate,
        year: 2026,
        today: "2026-12-06",
        acquiredOn: "2024-01-01"
      })?.approximate
    ).toBe(true);
  });
});

describe("yearToDateComparison with missing data (4.6)", () => {
  const compare = (rows: StatisticsExpense[]) =>
    yearToDateComparison({ rows, year: 2026, today: "2026-12-27", acquiredOn: "2024-01-01" });
  const current = expense({ occurredOn: "2026-02-01", amountCents: 20_000 });

  it("is hidden when nothing was recorded in the same period last year", () => {
    expect(compare([current])).toBeNull();
    // After last year's range only.
    expect(compare([current, expense({ occurredOn: "2025-12-30" })])).toBeNull();
  });

  it("is hidden when last year has only unknown amounts", () => {
    expect(compare([current, expense({ occurredOn: "2025-05-01", amountCents: null })])).toBeNull();
  });

  it("is hidden when this year has only unknown amounts", () => {
    expect(
      compare([
        expense({ occurredOn: "2026-02-01", amountCents: null }),
        expense({ occurredOn: "2025-05-01", amountCents: 5_000 })
      ])
    ).toBeNull();
  });

  it("counts the unknown amounts of both sides", () => {
    expect(
      compare([
        current,
        expense({ occurredOn: "2026-03-01", amountCents: null }),
        expense({ occurredOn: "2025-05-01", amountCents: 5_000 }),
        expense({ occurredOn: "2025-06-01", amountCents: null })
      ])
    ).toMatchObject({ differenceCents: 15_000, unknownCount: 2 });
  });
});

describe("categoryTotals", () => {
  it("orders by amount, ties in catalogue order, unknown-only categories last", () => {
    const rows = [
      expense({ category: "insurance", amountCents: 30_000 }),
      expense({ category: "repairs", amountCents: 50_000 }),
      expense({ category: "maintenance", amountCents: 30_000 }),
      expense({ category: "detailing", amountCents: null }),
      expense({ category: "fuel", amountCents: 5_000, refuelId: "r1" })
    ];
    const totals = categoryTotals(rows, expensePeriod(2026));
    expect(totals.map((total) => total.category)).toEqual([
      "repairs",
      "maintenance",
      "insurance",
      "fuel",
      "detailing"
    ]);
    expect(totals.map((total) => total.sharePercent)).toEqual([44, 26, 26, 4, null]);
    expect(totals.find((total) => total.category === "fuel")?.hasRefuels).toBe(true);
    expect(totals.find((total) => total.category === "repairs")?.hasRefuels).toBe(false);
  });

  it("shares sum to exactly 100", () => {
    for (const values of [
      [1, 1, 1],
      [333, 333, 334],
      [1, 2, 3, 4, 5, 6, 7],
      [99_999, 1],
      [10, 0, 10]
    ]) {
      const shares = wholePercentShares(values);
      expect(shares.reduce<number>((sum, share) => sum + (share ?? 0), 0)).toBe(100);
    }
    expect(wholePercentShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholePercentShares([0, 0])).toEqual([null, null]);
  });

  it("carries the approximate marker per category", () => {
    const totals = categoryTotals(
      [
        expense({ category: "repairs", amountPrecision: "approximate" }),
        expense({ category: "maintenance" })
      ],
      expensePeriod(2026)
    );
    expect(totals.find((total) => total.category === "repairs")?.approximate).toBe(true);
    expect(totals.find((total) => total.category === "maintenance")?.approximate).toBe(false);
  });
});

describe("biggestExpenses", () => {
  it("takes the top five known amounts, ties by newer date then newer record", () => {
    const older = expense({ amountCents: 500, occurredOn: "2026-01-01" });
    const newer = expense({ amountCents: 500, occurredOn: "2026-02-01" });
    const sameDayFirst = expense({ amountCents: 400, occurredOn: "2026-03-01" });
    const sameDaySecond = expense({ amountCents: 400, occurredOn: "2026-03-01" });
    const rows = [
      older,
      expense({ amountCents: null }),
      sameDayFirst,
      expense({ amountCents: 900 }),
      newer,
      sameDaySecond,
      expense({ amountCents: 100 })
    ];
    expect(biggestExpenses(rows).map((row) => row.id)).toEqual([
      rows[3]?.id,
      newer.id,
      older.id,
      sameDaySecond.id,
      sameDayFirst.id
    ]);
    expect(biggestExpenses([])).toEqual([]);
  });
});

describe("yearlyTotals", () => {
  it("lists each year oldest first with its own boundary marker", () => {
    const rows = [
      expense({ occurredOn: "2024-05-01", amountCents: 100 }),
      expense({ occurredOn: "2024-12-01", occurredOnLatest: "2025-01-31", amountCents: 200 }),
      expense({ occurredOn: "2026-05-01", amountCents: null })
    ];
    const years = yearlyTotals(rows);
    expect(years.map((year) => [year.year, year.cents, year.approximate, year.knownCount])).toEqual(
      [
        [2024, 300, true, 2],
        [2026, 0, false, 0]
      ]
    );
    expect(yearlyChartMeaningful(years)).toBe(true);
    expect(yearlyChartMeaningful(years.slice(0, 1))).toBe(false);
  });
});

describe("costOfOwnership", () => {
  it("adds the purchase price to recorded expenses only when the price is known", () => {
    const expenses = summarizeAmounts([expense({ amountCents: 120_000 })], expensePeriod(null));
    expect(costOfOwnership(4_790_000, expenses)).toEqual({
      purchaseCents: 4_790_000,
      expensesCents: 120_000,
      totalCents: 4_910_000,
      approximate: false,
      // 97.56 % / 2.44 % → largest remainder gives the extra point to the purchase price.
      purchaseSharePercent: 98,
      expensesSharePercent: 2,
      expenseCount: 1,
      unknownCount: 0
    });
    expect(costOfOwnership(null, expenses)).toBeNull();
    // The split always sums to 100 and counts only expenses whose amount is included.
    const split = costOfOwnership(
      2_000_000,
      summarizeAmounts(
        [expense({ amountCents: 150_000 }), expense({ amountCents: null })],
        expensePeriod(null)
      )
    );
    expect(split).toMatchObject({
      totalCents: 2_150_000,
      purchaseSharePercent: 93,
      expensesSharePercent: 7,
      expenseCount: 1,
      unknownCount: 1
    });
    expect(costOfOwnership(0, summarizeAmounts([], expensePeriod(null)))).toMatchObject({
      purchaseSharePercent: null,
      expensesSharePercent: null,
      expenseCount: 0
    });
    expect(
      costOfOwnership(
        1_000,
        summarizeAmounts([expense({ amountPrecision: "approximate" })], expensePeriod(null))
      )?.approximate
    ).toBe(true);
  });
});

describe("ownerPeriodExpenses guard", () => {
  it("drops anything linked to a previous owner's event", () => {
    const own = expense({ eventId: "e1", eventOwnershipScope: "owner" });
    const standalone = expense();
    const previous = expense({ eventId: "e2", eventOwnershipScope: "previous_owner" });
    expect(ownerPeriodExpenses([own, standalone, previous])).toEqual([own, standalone]);
  });
});

describe("buildExpenseStatistics", () => {
  const rows = [
    expense({ occurredOn: "2025-03-01", amountCents: 40_000, category: "repairs" }),
    expense({ occurredOn: "2026-02-01", amountCents: 10_000, category: "fuel", refuelId: "r1" }),
    expense({ occurredOn: "2026-06-01", amountCents: 20_000, category: "maintenance" }),
    expense({
      occurredOn: "2026-07-01",
      amountCents: 99_999_00,
      eventId: "e1",
      eventOwnershipScope: "previous_owner"
    })
  ];

  it("All time: totals, categories, yearly bars and cost of ownership, never the purchase price", () => {
    const stats = buildExpenseStatistics({
      rows,
      year: null,
      today: "2026-12-06",
      acquiredOn: "2025-01-01",
      acquisitionPriceCents: 4_790_000
    });
    expect(stats.years).toEqual([2026, 2025]);
    expect(stats.total).toMatchObject({ cents: 70_000, count: 3, approximate: false });
    expect(stats.averagePerMonth).toEqual({
      cents: averagePerMonthCents(70_000, 705),
      ownedDays: 705,
      approximate: false
    });
    expect(stats.comparison).toBeNull();
    expect(stats.categories.map((category) => category.category)).toEqual([
      "repairs",
      "maintenance",
      "fuel"
    ]);
    expect(stats.biggest).toHaveLength(3);
    expect(stats.yearly?.map((year) => [year.year, year.cents])).toEqual([
      [2025, 40_000],
      [2026, 30_000]
    ]);
    expect(stats.ownership).toMatchObject({ purchaseCents: 4_790_000, totalCents: 4_860_000 });
    // M12c: without an acquisition odometer the cost per km is unknown, never €0.
    expect(stats.costPerKm).toEqual({ kind: "unknown", reason: "no_acquisition_odometer" });
  });

  it("All time: cost per km from the same total as Total spent and the distance since purchase", () => {
    const stats = buildExpenseStatistics({
      rows,
      year: null,
      today: "2026-12-06",
      acquiredOn: "2025-01-01",
      acquisitionPriceCents: 4_790_000,
      acquisitionKm: 50_000,
      latestReading: { km: 85_000, precision: "exact" }
    });
    // €700.00 ÷ 35,000 km: the previous owner's row and the purchase price are not included.
    expect(stats.costPerKm).toEqual({
      kind: "known",
      centsPerKm: 2,
      totalCents: 70_000,
      distanceKm: 35_000,
      distanceApproximate: false,
      approximate: false,
      sinceOn: "2025-01-01",
      unknownCount: 0
    });
    expect(stats.costPerKm?.kind === "known" && stats.costPerKm.totalCents).toBe(stats.total.cents);
  });

  it("a year: scoped figures with the comparison and without yearly bars or ownership", () => {
    const stats = buildExpenseStatistics({
      rows,
      year: 2026,
      today: "2026-12-06",
      acquiredOn: "2025-01-01",
      acquisitionPriceCents: 4_790_000
    });
    expect(stats.total.cents).toBe(30_000);
    expect(stats.averagePerMonth?.ownedDays).toBe(340);
    expect(stats.comparison).toMatchObject({ currentCents: 30_000, previousCents: 40_000 });
    expect(stats.yearly).toBeNull();
    expect(stats.ownership).toBeNull();
  });

  it("a year never has a cost per km (per-year distance isn't reliable yet)", () => {
    const stats = buildExpenseStatistics({
      rows,
      year: 2026,
      today: "2026-12-06",
      acquiredOn: "2025-01-01",
      acquisitionPriceCents: null,
      acquisitionKm: 50_000,
      latestReading: { km: 85_000, precision: "exact" }
    });
    expect(stats.costPerKm).toBeNull();
  });

  it("has no average when every amount is unknown, and an empty view without expenses", () => {
    const unknownOnly = buildExpenseStatistics({
      rows: [expense({ amountCents: null })],
      year: null,
      today: "2026-12-06",
      acquiredOn: null,
      acquisitionPriceCents: null
    });
    expect(unknownOnly.total).toMatchObject({ count: 1, knownCount: 0, unknownCount: 1 });
    expect(unknownOnly.averagePerMonth).toBeNull();
    const empty = buildExpenseStatistics({
      rows: [],
      year: null,
      today: "2026-12-06",
      acquiredOn: null,
      acquisitionPriceCents: 1_000
    });
    expect(empty.years).toEqual([]);
    expect(empty.total.count).toBe(0);
    expect(empty.yearly).toBeNull();
  });
});

describe("cost per km (M12c)", () => {
  const exactTotal = summarizeAmounts(
    [expense({ amountCents: 1_234_500 }), expense({ amountCents: null })],
    expensePeriod(null)
  );

  it("divides the known recorded costs by the distance since purchase, unrounded", () => {
    expect(
      costPerKm({
        total: exactTotal,
        acquisitionKm: 49_000,
        acquiredOn: "2024-07-08",
        latestReading: { km: 84_555, precision: "exact" }
      })
    ).toEqual({
      kind: "known",
      centsPerKm: 1_234_500 / 35_555,
      totalCents: 1_234_500,
      distanceKm: 35_555,
      distanceApproximate: false,
      approximate: false,
      sinceOn: "2024-07-08",
      unknownCount: 1
    });
  });

  it("says how many amounts are unknown (4.6)", () => {
    expect(
      costPerKm({
        total: summarizeAmounts(
          [expense({ amountCents: 5_000 }), expense({ amountCents: null })],
          expensePeriod(null)
        ),
        acquisitionKm: 49_000,
        acquiredOn: null,
        latestReading: { km: 50_000, precision: "exact" }
      })
    ).toMatchObject({ kind: "known", centsPerKm: 5, unknownCount: 1 });
  });

  it("is approximate with an approximate reading or an approximate amount", () => {
    const approximateReading = costPerKm({
      total: exactTotal,
      acquisitionKm: 49_000,
      acquiredOn: null,
      latestReading: { km: 84_555, precision: "approximate" }
    });
    expect(approximateReading).toMatchObject({
      kind: "known",
      approximate: true,
      distanceApproximate: true,
      sinceOn: null
    });
    const approximateAmount = costPerKm({
      total: summarizeAmounts(
        [expense({ amountCents: 5_000, amountPrecision: "approximate" })],
        expensePeriod(null)
      ),
      acquisitionKm: 49_000,
      acquiredOn: "2024-07-08",
      latestReading: { km: 84_555, precision: "exact" }
    });
    expect(approximateAmount).toMatchObject({
      kind: "known",
      approximate: true,
      distanceApproximate: false
    });
  });

  it("is unknown without an acquisition odometer, a reading or a known amount", () => {
    const base = {
      total: exactTotal,
      acquisitionKm: 49_000,
      acquiredOn: "2024-07-08",
      latestReading: { km: 84_555, precision: "exact" }
    };
    expect(costPerKm({ ...base, acquisitionKm: null })).toEqual({
      kind: "unknown",
      reason: "no_acquisition_odometer"
    });
    expect(costPerKm({ ...base, latestReading: null })).toEqual({
      kind: "unknown",
      reason: "no_reading"
    });
    expect(
      costPerKm({
        ...base,
        total: summarizeAmounts([expense({ amountCents: null })], expensePeriod(null))
      })
    ).toEqual({ kind: "unknown", reason: "no_known_amounts" });
    expect(costPerKm({ ...base, total: summarizeAmounts([], expensePeriod(null)) })).toEqual({
      kind: "unknown",
      reason: "no_known_amounts"
    });
  });

  it("is unknown for a zero or negative distance, never €0 or a negative cost", () => {
    const base = { total: exactTotal, acquiredOn: "2024-07-08" };
    expect(
      costPerKm({
        ...base,
        acquisitionKm: 84_555,
        latestReading: { km: 84_555, precision: "exact" }
      })
    ).toEqual({ kind: "unknown", reason: "no_distance" });
    expect(
      costPerKm({
        ...base,
        acquisitionKm: 90_000,
        latestReading: { km: 84_555, precision: "exact" }
      })
    ).toEqual({ kind: "unknown", reason: "no_distance" });
  });

  it("works for a car bought today with a short first drive", () => {
    expect(
      costPerKm({
        total: summarizeAmounts([expense({ amountCents: 4_000 })], expensePeriod(null)),
        acquisitionKm: 84_500,
        acquiredOn: "2026-12-26",
        latestReading: { km: 84_540, precision: "exact" }
      })
    ).toMatchObject({ kind: "known", centsPerKm: 100, distanceKm: 40, sinceOn: "2026-12-26" });
  });
});

describe("ExpenseStatisticsService", () => {
  const vehicle = {
    id: "v1",
    ownerId: "owner-a",
    model: "Synthetic coupe",
    acquiredOn: "2025-01-01",
    acquisitionPriceEurCents: null
  } as unknown as VehicleRecord;
  const garage = {
    find: (ownerId: string, vehicleId: string) =>
      Promise.resolve(ownerId === "owner-a" && vehicleId === "v1" ? vehicle : null)
  } as unknown as GarageRepositoryPort;
  const reads: string[] = [];
  const repository = {
    listStatisticsExpenses: (ownerId: string, vehicleId: string) => {
      reads.push(`${ownerId}/${vehicleId}`);
      return Promise.resolve([expense({ occurredOn: "2026-12-05" })]);
    }
  };
  const latestReads: string[] = [];
  const odometer = {
    latestApplicable: (ownerId: string, vehicleId: string) => {
      latestReads.push(`${ownerId}/${vehicleId}`);
      return Promise.resolve(null);
    }
  };
  // 22:30 UTC on 5 Dec is already 6 Dec in Tallinn.
  const service = new ExpenseStatisticsService(
    garage,
    repository,
    odometer,
    () => new Date("2026-12-05T22:30:00Z")
  );

  it("computes for the owner's vehicle with today's Tallinn date", async () => {
    const view = await service.view(
      { userId: "owner-a", role: "member", email: "a@example.test" },
      "v1",
      null
    );
    expect(view?.today).toBe("2026-12-06");
    expect(view?.total.cents).toBe(10_000);
    expect(reads).toEqual(["owner-a/v1"]);
    // M12c: All time reads the latest reading for the owner's vehicle only.
    expect(latestReads).toEqual(["owner-a/v1"]);
    expect(view?.costPerKm).toEqual({ kind: "unknown", reason: "no_acquisition_odometer" });
    latestReads.length = 0;
    const year = await service.view(
      { userId: "owner-a", role: "member", email: "a@example.test" },
      "v1",
      2026
    );
    expect(year?.costPerKm).toBeNull();
    expect(latestReads).toEqual([]);
  });

  it("returns null for another owner's vehicle without reading expenses", async () => {
    reads.length = 0;
    expect(
      await service.view({ userId: "owner-b", role: "member", email: "b@example.test" }, "v1", null)
    ).toBeNull();
    expect(reads).toEqual([]);
    expect(latestReads).toEqual([]);
  });
});
