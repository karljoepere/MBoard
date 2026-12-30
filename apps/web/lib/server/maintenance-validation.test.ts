import { describe, expect, it } from "vitest";

import {
  actionItemCreateSchema,
  expenseCreateSchema,
  expenseUpdateSchema,
  parseHistoryFilter,
  parseHistoryPageQuery,
  scheduleCreateSchema,
  serviceEventCreateSchema,
  serviceEventUpdateSchema
} from "./maintenance-validation";
import { parseVehicleUpdate } from "./validation";

const key = "00000000-0000-4000-8000-000000000001";

describe("maintenance request validation", () => {
  it("accepts a schedule with one interval and rejects none, unknown types and extra fields", () => {
    const base = {
      type: { kind: "catalogue", key: "brake_fluid" },
      intervalKm: null,
      intervalMonths: 24,
      notes: "",
      baselineOn: null,
      baselineKm: null
    };
    expect(scheduleCreateSchema.parse(base)).toMatchObject({ notes: null, intervalMonths: 24 });
    expect(scheduleCreateSchema.safeParse({ ...base, intervalMonths: null }).success).toBe(false);
    expect(
      scheduleCreateSchema.safeParse({ ...base, type: { kind: "catalogue", key: "x" } }).success
    ).toBe(false);
    expect(scheduleCreateSchema.safeParse({ ...base, ownerId: key }).success).toBe(false);
    expect(scheduleCreateSchema.safeParse({ ...base, baselineOn: "2026-02-30" }).success).toBe(
      false
    );
  });

  it("validates events, work items, the optional expense and non-negative amounts", () => {
    const event = {
      occurredOn: "2026-05-02",
      odometerKm: 1,
      performer: null,
      notes: null,
      workItems: [{ description: "Synthetic", scheduleId: null, performed: true }],
      idempotencyKey: key,
      expense: { category: "maintenance", amountCents: null, description: null }
    };
    expect(serviceEventCreateSchema.parse(event).expense?.amountCents).toBeNull();
    expect(serviceEventCreateSchema.safeParse({ ...event, workItems: [] }).success).toBe(false);
    expect(serviceEventCreateSchema.safeParse({ ...event, odometerKm: -1 }).success).toBe(false);
    expect(
      serviceEventCreateSchema.safeParse({
        ...event,
        expense: { ...event.expense, amountCents: -1 }
      }).success
    ).toBe(false);
    expect(serviceEventCreateSchema.safeParse({ ...event, idempotencyKey: "nope" }).success).toBe(
      false
    );
    expect(
      expenseCreateSchema.safeParse({
        occurredOn: "2026-05-02",
        category: "track_days",
        amountCents: 0,
        description: null,
        eventId: null,
        idempotencyKey: key
      }).success
    ).toBe(true);
  });

  it("requires completion before an action item can reference a resolving event", () => {
    const item = {
      kind: "task",
      title: "Synthetic",
      status: "open",
      priority: "low",
      deadlineOn: null,
      estimatedCostCents: null,
      notes: null,
      resolvedByEventId: key,
      idempotencyKey: key
    };
    expect(actionItemCreateSchema.safeParse(item).success).toBe(false);
    expect(actionItemCreateSchema.safeParse({ ...item, status: "completed" }).success).toBe(true);
    expect(
      actionItemCreateSchema.safeParse({ ...item, resolvedByEventId: null, title: "  " }).success
    ).toBe(false);
  });

  it("parses History filters defensively", () => {
    expect(parseHistoryFilter({})).toEqual({ type: "all", category: null, from: null, to: null });
    expect(
      parseHistoryFilter({
        type: "events",
        category: "repairs",
        from: "2026-01-01",
        to: "2026-12-31"
      })
    ).toEqual({ type: "events", category: "repairs", from: "2026-01-01", to: "2026-12-31" });
    expect(
      parseHistoryFilter({ type: "drop", category: "x", from: "yesterday", to: ["a", "b"] })
    ).toEqual({
      type: "all",
      category: null,
      from: null,
      to: null
    });
  });

  it("separates the VIN confirmation flag from the strict vehicle fields", () => {
    const vehicle = {
      registrationNumber: null,
      vin: "wbavxnlk000000001",
      model: "Synthetic",
      chassis: null,
      modelYear: null,
      engine: null,
      fuelType: null,
      preferredFuelGrade: null,
      fuelTankLiters: null,
      acquiredOn: null,
      acquisitionKm: null,
      acquisitionPriceEurCents: null
    };
    const body = { ...vehicle, updatedAt: "2026-12-30T10:00:00.123Z" };
    expect(parseVehicleUpdate(body)).toMatchObject({
      updatedAt: new Date("2026-12-30T10:00:00.123Z"),
      confirmVinCorrection: false,
      input: { vin: "WBAVXNLK000000001" }
    });
    expect(parseVehicleUpdate({ ...body, confirmVinCorrection: true }).confirmVinCorrection).toBe(
      true
    );
    expect(() => parseVehicleUpdate({ ...body, confirmVinCorrection: "yes" })).toThrow();
    expect(() => parseVehicleUpdate({ ...body, ownerId: key })).toThrow();
    // An edit must name the version it was made from (M12h).
    expect(() => parseVehicleUpdate(vehicle)).toThrow();
  });
});

describe("M5c request validation", () => {
  const event = {
    occurredOn: "2026-05-02",
    odometerKm: 41_200,
    performer: null,
    notes: null,
    workItems: [{ description: "Synthetic", scheduleId: null, performed: true }],
    idempotencyKey: key,
    expense: { category: "maintenance", amountCents: 100, description: null }
  };

  it("keeps M5a create bodies valid with owner, exact and app defaults", () => {
    expect(serviceEventCreateSchema.parse(event)).toEqual({
      ...event,
      ownershipScope: "owner",
      occurredOnLatest: null,
      odometerPrecision: "exact",
      coverage: "none",
      source: "app",
      sourceReference: null,
      expense: { ...event.expense, amountPrecision: "exact" },
      confirmJump: false
    });
    expect(serviceEventCreateSchema.parse({ ...event, odometerKm: null })).toMatchObject({
      odometerPrecision: null
    });
    expect(
      expenseCreateSchema.parse({
        occurredOn: "2026-05-02",
        category: "other",
        amountCents: null,
        description: null,
        eventId: null,
        idempotencyKey: key
      })
    ).toMatchObject({
      occurredOnLatest: null,
      amountPrecision: "exact",
      tireSetId: null,
      modificationId: null,
      source: "app",
      sourceReference: null
    });
  });

  it("accepts the new fields and rejects inconsistent ones", () => {
    expect(
      serviceEventCreateSchema.parse({
        ...event,
        expense: null,
        ownershipScope: "previous_owner",
        occurredOnLatest: "2026-05-31",
        odometerPrecision: "approximate",
        coverage: "warranty"
      })
    ).toMatchObject({
      ownershipScope: "previous_owner",
      occurredOnLatest: "2026-05-31",
      odometerPrecision: "approximate",
      coverage: "warranty",
      source: "app"
    });
    const rejected = [
      { ...event, ownershipScope: "previous_owner" },
      { ...event, occurredOnLatest: "2026-05-01" },
      { ...event, odometerPrecision: null },
      { ...event, odometerKm: null, odometerPrecision: "exact" },
      { ...event, coverage: "manufacturer" },
      {
        ...event,
        expense: { ...event.expense, amountCents: null, amountPrecision: "approximate" }
      },
      // Provenance is never accepted from the browser.
      { ...event, source: "invoice" },
      { ...event, sourceReference: "Synthetic" }
    ];
    for (const body of rejected)
      expect(serviceEventCreateSchema.safeParse(body).success).toBe(false);
  });

  it("requires every editable M5c field on PATCH so nothing is silently reset", () => {
    const update = {
      ownershipScope: "owner",
      occurredOn: "2026-05-02",
      occurredOnLatest: null,
      odometerKm: 41_200,
      odometerPrecision: "approximate",
      performer: null,
      notes: null,
      coverage: "insurance",
      workItems: [{ description: "Synthetic", scheduleId: null, performed: true }]
    };
    expect(serviceEventUpdateSchema.parse(update)).toMatchObject({ coverage: "insurance" });
    for (const field of ["ownershipScope", "occurredOnLatest", "odometerPrecision", "coverage"]) {
      const { [field]: _omitted, ...rest } = update as Record<string, unknown>;
      void _omitted;
      expect(serviceEventUpdateSchema.safeParse(rest).success).toBe(false);
    }
    expect(serviceEventUpdateSchema.safeParse({ ...update, source: "invoice" }).success).toBe(
      false
    );
    const expense = {
      occurredOn: "2026-05-02",
      occurredOnLatest: null,
      category: "other",
      amountCents: 100,
      amountPrecision: "approximate",
      description: null,
      eventId: null,
      tireSetId: null,
      modificationId: null
    };
    expect(expenseUpdateSchema.parse(expense)).toMatchObject({ amountPrecision: "approximate" });
    // M9: the modification is an editable field too, so PATCH must send it.
    expect(expenseUpdateSchema.safeParse({ ...expense, modificationId: undefined }).success).toBe(
      false
    );
    expect(
      expenseUpdateSchema.safeParse({ ...expense, modificationId: "not-a-uuid" }).success
    ).toBe(false);
    // M6: the tire set is an editable field too, so PATCH must send it.
    expect(expenseUpdateSchema.safeParse({ ...expense, tireSetId: undefined }).success).toBe(false);
    expect(expenseUpdateSchema.safeParse({ ...expense, tireSetId: "not-a-uuid" }).success).toBe(
      false
    );
    expect(expenseUpdateSchema.safeParse({ ...expense, amountPrecision: undefined }).success).toBe(
      false
    );
    expect(expenseUpdateSchema.safeParse({ ...expense, amountCents: null }).success).toBe(false);
    expect(
      expenseUpdateSchema.safeParse({ ...expense, occurredOnLatest: "2026-05-01" }).success
    ).toBe(false);
  });
});

describe("History page query (M5d)", () => {
  const cursor = "h1_2026-02-01_1767225600000_event_00000000-0000-4000-8000-000000000001";

  it("defaults to the first page of 20 and reads the filters like the History page", () => {
    expect(
      parseHistoryPageQuery(new URLSearchParams("type=expenses&category=insurance&from=2025-01-01"))
    ).toEqual({
      ok: true,
      filter: { type: "expenses", category: "insurance", from: "2025-01-01", to: null },
      after: null,
      limit: 20
    });
    // Unknown filter values fall back to the defaults, exactly like the page URL.
    expect(parseHistoryPageQuery(new URLSearchParams("type=bogus&to=2025-02-30"))).toMatchObject({
      ok: true,
      filter: { type: "all", category: null, from: null, to: null }
    });
  });

  it("decodes a server-issued cursor and accepts limits from 1 to 100", () => {
    expect(parseHistoryPageQuery(new URLSearchParams({ cursor, limit: "100" }))).toEqual({
      ok: true,
      filter: { type: "all", category: null, from: null, to: null },
      after: {
        occurredOn: "2026-02-01",
        createdAtMs: 1_767_225_600_000,
        key: "event:00000000-0000-4000-8000-000000000001"
      },
      limit: 100
    });
    expect(parseHistoryPageQuery(new URLSearchParams({ limit: "1" }))).toMatchObject({
      ok: true,
      limit: 1
    });
  });

  it("rejects malformed cursors and limits", () => {
    expect(parseHistoryPageQuery(new URLSearchParams({ cursor: "page-2" }))).toEqual({
      ok: false,
      error: "invalid_cursor",
      message: "The page cursor is not valid."
    });
    for (const limit of ["0", "101", "-1", "2.5", "abc", "1e2", "0020"])
      expect(parseHistoryPageQuery(new URLSearchParams({ limit })), limit).toMatchObject({
        ok: false,
        error: "invalid_request"
      });
  });
});
