import { describe, expect, it, vi } from "vitest";

import {
  actionItemBody,
  eventCreateBody,
  eventDetailsSet,
  expenseBody,
  expenseDetailsSet,
  parseEuroInput,
  scheduleCreateBody,
  scheduleFieldsBody,
  odometerForDate,
  scheduleResets,
  sendJson,
  serviceEventBody,
  vehicleApiPath,
  type ServiceEventDraft
} from "./maintenance-forms";
import { vehicleUpdateOutcome } from "./vehicle-update";

const draft = (overrides: Partial<ServiceEventDraft> = {}): ServiceEventDraft => ({
  previousOwner: false,
  occurredOn: "2026-05-02",
  dateApproximate: false,
  occurredOnLatest: "",
  odometerKm: " 41200 ",
  odometerApproximate: false,
  performer: "  ",
  notes: "",
  coverage: "none",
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
        ownershipScope: "owner",
        occurredOn: "2026-05-02",
        occurredOnLatest: null,
        odometerKm: 41_200,
        odometerPrecision: "exact",
        performer: null,
        notes: null,
        coverage: "none",
        workItems: [
          { description: "Oil and filter", scheduleId: "s-oil", performed: true },
          { description: "Plugs inspected", scheduleId: "s-plugs", performed: false }
        ]
      }
    });
    expect(serviceEventBody(draft({ odometerKm: "" }))).toMatchObject({
      ok: true,
      value: { odometerKm: null, odometerPrecision: null }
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
        {
          record: false,
          category: "maintenance",
          amount: "1",
          amountApproximate: false,
          description: ""
        },
        key
      )
    ).toMatchObject({ ok: true, value: { idempotencyKey: key, expense: null } });
    expect(
      eventCreateBody(
        draft(),
        {
          record: true,
          category: "repairs",
          amount: "",
          amountApproximate: false,
          description: " Shop "
        },
        key
      )
    ).toMatchObject({
      ok: true,
      value: {
        expense: {
          category: "repairs",
          amountCents: null,
          amountPrecision: "exact",
          description: "Shop"
        }
      }
    });
    expect(
      eventCreateBody(
        draft(),
        {
          record: true,
          category: "maintenance",
          amount: "x",
          amountApproximate: false,
          description: ""
        },
        key
      ).ok
    ).toBe(false);
  });

  it("previews only performed, linked work items as schedule resets", () => {
    const schedules = [
      { id: "s-oil", name: "Engine oil and filter" },
      { id: "s-plugs", name: "Spark plugs", lastDone: null }
    ];
    const workItems = [
      { description: "a", scheduleId: "s-oil", performed: true },
      { description: "b", scheduleId: "s-oil", performed: true },
      { description: "c", scheduleId: "s-plugs", performed: false },
      { description: "d", scheduleId: "s-unknown", performed: true }
    ];
    expect(scheduleResets({ occurredOn: "2026-05-02", workItems }, schedules)).toEqual({
      reset: ["Engine oil and filter"],
      doneLater: []
    });
  });

  it("doesn't promise a reset when the schedule was done later (4.18)", () => {
    const workItems = [{ description: "Oil", scheduleId: "s-oil", performed: true }];
    const event = { occurredOn: "2026-05-02", workItems };
    const oil = (on: string, eventId: string | null) => [
      { id: "s-oil", name: "Oil", lastDone: { on, eventId } }
    ];
    const later = { reset: [], doneLater: [{ name: "Oil", on: "2026-08-01" }] };
    expect(scheduleResets(event, oil("2026-08-01", "e-2"))).toEqual(later);
    expect(scheduleResets(event, oil("2026-08-01", null))).toEqual(later);
    // The event being edited is moved back itself.
    expect(scheduleResets(event, oil("2026-08-01", "e-2"), "e-2").reset).toEqual(["Oil"]);
    expect(scheduleResets(event, oil("2026-05-02", "e-3")).reset).toEqual(["Oil"]);
  });

  it("asks for the description of an item with a schedule instead of dropping it (4.18)", () => {
    expect(
      serviceEventBody(
        draft({
          workItems: [
            { key: "a", description: "Oil", scheduleId: "", performed: true },
            { key: "b", description: "  ", scheduleId: "s-oil", performed: true }
          ]
        })
      )
    ).toMatchObject({ ok: false, message: expect.stringMatching(/linked to a schedule/) });
  });

  it("clears the prefilled kilometres when another day is chosen (4.18)", () => {
    const latest = { km: 84_100, day: "2026-12-28" };
    const today = "2026-12-30";
    const prefilled = { km: "84100", cleared: false };
    const cleared = odometerForDate(prefilled, latest, today, "2026-04-02");
    expect(cleared).toEqual({ km: "", cleared: true });
    // The reading's own day and today keep it, and choosing one again brings it back.
    expect(odometerForDate(prefilled, latest, today, "2026-12-28")).toEqual(prefilled);
    expect(odometerForDate(cleared, latest, today, today)).toEqual(prefilled);
    // A typed value always stays.
    const typed = { km: "61000", cleared: false };
    expect(odometerForDate(typed, latest, today, "2026-04-02")).toEqual(typed);
    expect(odometerForDate({ km: "", cleared: false }, null, today, "2026-04-02").km).toBe("");
  });
});

describe("expense, schedule and action item request shaping", () => {
  it("shapes a standalone or linked expense", () => {
    expect(
      expenseBody({
        occurredOn: "2026-03-01",
        dateApproximate: false,
        occurredOnLatest: "",
        category: "insurance",
        amount: "",
        amountApproximate: false,
        description: "",
        eventId: "",
        tireSetId: "",
        modificationId: ""
      })
    ).toEqual({
      ok: true,
      value: {
        occurredOn: "2026-03-01",
        occurredOnLatest: null,
        category: "insurance",
        amountCents: null,
        amountPrecision: "exact",
        description: null,
        eventId: null,
        tireSetId: null,
        modificationId: null
      }
    });
    expect(
      expenseBody({
        occurredOn: "2026-03-01",
        dateApproximate: false,
        occurredOnLatest: "",
        category: "repairs",
        amount: "10",
        amountApproximate: false,
        description: "",
        eventId: "e1",
        tireSetId: "t1",
        modificationId: ""
      })
    ).toMatchObject({ ok: true, value: { amountCents: 1_000, eventId: "e1", tireSetId: "t1" } });
  });

  it("sends the modification link, but never for a fuel expense (M9)", () => {
    const draft = {
      occurredOn: "2026-03-01",
      dateApproximate: false,
      occurredOnLatest: "",
      category: "other" as const,
      amount: "1500",
      amountApproximate: false,
      description: "",
      eventId: "",
      tireSetId: "",
      modificationId: "m1"
    };
    expect(expenseBody(draft)).toMatchObject({
      ok: true,
      value: { modificationId: "m1", tireSetId: null }
    });
    expect(expenseBody({ ...draft, category: "fuel" })).toMatchObject({
      ok: true,
      value: { modificationId: null }
    });
    expect(expenseDetailsSet(draft)).toBe(true);
    expect(expenseDetailsSet({ ...draft, category: "fuel" })).toBe(false);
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
    ).toEqual({
      ok: true,
      status: 201,
      data: { id: "1" },
      duplicate: false,
      meta: { duplicate: false }
    });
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
      message: "Confirm.",
      detail: {}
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

describe("vehicle update outcomes", () => {
  const updatedAt = "2026-12-30T10:00:00.000Z";
  const send = async (status: number, code?: string, message?: string) =>
    vehicleUpdateOutcome(
      await sendJson<{ updatedAt: string }>(
        "/x",
        "PATCH",
        {},
        async () =>
          new Response(
            JSON.stringify(code ? { error: { code, message } } : { data: { updatedAt } }),
            { status }
          )
      )
    );

  it("distinguishes a locked VIN from a correction that needs confirmation", async () => {
    expect(await send(200)).toEqual({ kind: "saved", updatedAt });
    expect(await send(409, "vin_locked", "x")).toEqual({
      kind: "failed",
      code: "vin_locked",
      message: "This VIN was verified by BMW. To track a different car, add it as a new vehicle."
    });
    expect(await send(409, "vin_correction_confirmation_required")).toEqual({
      kind: "confirmation_required"
    });
  });

  it("reports a change made elsewhere, invalid values and a dropped connection", async () => {
    expect(
      await send(409, "record_changed", "This record was changed elsewhere. Reload it.")
    ).toMatchObject({
      kind: "failed",
      code: "record_changed",
      message: "This record was changed elsewhere. Reload it."
    });
    expect(await send(400, "invalid_request")).toMatchObject({ kind: "failed" });
    expect(
      vehicleUpdateOutcome(
        await sendJson("/x", "PATCH", {}, async () => Promise.reject(new Error("offline")))
      )
    ).toMatchObject({
      kind: "failed",
      message: expect.stringMatching(/Check your connection and try again/)
    });
  });
});

describe("M5c form shaping", () => {
  const key = "00000000-0000-4000-8000-000000000009";
  const cost = {
    record: true,
    category: "maintenance" as const,
    amount: "1040",
    amountApproximate: true,
    description: ""
  };

  it("shapes approximate dates, odometers, coverage and amounts", () => {
    expect(
      eventCreateBody(
        draft({
          dateApproximate: true,
          occurredOn: "2024-12-01",
          occurredOnLatest: "2024-12-31",
          odometerApproximate: true,
          coverage: "warranty"
        }),
        cost,
        key
      )
    ).toMatchObject({
      ok: true,
      value: {
        ownershipScope: "owner",
        occurredOn: "2024-12-01",
        occurredOnLatest: "2024-12-31",
        odometerKm: 41_200,
        odometerPrecision: "approximate",
        coverage: "warranty",
        expense: { amountCents: 104_000, amountPrecision: "approximate" }
      }
    });
    // Without "Approximate date" a stale latest date is never sent.
    expect(serviceEventBody(draft({ occurredOnLatest: "2026-06-01" }))).toMatchObject({
      ok: true,
      value: { occurredOnLatest: null }
    });
  });

  it("requires the values an approximation needs", () => {
    expect(serviceEventBody(draft({ dateApproximate: true, occurredOnLatest: "" }))).toEqual({
      ok: false,
      message: "Enter the latest possible date, or clear Approximate date."
    });
    expect(
      serviceEventBody(draft({ dateApproximate: true, occurredOnLatest: "2026-05-01" }))
    ).toEqual({
      ok: false,
      message: "The latest possible date cannot be before the earliest date."
    });
    expect(serviceEventBody(draft({ odometerApproximate: true, odometerKm: "" }))).toEqual({
      ok: false,
      message: "Enter the approximate odometer reading, or clear Approximate odometer."
    });
    expect(eventCreateBody(draft(), { ...cost, amount: "" }, key)).toEqual({
      ok: false,
      message: "Enter the approximate amount, or clear Approximate amount."
    });
  });

  it("never sends a cost for a previous owner's work", () => {
    expect(eventCreateBody(draft({ previousOwner: true }), cost, key)).toMatchObject({
      ok: true,
      value: { ownershipScope: "previous_owner", expense: null }
    });
  });

  it("opens More details only when one of its fields is set", () => {
    expect(eventDetailsSet(draft())).toBe(false);
    expect(eventDetailsSet(draft({ coverage: "insurance" }))).toBe(true);
    expect(eventDetailsSet(draft({ previousOwner: true }))).toBe(true);
    const expense = {
      occurredOn: "2026-03-01",
      dateApproximate: false,
      occurredOnLatest: "",
      category: "other" as const,
      amount: "10",
      amountApproximate: false,
      description: "",
      eventId: "",
      tireSetId: "",
      modificationId: ""
    };
    expect(expenseDetailsSet(expense)).toBe(false);
    expect(expenseDetailsSet({ ...expense, amountApproximate: true })).toBe(true);
    expect(expenseDetailsSet({ ...expense, tireSetId: "t1" })).toBe(true);
    expect(
      expenseBody({
        ...expense,
        dateApproximate: true,
        occurredOn: "2025-03-01",
        occurredOnLatest: "2025-05-31",
        amountApproximate: true
      })
    ).toMatchObject({
      ok: true,
      value: { occurredOnLatest: "2025-05-31", amountCents: 1_000, amountPrecision: "approximate" }
    });
  });
});
