import { describe, expect, it } from "vitest";

import {
  costPerKmPresentation,
  categoryHref,
  EXPENSES_COLOUR,
  expenseCountLabel,
  expenseHref,
  expenseTitle,
  expensesHref,
  formatAmountSummary,
  formatShare,
  ownershipShareLine,
  shareBarWidth,
  unknownAmountsLine,
  yearSlots,
  yearToDateLine
} from "./expense-presentation";

describe("expense presentation", () => {
  it("links the year chips", () => {
    expect(expensesHref(null)).toBe("/statistics-expenses");
    expect(expensesHref(2025)).toBe("/statistics-expenses?year=2025");
  });

  it("formats sums with the approximate marker and never shows unknown as €0", () => {
    expect(formatAmountSummary({ cents: 125_000, knownCount: 2, approximate: false })).toBe(
      "€1,250.00"
    );
    expect(formatAmountSummary({ cents: 125_000, knownCount: 2, approximate: true })).toBe(
      "≈€1,250.00"
    );
    expect(formatAmountSummary({ cents: 0, knownCount: 0, approximate: false })).toBe("Unknown");
    expect(unknownAmountsLine(0)).toBeNull();
    expect(unknownAmountsLine(1)).toBe("1 amount unknown, not included");
    expect(unknownAmountsLine(3)).toBe("3 amounts unknown, not included");
    expect(expenseCountLabel(1)).toBe("1 expense");
    expect(expenseCountLabel(1200)).toBe("1,200 expenses");
  });

  it("words the year-to-date comparison", () => {
    const base = { currentCents: 0, previousCents: 0, previousEnd: "2025-12-05" };
    expect(
      yearToDateLine({ ...base, differenceCents: -61_000, approximate: false, unknownCount: 0 })
    ).toBe("€610.00 less than by 5 Dec 2025");
    expect(
      yearToDateLine({ ...base, differenceCents: 2_000, approximate: true, unknownCount: 0 })
    ).toBe("≈€20.00 more than by 5 Dec 2025");
    expect(
      yearToDateLine({ ...base, differenceCents: 0, approximate: false, unknownCount: 0 })
    ).toBe("The same as by 5 Dec 2025");
    expect(
      yearToDateLine({ ...base, differenceCents: 20_000, approximate: false, unknownCount: 1 })
    ).toBe("€200.00 more than by 5 Dec 2025 (1 amount unknown, not included)");
    expect(
      yearToDateLine({ ...base, differenceCents: 0, approximate: true, unknownCount: 2 })
    ).toBe("≈the same as by 5 Dec 2025 (2 amounts unknown, not included)");
  });

  it("formats shares and bar widths", () => {
    expect(formatShare(45, 100)).toBe("45%");
    expect(formatShare(0, 1)).toBe("<1%");
    expect(formatShare(null, 0)).toBeNull();
    expect(shareBarWidth(50, 200)).toBe(25);
    expect(shareBarWidth(1, 100_000)).toBe(1);
    expect(shareBarWidth(0, 100)).toBe(0);
  });

  it("links categories to History or, for refuels, to the Fuel page", () => {
    expect(categoryHref("maintenance", 2025, false)).toBe(
      "/history?category=maintenance&from=2025-01-01&to=2025-12-31"
    );
    expect(categoryHref("repairs", null, false)).toBe("/history?category=repairs");
    expect(categoryHref("fuel", 2025, true)).toBe("/fuel-consumption?year=2025");
    expect(categoryHref("fuel", null, true)).toBe("/fuel-consumption");
    expect(categoryHref("fuel", null, false)).toBe("/history?category=fuel");
  });

  it("links an expense to its record", () => {
    const base = { id: "x1", eventId: null, refuelId: null, occurredOn: "2025-04-02" };
    expect(expenseHref({ ...base, refuelId: "r1" })).toBe("/fuel-consumption?year=2025");
    expect(expenseHref({ ...base, eventId: "e1" })).toBe("/history?entry=event%3Ae1");
    expect(expenseHref(base)).toBe("/history?entry=expense%3Ax1");
    expect(expenseTitle({ description: "  ", category: "taxes_fees" })).toBe("Taxes & fees");
    expect(expenseTitle({ description: "Annual tax", category: "taxes_fees" })).toBe("Annual tax");
  });

  it("writes the cost of ownership share lines", () => {
    expect(ownershipShareLine(93, 2_000_000, "1 Jan 2024")).toBe("93% · 1 Jan 2024");
    expect(ownershipShareLine(7, 150_000, expenseCountLabel(6))).toBe("7% · 6 expenses");
    expect(ownershipShareLine(0, 1, expenseCountLabel(1))).toBe("<1% · 1 expense");
    expect(ownershipShareLine(100, 2_000_000, null)).toBe("100%");
    expect(ownershipShareLine(null, 0, null)).toBeNull();
    expect(EXPENSES_COLOUR).toBe("#67B9EC");
  });

  it("keeps gap years on the axis without a value", () => {
    expect(
      yearSlots([
        { year: 2022, totalCents: 100, count: 1, approximate: false },
        { year: 2024, totalCents: null, count: 2, approximate: false },
        { year: 2025, totalCents: 300, count: 1, approximate: true }
      ])
    ).toEqual([
      { year: "2022", totalCents: 100, count: 1, approximate: false },
      { year: "2023", totalCents: null, count: null, approximate: false },
      { year: "2024", totalCents: null, count: 2, approximate: false },
      { year: "2025", totalCents: 300, count: 1, approximate: true }
    ]);
    expect(yearSlots([])).toEqual([]);
  });
});

describe("Cost per km card (M12c)", () => {
  const known = {
    kind: "known" as const,
    centsPerKm: 1_234_500 / 35_555,
    totalCents: 1_234_500,
    distanceKm: 35_555,
    distanceApproximate: false,
    approximate: false,
    sinceOn: "2024-07-08",
    unknownCount: 0
  };

  it("formats the cost with two decimals and the distance since purchase", () => {
    expect(costPerKmPresentation(known)).toEqual({
      value: "€0.35",
      sublines: ["Recorded costs ÷ 35,555 km since 8 Jul 2024"]
    });
    expect(
      costPerKmPresentation({
        ...known,
        approximate: true,
        distanceApproximate: true,
        sinceOn: null
      })
    ).toEqual({ value: "≈€0.35", sublines: ["Recorded costs ÷ ≈35,555 km since purchase"] });
    expect(costPerKmPresentation({ ...known, approximate: true }).value).toBe("≈€0.35");
    expect(costPerKmPresentation({ ...known, unknownCount: 2 }).sublines).toEqual([
      "Recorded costs ÷ 35,555 km since 8 Jul 2024",
      "2 amounts unknown, not included"
    ]);
  });

  it("never shows €0 for a tiny cost", () => {
    expect(costPerKmPresentation({ ...known, centsPerKm: 0.2 }).value).toBe("Less than €0.01");
  });

  it("says Unknown with a short reason", () => {
    expect(costPerKmPresentation({ kind: "unknown", reason: "no_acquisition_odometer" })).toEqual({
      value: "Unknown",
      sublines: ["Add the odometer at purchase in My Garage"]
    });
    expect(costPerKmPresentation({ kind: "unknown", reason: "no_distance" }).sublines).toEqual([
      "No distance recorded since purchase yet"
    ]);
    expect(costPerKmPresentation({ kind: "unknown", reason: "no_reading" }).sublines).toEqual([
      "No odometer reading yet"
    ]);
    expect(costPerKmPresentation({ kind: "unknown", reason: "no_known_amounts" }).sublines).toEqual(
      ["No known amounts yet"]
    );
  });
});
