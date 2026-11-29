import { describe, expect, it, vi } from "vitest";

import {
  actionItemBody,
  eventCreateBody,
  expenseBody,
  parseEuroInput,
  scheduleCreateBody,
  scheduleFieldsBody,
  schedulesToReset,
  sendJson,
  serviceEventBody,
  vehicleApiPath,
  type ServiceEventDraft
} from "./maintenance-forms";
import { VIN_LOCKED_UI_MESSAGE, vehicleUpdateOutcome } from "./vehicle-update";

const draft = (overrides: Partial<ServiceEventDraft> = {}): ServiceEventDraft => ({
  occurredOn: "2026-05-02",
  odometerKm: " 41200 ",
  performer: "  ",
  notes: "",
  workItems: [
    { key: "a", description: " Oil and filter ", scheduleId: "s-oil", performed: true },
    { key: "b", description: "", scheduleId: "", performed: true },
    { key: "c", description: "Plugs inspected", scheduleId: "s-plugs", performed: false }
  ],
  ...overrides
});

describe("money and number parsing", () => {
  it("parses euro text to cents and keeps empty as unknown, never zero", () => {
    expect(parseEuroInput("")).toEqual({ ok: true, value: null });
    expect(parseEuroInput("  ")).toEqual({ ok: true, value: null });
    expect(parseEuroInput("0")).toEqual({ ok: true, value: 0 });
    expect(parseEuroInput("149,9")).toEqual({ ok: true, value: 14_990 });
    expect(parseEuroInput("149.95")).toEqual({ ok: true, value: 14_995 });
    expect(parseEuroInput("0.07")).toEqual({ ok: true, value: 7 });
    for (const invalid of ["-5", "1.234", "abc", "1e3"])
      expect(parseEuroInput(invalid).ok).toBe(false);
  });
});

describe("service event request shaping", () => {
  it("trims text, drops blank work items, keeps unknown odometer as null and links schedules", () => {
    expect(serviceEventBody(draft())).toEqual({
      ok: true,
      value: {
        occurredOn: "2026-05-02",
        odometerKm: 41_200,
        performer: null,
        notes: null,
        workItems: [
          { description: "Oil and filter", scheduleId: "s-oil", performed: true },
          { description: "Plugs inspected", scheduleId: "s-plugs", performed: false }
        ]
      }
    });
    expect(serviceEventBody(draft({ odometerKm: "" }))).toMatchObject({
      ok: true,
      value: { odometerKm: null }
    });
  });

  it("requires a date and at least one described work item", () => {
    expect(serviceEventBody(draft({ occurredOn: "" })).ok).toBe(false);
    expect(
      serviceEventBody(
        draft({ workItems: [{ key: "x", description: " ", scheduleId: "", performed: true }] })
      )
    ).toEqual({ ok: false, message: "Add at least one work item with a description." });
    expect(serviceEventBody(draft({ odometerKm: "12.5" })).ok).toBe(false);
  });

  it("adds one optional expense with an unknown amount allowed", () => {
    const key = "00000000-0000-4000-8000-000000000009";
    expect(
      eventCreateBody(
        draft(),
        { record: false, category: "maintenance", amount: "1", description: "" },
        key
      )
    ).toMatchObject({ ok: true, value: { idempotencyKey: key, expense: null } });
    expect(
      eventCreateBody(
        draft(),
        { record: true, category: "repairs", amount: "", description: " Shop " },
        key
      )
    ).toMatchObject({
      ok: true,
      value: { expense: { category: "repairs", amountCents: null, description: "Shop" } }
    });
    expect(
      eventCreateBody(
        draft(),
        { record: true, category: "maintenance", amount: "x", description: "" },
        key
      ).ok
    ).toBe(false);
  });

  it("previews only performed, linked work items as schedule resets", () => {
    const schedules = [
      { id: "s-oil", name: "Engine oil and filter" },
      { id: "s-plugs", name: "Spark plugs" }
    ];
    expect(schedulesToReset(draft().workItems, schedules)).toEqual(["Engine oil and filter"]);
    expect(
      schedulesToReset(
        [
          { key: "1", description: "a", scheduleId: "s-oil", performed: true },
          { key: "2", description: "b", scheduleId: "s-oil", performed: true },
          { key: "3", description: "c", scheduleId: "s-unknown", performed: true }
        ],
        schedules
      )
    ).toEqual(["Engine oil and filter"]);
  });
});

describe("expense, schedule and action item request shaping", () => {
  it("shapes a standalone or linked expense", () => {
    expect(
      expenseBody({
        occurredOn: "2026-03-01",
        category: "insurance",
        amount: "",
        description: "",
        eventId: ""
      })
    ).toEqual({
      ok: true,
      value: {
        occurredOn: "2026-03-01",
        category: "insurance",
        amountCents: null,
        description: null,
        eventId: null
      }
    });
    expect(
      expenseBody({
        occurredOn: "2026-03-01",
        category: "repairs",
        amount: "10",
        description: "",
        eventId: "e1"
      })
    ).toMatchObject({ ok: true, value: { amountCents: 1_000, eventId: "e1" } });
  });

  it("requires at least one interval and keeps the baseline optional", () => {
    const empty = { intervalKm: "", intervalMonths: "", notes: "", baselineOn: "", baselineKm: "" };
    expect(scheduleFieldsBody(empty).ok).toBe(false);
    expect(scheduleFieldsBody({ ...empty, intervalMonths: "18" })).toEqual({
      ok: true,
      value: {
        intervalKm: null,
        intervalMonths: 18,
        notes: null,
        baselineOn: null,
        baselineKm: null
      }
    });
    expect(scheduleFieldsBody({ ...empty, intervalKm: "0" }).ok).toBe(false);
    expect(scheduleFieldsBody({ ...empty, intervalMonths: "601" }).ok).toBe(false);
    expect(
      scheduleFieldsBody({
        ...empty,
        intervalKm: "7000",
        baselineOn: "2026-01-04",
        baselineKm: "12000"
      })
    ).toMatchObject({ ok: true, value: { baselineOn: "2026-01-04", baselineKm: 12_000 } });
    expect(
      scheduleCreateBody({ kind: "new_custom", name: "  " }, { ...empty, intervalKm: "1" }).ok
    ).toBe(false);
    expect(
      scheduleCreateBody(
        { kind: "new_custom", name: " Synthetic clean " },
        { ...empty, intervalKm: "1" }
      )
    ).toMatchObject({ ok: true, value: { type: { kind: "new_custom", name: "Synthetic clean" } } });
  });

  it("only links a resolving event to a completed action item", () => {
    const base = {
      kind: "issue" as const,
      title: " Rattle ",
      status: "open" as const,
      priority: "high" as const,
      deadlineOn: "",
      estimatedCost: "80",
      notes: "",
      resolvedByEventId: ""
    };
    expect(actionItemBody(base)).toEqual({
      ok: true,
      value: {
        kind: "issue",
        title: "Rattle",
        status: "open",
        priority: "high",
        deadlineOn: null,
        estimatedCostCents: 8_000,
        notes: null,
        resolvedByEventId: null
      }
    });
    expect(actionItemBody({ ...base, resolvedByEventId: "e1" }).ok).toBe(false);
    expect(actionItemBody({ ...base, status: "completed", resolvedByEventId: "e1" })).toMatchObject(
      {
        ok: true,
        value: { resolvedByEventId: "e1" }
      }
    );
    expect(actionItemBody({ ...base, title: "" }).ok).toBe(false);
  });
});

describe("API helpers", () => {
  it("encodes vehicle API paths", () => {
    expect(vehicleApiPath("v 1", "service-events", "e/1")).toBe(
      "/api/v1/vehicles/v%201/service-events/e%2F1"
    );
  });

  it("normalizes success, duplicate replay, server messages and network failure", async () => {
    const respond = (status: number, body: unknown) =>
      vi.fn(async () => new Response(JSON.stringify(body), { status }));
    expect(
      await sendJson(
        "/x",
        "POST",
        {},
        respond(201, { data: { id: "1" }, meta: { duplicate: false } })
      )
    ).toEqual({ ok: true, status: 201, data: { id: "1" }, duplicate: false });
    expect(
      await sendJson(
        "/x",
        "POST",
        {},
        respond(200, { data: { id: "1" }, meta: { duplicate: true } })
      )
    ).toMatchObject({ ok: true, duplicate: true });
    expect(
      await sendJson(
        "/x",
        "DELETE",
        undefined,
        respond(409, {
          error: { code: "linked_expenses_confirmation_required", message: "Confirm." }
        })
      )
    ).toEqual({
      ok: false,
      status: 409,
      code: "linked_expenses_confirmation_required",
      message: "Confirm."
    });
    expect(
      await sendJson("/x", "PATCH", {}, respond(404, { error: { code: "not_found" } }))
    ).toMatchObject({
      ok: false,
      message: "This record or vehicle is no longer available."
    });
    expect(
      await sendJson(
        "/x",
        "POST",
        {},
        vi.fn(async () => Promise.reject(new Error("offline")))
      )
    ).toMatchObject({ ok: false, code: "network" });
  });
});

describe("vehicle update VIN outcomes", () => {
  const response = (status: number, code?: string) =>
    new Response(JSON.stringify(code ? { error: { code } } : { data: {} }), { status });

  it("distinguishes a locked VIN from a correction that needs confirmation", async () => {
    expect(await vehicleUpdateOutcome(response(200))).toBe("saved");
    expect(await vehicleUpdateOutcome(response(409, "vin_locked"))).toBe("vin_locked");
    expect(await vehicleUpdateOutcome(response(409, "vin_correction_confirmation_required"))).toBe(
      "confirmation_required"
    );
    expect(await vehicleUpdateOutcome(response(400, "invalid_request"))).toBe("failed");
    expect(await vehicleUpdateOutcome(null)).toBe("failed");
    expect(VIN_LOCKED_UI_MESSAGE).toBe(
      "This VIN was verified by BMW. To track a different car, add it as a new vehicle."
    );
  });
});
