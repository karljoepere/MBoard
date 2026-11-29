import { describe, expect, it } from "vitest";

import {
  actionItemCreateSchema,
  expenseCreateSchema,
  parseHistoryFilter,
  scheduleCreateSchema,
  serviceEventCreateSchema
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
    expect(parseVehicleUpdate(vehicle)).toMatchObject({
      confirmVinCorrection: false,
      input: { vin: "WBAVXNLK000000001" }
    });
    expect(
      parseVehicleUpdate({ ...vehicle, confirmVinCorrection: true }).confirmVinCorrection
    ).toBe(true);
    expect(() => parseVehicleUpdate({ ...vehicle, confirmVinCorrection: "yes" })).toThrow();
    expect(() => parseVehicleUpdate({ ...vehicle, ownerId: key })).toThrow();
  });
});
