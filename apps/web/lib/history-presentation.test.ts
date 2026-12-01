import { describe, expect, it } from "vitest";

import {
  groupHistoryByYear,
  historyApiPath,
  historyEntryCost,
  historyHref,
  historyLoadedAnnouncement,
  historyRowMeta,
  historyRowView,
  historyShownLine,
  historyYear,
  recentHistoryLine,
  type HistoryRowSource
} from "./history-presentation";

// All values are synthetic examples invented for these tests.
const event = (
  overrides: Partial<Extract<HistoryRowSource, { kind: "event" }>["event"]> = {}
): HistoryRowSource => {
  const record = {
    occurredOn: "2026-03-02",
    occurredOnLatest: null,
    odometerKm: 68_500,
    odometerPrecision: "approximate" as const,
    performer: "Synthetic Auto",
    coverage: "none" as const,
    workItems: [{ description: "Synthetic oil service" }],
    expenses: [{ amountCents: 44_800, amountPrecision: "exact" as const }],
    ...overrides
  };
  return { kind: "event", key: "event:e1", occurredOn: record.occurredOn, event: record };
};

const expense = (
  overrides: Partial<Extract<HistoryRowSource, { kind: "expense" }>["expense"]> = {}
): HistoryRowSource => {
  const record = {
    occurredOn: "2026-01-05",
    occurredOnLatest: null,
    category: "wheels_tires" as const,
    amountCents: 80_000,
    amountPrecision: "exact" as const,
    description: null,
    ...overrides
  };
  return { kind: "expense", key: "expense:x1", occurredOn: record.occurredOn, expense: record };
};

describe("History row meta (M5d)", () => {
  it("leads with the performer when known", () => {
    expect(historyRowMeta(event())).toBe("Synthetic Auto · ≈68,500 km · €448.00");
  });

  it("keeps 'Service event' without a performer (or a blank one)", () => {
    expect(historyRowMeta(event({ performer: null }))).toBe("Service event · ≈68,500 km · €448.00");
    expect(historyRowMeta(event({ performer: "   " }))).toBe(
      "Service event · ≈68,500 km · €448.00"
    );
  });

  it("keeps the coverage and no-cost wording", () => {
    expect(
      historyRowMeta(
        event({ coverage: "warranty", expenses: [], odometerKm: null, odometerPrecision: null })
      )
    ).toBe("Synthetic Auto · Covered by warranty");
    expect(historyRowMeta(event({ performer: null, coverage: "insurance", expenses: [] }))).toBe(
      "Service event · ≈68,500 km · Covered by insurance"
    );
    expect(historyRowMeta(event({ expenses: [] }))).toBe(
      "Synthetic Auto · ≈68,500 km · No cost recorded"
    );
    expect(
      historyRowMeta(
        event({
          odometerPrecision: "exact",
          expenses: [
            { amountCents: 10_000, amountPrecision: "exact" },
            { amountCents: null, amountPrecision: "exact" }
          ]
        })
      )
    ).toBe("Synthetic Auto · 68,500 km · €100.00 + Amount unknown");
  });

  it("keeps the expense wording", () => {
    expect(historyRowMeta(expense())).toBe("Expense · Wheels & Tires · €800.00");
    expect(historyRowMeta(expense({ amountCents: 12_345, amountPrecision: "approximate" }))).toBe(
      "Expense · Wheels & Tires · ≈€123.45"
    );
  });

  it("builds the row with its year, date range and title", () => {
    expect(
      historyRowView(
        event({
          occurredOn: "2025-12-01",
          occurredOnLatest: "2026-01-31",
          workItems: [{ description: "First" }, { description: "Second" }]
        })
      )
    ).toEqual({
      key: "event:e1",
      year: "2025",
      date: "Dec 2025–Jan 2026",
      title: "First +1 more",
      meta: "Synthetic Auto · ≈68,500 km · €448.00"
    });
    expect(historyRowView(expense({ description: "Synthetic tyres" })).title).toBe(
      "Synthetic tyres"
    );
    expect(historyRowView(expense()).title).toBe("Wheels & Tires");
    expect(historyRowView(event({ workItems: [] })).title).toBe("Service event");
  });
});

describe("History year groups (M5d)", () => {
  it("uses the year of the earliest possible date for a range", () => {
    expect(historyYear("2025-12-01")).toBe("2025");
    expect(
      historyRowView(event({ occurredOn: "2024-11-15", occurredOnLatest: "2025-02-10" })).year
    ).toBe("2024");
  });

  it("groups consecutive rows by year across the year boundary", () => {
    const rows = [
      { key: "a", year: "2026" },
      { key: "b", year: "2026" },
      { key: "c", year: "2025" },
      { key: "d", year: "2023" }
    ];
    expect(groupHistoryByYear(rows)).toEqual([
      { year: "2026", rows: [rows[0], rows[1]] },
      { year: "2025", rows: [rows[2]] },
      { year: "2023", rows: [rows[3]] }
    ]);
    const boundary = [
      historyRowView(event({ occurredOn: "2026-01-01" })),
      historyRowView(expense({ occurredOn: "2025-12-31" }))
    ];
    expect(groupHistoryByYear(boundary).map((group) => group.year)).toEqual(["2026", "2025"]);
    expect(groupHistoryByYear([])).toEqual([]);
  });

  it("continues the last year group when a later page starts in the same year", () => {
    const firstPage = [
      { key: "a", year: "2026" },
      { key: "b", year: "2025" }
    ];
    const nextPage = [
      { key: "c", year: "2025" },
      { key: "d", year: "2024" }
    ];
    expect(
      groupHistoryByYear([...firstPage, ...nextPage]).map((group) => [
        group.year,
        group.rows.map((row) => row.key)
      ])
    ).toEqual([
      ["2026", ["a"]],
      ["2025", ["b", "c"]],
      ["2024", ["d"]]
    ]);
  });
});

describe("History URLs and announcements (M5d)", () => {
  const filter = {
    type: "expenses",
    category: "insurance",
    from: "2025-01-01",
    to: null
  } as const;

  it("keeps the filter in page and API URLs", () => {
    expect(historyHref({ type: "all", category: null, from: null, to: null })).toBe("/history");
    expect(historyHref(filter, "expense:x1")).toBe(
      "/history?type=expenses&category=insurance&from=2025-01-01&entry=expense%3Ax1"
    );
    expect(
      historyApiPath("vehicle-1", "type=expenses&from=2025-01-01", "h1_2025-01-01_1_event_a", 20)
    ).toBe(
      "/api/v1/vehicles/vehicle-1/history?type=expenses&from=2025-01-01&cursor=h1_2025-01-01_1_event_a&limit=20"
    );
  });

  it("announces newly loaded entries", () => {
    expect(historyShownLine(20, 57)).toBe("Showing 20 of 57 entries");
    expect(historyShownLine(1, 1)).toBe("Showing 1 of 1 entry");
    expect(historyLoadedAnnouncement(20, 40, 57)).toBe(
      "Loaded 20 more entries. Showing 40 of 57 entries."
    );
    expect(historyLoadedAnnouncement(1, 21, 21)).toBe(
      "Loaded 1 more entry. Showing 21 of 21 entries."
    );
    expect(historyLoadedAnnouncement(0, 20, 20)).toBe(
      "No more entries to load. Showing 20 of 20 entries."
    );
  });
});

describe("Overview Recent history lines (M6 follow-up)", () => {
  it("gives date, title and the cost when known", () => {
    expect(recentHistoryLine(event())).toEqual({
      date: "2 Mar 2026",
      title: "Synthetic oil service",
      cost: "€448.00"
    });
    expect(recentHistoryLine(expense({ description: "Synthetic tire fitting" }))).toEqual({
      date: "5 Jan 2026",
      title: "Synthetic tire fitting",
      cost: "€800.00"
    });
  });

  it("sums an event's expenses only when every amount is known, with ≈ when any is approximate", () => {
    expect(
      historyEntryCost(
        event({
          expenses: [
            { amountCents: 10_000, amountPrecision: "exact" },
            { amountCents: 5_050, amountPrecision: "approximate" }
          ]
        })
      )
    ).toBe("≈€150.50");
    expect(
      historyEntryCost(
        event({
          expenses: [
            { amountCents: 10_000, amountPrecision: "exact" },
            { amountCents: null, amountPrecision: "exact" }
          ]
        })
      )
    ).toBeNull();
    expect(historyEntryCost(event({ expenses: [] }))).toBeNull();
    expect(historyEntryCost(expense({ amountCents: null }))).toBeNull();
    // A known €0.00 is a real amount, not unknown.
    expect(historyEntryCost(expense({ amountCents: 0 }))).toBe("€0.00");
  });

  it("keeps date precision and never uses dot separators", () => {
    const line = recentHistoryLine(
      event({ occurredOn: "2024-12-01", occurredOnLatest: "2024-12-31", expenses: [] })
    );
    expect(line.date).toBe("Dec 2024");
    expect(line.cost).toBeNull();
    expect(Object.values(line).join("\n")).not.toContain(" · ");
  });
});
