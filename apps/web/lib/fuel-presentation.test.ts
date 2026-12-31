import { describe, expect, it } from "vitest";

import { emptyRefuelDraft, refuelDraft, refuelFormProps } from "./fuel-context";
import {
  BADGE_INK,
  CHAIN_BADGE_FILLS,
  GRADE_COLOURS,
  chainBadge,
  formatEuroTick,
  formatLitresTotal,
  formatMonthShort,
  priceAxis,
  timeAxis,
  formatPriceTick,
  fuelHref,
  monthSlots,
  refuelCountLabel,
  refuelListApiPath,
  refuelName,
  yearFilterOptions
} from "./fuel-presentation";

function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5]
      .map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [
      number,
      number,
      number
    ];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe("fuel presentation (M7)", () => {
  it("gives every chain an initials badge with readable ink and Other a neutral badge", () => {
    for (const fill of Object.values(CHAIN_BADGE_FILLS))
      expect(contrast(fill, BADGE_INK)).toBeGreaterThanOrEqual(4.5);
    expect(chainBadge("circle_k")).toMatchObject({
      kind: "initials",
      initials: "CK",
      label: "Circle K"
    });
    expect(chainBadge("terminal")).toMatchObject({ kind: "initials", initials: "T" });
    expect(chainBadge("other")).toEqual({ kind: "neutral", label: "Other" });
  });

  it("keeps grade colours distinct and visible on the card surface", () => {
    const colours = Object.values(GRADE_COLOURS);
    expect(new Set(colours).size).toBe(3);
    for (const colour of colours) expect(contrast(colour, "#171A21")).toBeGreaterThanOrEqual(3);
  });

  it("formats totals, ticks and counts", () => {
    expect(formatLitresTotal(123_456)).toBe("1,234.56 L");
    expect(formatPriceTick(1789)).toBe("€1.79");
    expect(formatEuroTick(12_049)).toBe("€120");
    expect(formatMonthShort("2026-03")).toBe("Mar 26");
    expect(refuelCountLabel(1)).toBe("1 refuel");
    expect(refuelCountLabel(3)).toBe("3 refuels");
  });

  it("builds the year filter, links and list API paths", () => {
    expect(yearFilterOptions([2026, 2025])).toEqual([
      { value: "", label: "All time" },
      { value: "2026", label: "2026" },
      { value: "2025", label: "2025" }
    ]);
    expect(fuelHref(null)).toBe("/fuel-consumption");
    expect(fuelHref(2025)).toBe("/fuel-consumption?year=2025");
    expect(refuelListApiPath("v 1", 2026, "r1_x", 20)).toBe(
      "/api/v1/vehicles/v%201/refuels?year=2026&cursor=r1_x&limit=20"
    );
    expect(refuelListApiPath("v", null, "c", 5)).toBe(
      "/api/v1/vehicles/v/refuels?cursor=c&limit=5"
    );
  });
});

describe("refuel form context (M7)", () => {
  const station = { id: "s1", chain: "neste" as const, location: "Pärnu mnt" };
  const props = refuelFormProps({
    vehicleId: "v",
    options: { supported: true, grades: ["98", "95"], defaultGrade: "95" },
    now: "2026-06-05T10:30",
    chips: [{ ...station, ownerId: "o", createdAt: new Date(), updatedAt: new Date() }],
    stations: [],
    asksOdometer: true
  });

  it("starts a new refuel at the first chip, the default grade and now", () => {
    expect(props.chips).toEqual([station]);
    expect(emptyRefuelDraft(props)).toMatchObject({
      station: "s1",
      grade: "95",
      refuelledAt: "2026-06-05T10:30"
    });
    expect(emptyRefuelDraft({ ...props, chips: [] }).station).toBe("other");
  });

  it("fills the edit draft in Tallinn time from a stored refuel (JSON string dates)", () => {
    expect(
      refuelDraft({
        refuelledAt: "2026-06-05T07:30:00.000Z",
        station,
        grade: "98",
        litres: 45.3,
        totalCents: 8108,
        updatedAt: "2026-06-05T07:31:00.123Z"
      })
    ).toEqual({
      draft: {
        station: "s1",
        chain: "",
        location: "",
        grade: "98",
        litres: "45.30",
        total: "81.08",
        refuelledAt: "2026-06-05T10:30",
        updatedAt: "2026-06-05T07:31:00.123Z"
      },
      station
    });
  });
});

describe("price chart axes (M7)", () => {
  it("uses whole-cent price ticks around the data", () => {
    expect(priceAxis([1750, 1789, 1810])).toEqual({
      domain: [1740, 1820],
      ticks: [1740, 1760, 1780, 1800, 1820]
    });
    expect(priceAxis([1500, 1900]).ticks.every((tick) => tick % 10 === 0)).toBe(true);
    expect(priceAxis([1789, 1789])).toEqual({ domain: [1780, 1800], ticks: [1780, 1790, 1800] });
  });

  it("spaces time ticks evenly instead of one per refuel", () => {
    const day = 86_400_000;
    const axis = timeAxis([0, 90 * day]);
    expect(axis.ticks).toEqual([0, 30 * day, 60 * day, 90 * day]);
    expect(axis.domain[0]).toBeLessThan(0);
    expect(axis.domain[1]).toBeGreaterThan(90 * day);
  });
});

describe("monthly chart slots (M7)", () => {
  it("keeps a continuous axis but gives months without refuels no value", () => {
    expect(
      monthSlots([
        { month: "2025-11", totalCents: 9050, count: 1 },
        { month: "2026-02", totalCents: 7000, count: 2 }
      ])
    ).toEqual([
      { month: "2025-11", totalCents: 9050, count: 1 },
      { month: "2025-12", totalCents: null, count: null },
      { month: "2026-01", totalCents: null, count: null },
      { month: "2026-02", totalCents: 7000, count: 2 }
    ]);
    expect(monthSlots([])).toEqual([]);
  });
});

describe("refuel names (M7)", () => {
  it("names a refuel by its Tallinn time and station", () => {
    expect(
      refuelName("2026-11-28T08:30:00.000Z", { chain: "circle_k", location: "Kvissentali" })
    ).toBe("28 Nov 2026, 10:30, Circle K Kvissentali");
    expect(refuelName(new Date("2026-06-05T07:30:00Z"), { chain: "other", location: "Farm" })).toBe(
      "5 Jun 2026, 10:30, Farm"
    );
  });
});
