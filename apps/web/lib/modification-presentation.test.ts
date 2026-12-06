import { EMPTY_MODIFICATION_POINT } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import {
  emptyFilterText,
  modificationCostCell,
  modificationCostTotal,
  modificationLinkText,
  modificationRowDetail,
  modificationsHref,
  originalPartKeptLabel,
  pointLines
} from "./modification-presentation";

const summary = (
  recordedCents: number,
  knownCount: number,
  approximateCount = 0,
  unknownCount = 0
) => ({ recordedCents, knownCount, approximateCount, unknownCount });

describe("modification cost", () => {
  it("shows the derived amount and the expense count", () => {
    const cost = { kind: "recorded" as const, expenseCount: 2, summary: summary(305_000, 2) };
    expect(modificationCostCell(cost)).toEqual({ amount: "€3,050.00", note: "2 expenses" });
    expect(modificationCostTotal(cost)).toBe("€3,050.00 (2 expenses)");
  });

  it("marks approximate totals and counts unknown amounts, never €0", () => {
    const mixed = {
      kind: "recorded" as const,
      expenseCount: 3,
      summary: summary(90_000, 2, 1, 1)
    };
    expect(modificationCostCell(mixed)).toEqual({
      amount: "≈€900.00",
      note: "3 expenses, 1 amount unknown"
    });
    const unknown = { kind: "recorded" as const, expenseCount: 1, summary: summary(0, 0, 0, 1) };
    expect(modificationCostCell(unknown)).toEqual({
      amount: null,
      note: "1 expense, 1 amount unknown"
    });
    expect(modificationCostTotal(unknown)).toBe("Amount unknown (1 expense, 1 amount unknown)");
    const twoUnknown = {
      kind: "recorded" as const,
      expenseCount: 2,
      summary: summary(0, 0, 0, 2)
    };
    expect(modificationCostCell(twoUnknown).note).toBe("2 expenses, 2 amounts unknown");
  });

  it("says when there is nothing linked", () => {
    expect(modificationCostCell({ kind: "none" })).toEqual({
      amount: null,
      note: "No linked expenses"
    });
    expect(modificationCostTotal({ kind: "came_with_car" })).toBe("Came with the car");
  });
});

describe("modification rows and detail", () => {
  it("joins category, brand and the installed label", () => {
    expect(
      modificationRowDetail(
        {
          category: "suspension",
          brand: "Synthetic Brand",
          installed: { on: "2024-07-15", precision: "exact", km: null, kmPrecision: null },
          fittedBeforeOwnership: false
        },
        null
      )
    ).toBe("Suspension · Synthetic Brand · 15 Jul 2024");
    expect(
      modificationRowDetail(
        {
          category: "other",
          brand: null,
          installed: EMPTY_MODIFICATION_POINT,
          fittedBeforeOwnership: true
        },
        "2024-07-08"
      )
    ).toBe("Other · Before 8 Jul 2024");
  });

  it("lists point lines and the original part answer", () => {
    expect(
      pointLines({ on: "2024-07-01", precision: "month", km: 68_500, kmPrecision: "approximate" })
    ).toEqual(["Jul 2024", "≈68,500 km"]);
    expect(pointLines(EMPTY_MODIFICATION_POINT)).toEqual([]);
    expect(originalPartKeptLabel(true)).toBe("Yes");
    expect(originalPartKeptLabel(false)).toBe("No");
    expect(originalPartKeptLabel(null)).toBeNull();
  });

  it("shows the link host and builds page links", () => {
    expect(modificationLinkText("https://shop.example.com/a/b?c=1")).toBe("shop.example.com");
    expect(modificationsHref({})).toBe("/modifications");
    expect(modificationsHref({ filter: "installed", mod: "m1" })).toBe("/modifications?mod=m1");
    expect(modificationsHref({ filter: "removed" })).toBe("/modifications?status=removed");
    expect(emptyFilterText("removed")).toBe("No removed modifications.");
  });
});
