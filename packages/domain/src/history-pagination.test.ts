import { describe, expect, it } from "vitest";

import {
  HISTORY_PAGE_SIZE,
  buildHistory,
  compareHistorySortKeys,
  decodeHistoryCursor,
  encodeHistoryCursor,
  historySortKey,
  historyVersion,
  paginateHistory,
  type ExpenseRecord,
  type HistoryEntry,
  type HistoryFilter,
  type HistorySortKey,
  type ServiceEventRecord
} from "./maintenance";

// All values are synthetic examples invented for these tests.
const ALL: HistoryFilter = { type: "all", category: null, from: null, to: null };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const expense = (overrides: Partial<ExpenseRecord> = {}): ExpenseRecord => ({
  id: uuid(900),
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
  id: uuid(800),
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

/** Walks every page from the start, following the cursors like the History list does. */
function allPages(sorted: readonly HistoryEntry[], limit: number): string[][] {
  const pages: string[][] = [];
  let after: HistorySortKey | null = null;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = paginateHistory(sorted, after, limit);
    pages.push(page.entries.map((entry) => entry.key));
    if (page.nextCursor === null) return pages;
    after = decodeHistoryCursor(page.nextCursor);
    expect(after).not.toBeNull();
  }
  throw new Error("Pagination did not terminate.");
}

describe("history keyset order", () => {
  it("orders by date, then newest created, then key (descending) as the tie-breaker", () => {
    const a = { occurredOn: "2026-03-01", createdAtMs: 10, key: "event:b" };
    expect(compareHistorySortKeys(a, { ...a, occurredOn: "2026-02-28" })).toBeLessThan(0);
    expect(compareHistorySortKeys(a, { ...a, createdAtMs: 9 })).toBeLessThan(0);
    expect(compareHistorySortKeys(a, { ...a, key: "event:a" })).toBeLessThan(0);
    expect(compareHistorySortKeys(a, { ...a, key: "expense:a" })).toBeGreaterThan(0);
    expect(compareHistorySortKeys(a, { ...a })).toBe(0);
  });

  it("sorts same-date events and expenses created at the same instant deterministically", () => {
    const createdAt = new Date("2026-05-01T08:00:00Z");
    const view = buildHistory({
      events: [
        serviceEvent({ id: uuid(1), occurredOn: "2026-05-01", createdAt }),
        serviceEvent({ id: uuid(2), occurredOn: "2026-05-01", createdAt })
      ],
      standaloneExpenses: [
        expense({ id: uuid(3), occurredOn: "2026-05-01", createdAt }),
        expense({ id: uuid(4), occurredOn: "2026-05-01", createdAt })
      ],
      filter: ALL
    });
    expect(view.entries.map((entry) => entry.key)).toEqual([
      `expense:${uuid(4)}`,
      `expense:${uuid(3)}`,
      `event:${uuid(2)}`,
      `event:${uuid(1)}`
    ]);
  });
});

describe("history cursor", () => {
  const key: HistorySortKey = {
    occurredOn: "2025-12-31",
    createdAtMs: Date.UTC(2026, 0, 2, 3, 4, 5, 678),
    key: `expense:${uuid(7)}`
  };

  it("round-trips a sort key through a URL-safe, versioned string", () => {
    const cursor = encodeHistoryCursor(key);
    expect(cursor).toBe(`h1_2025-12-31_${key.createdAtMs}_expense_${uuid(7)}`);
    expect(encodeURIComponent(cursor)).toBe(cursor);
    expect(decodeHistoryCursor(cursor)).toEqual(key);
    const event = { ...key, key: `event:${uuid(8)}` };
    expect(decodeHistoryCursor(encodeHistoryCursor(event))).toEqual(event);
  });

  it("rejects malformed cursors", () => {
    for (const cursor of [
      "",
      "h1",
      `h2_2025-12-31_1_event_${uuid(1)}`,
      `h1_2025-02-30_1_event_${uuid(1)}`,
      `h1_2025-12-31_-1_event_${uuid(1)}`,
      `h1_2025-12-31_1.5_event_${uuid(1)}`,
      `h1_2025-12-31_1_schedule_${uuid(1)}`,
      `h1_2025-12-31_1_event_`,
      `h1_2025-12-31_1_event_${uuid(1)}/x`,
      `h1_2025-12-31_${"9".repeat(16)}_event_${uuid(1)}`,
      `h1_2025-12-31_1_event_${"a".repeat(65)}`,
      ` h1_2025-12-31_1_event_${uuid(1)}`
    ])
      expect(decodeHistoryCursor(cursor), cursor).toBeNull();
  });
});

describe("history pages", () => {
  // 47 entries over three years, with same-day ties between events and expenses.
  const events: ServiceEventRecord[] = [];
  const expenses: ExpenseRecord[] = [];
  for (let n = 0; n < 47; n += 1) {
    const day = String((n % 28) + 1).padStart(2, "0");
    const occurredOn = `${2024 + (n % 3)}-0${(n % 9) + 1}-${day}`;
    const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, n % 4));
    if (n % 2 === 0) events.push(serviceEvent({ id: uuid(n), occurredOn, createdAt }));
    else expenses.push(expense({ id: uuid(n), occurredOn, createdAt }));
  }
  const sorted = buildHistory({ events, standaloneExpenses: expenses, filter: ALL }).entries;

  it("covers the whole timeline in order without duplicates or gaps", () => {
    for (const limit of [1, 7, HISTORY_PAGE_SIZE, 47, 100]) {
      const pages = allPages(sorted, limit);
      expect(pages.flat()).toEqual(sorted.map((entry) => entry.key));
      expect(pages.every((page) => page.length <= limit)).toBe(true);
      expect(pages.length).toBe(Math.ceil(47 / limit));
    }
  });

  it("gives no next cursor on the last page and an empty page after the end", () => {
    const first = paginateHistory(sorted, null, 50);
    expect(first.entries).toHaveLength(47);
    expect(first.nextCursor).toBeNull();
    const last = sorted.at(-1);
    if (!last) throw new Error("fixture");
    expect(paginateHistory(sorted, historySortKey(last), 20)).toEqual({
      entries: [],
      nextCursor: null
    });
  });

  it("continues after the cursor position even when that entry was deleted meanwhile", () => {
    const first = paginateHistory(sorted, null, 20);
    const cursor = decodeHistoryCursor(first.nextCursor ?? "");
    if (!cursor) throw new Error("cursor");
    const withoutLast = sorted.filter((entry) => entry.key !== cursor.key);
    const second = paginateHistory(withoutLast, cursor, 20);
    expect(second.entries.map((entry) => entry.key)).toEqual(
      sorted.slice(20, 40).map((entry) => entry.key)
    );
  });

  it("does not shift later pages when a newer entry is added meanwhile", () => {
    const first = paginateHistory(sorted, null, 20);
    const newest = serviceEvent({
      id: uuid(500),
      occurredOn: "2026-11-30",
      createdAt: new Date("2026-11-30T12:00:00Z")
    });
    const grown = buildHistory({
      events: [...events, newest],
      standaloneExpenses: expenses,
      filter: ALL
    }).entries;
    const second = paginateHistory(grown, decodeHistoryCursor(first.nextCursor ?? ""), 20);
    expect(second.entries.map((entry) => entry.key)).toEqual(
      sorted.slice(20, 40).map((entry) => entry.key)
    );
  });
});

describe("history version", () => {
  const base = buildHistory({
    events: [serviceEvent({ id: uuid(1), expenses: [expense({ id: uuid(2), eventId: uuid(1) })] })],
    standaloneExpenses: [expense({ id: uuid(3) })],
    filter: ALL
  }).entries;

  it("is stable for the same content and changes with additions, edits and linked expenses", () => {
    expect(historyVersion(base)).toBe(historyVersion([...base]));
    expect(historyVersion(base.slice(1))).not.toBe(historyVersion(base));
    const edited = base.map((entry) =>
      entry.kind === "expense"
        ? { ...entry, expense: { ...entry.expense, updatedAt: new Date("2026-06-01T00:00:00Z") } }
        : entry
    );
    expect(historyVersion(edited)).not.toBe(historyVersion(base));
    const linkedEdit = base.map((entry) =>
      entry.kind === "event"
        ? {
            ...entry,
            event: {
              ...entry.event,
              expenses: entry.event.expenses.map((linked) => ({
                ...linked,
                updatedAt: new Date("2026-06-01T00:00:00Z")
              }))
            }
          }
        : entry
    );
    expect(historyVersion(linkedEdit)).not.toBe(historyVersion(base));
    expect(historyVersion([])).toBe("0-" + (0x811c9dc5).toString(36));
  });
});
