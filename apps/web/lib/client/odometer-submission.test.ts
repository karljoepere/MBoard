import { describe, expect, it, vi } from "vitest";

import {
  localDateTimeInputValue,
  odometerOutcomeMessage,
  odometerRequestBody,
  submitOdometerReading
} from "./odometer-submission";

describe("odometer request body", () => {
  it("produces the existing API body and leaves numeric validation to the server", () => {
    const body = odometerRequestBody("83978", "2026-11-28T14:09");
    expect(body?.km).toBe(83_978);
    expect(body?.measuredAt).toBe(new Date("2026-11-28T14:09").toISOString());
    expect(odometerRequestBody("-1", "2026-11-28T14:09")?.km).toBe(-1);
  });

  it("refuses missing kilometres or an unparseable time instead of inventing values", () => {
    expect(odometerRequestBody("", "2026-11-28T14:09")).toBeNull();
    expect(odometerRequestBody("10", "")).toBeNull();
  });

  it("formats a datetime-local default in local time", () => {
    const value = localDateTimeInputValue(new Date(2026, 10, 28, 9, 5));
    expect(value).toBe("2026-11-28T09:05");
  });
});

describe("odometer submission", () => {
  const body = { km: 10, measuredAt: "2026-11-28T12:00:00.000Z" };
  const respond = (status: number, payload: unknown) =>
    vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status }));

  it("posts to the existing owner-scoped vehicle route", async () => {
    const fetcher = respond(201, {
      data: { reviewStatus: "accepted" },
      meta: { duplicate: false }
    });
    expect(await submitOdometerReading("vehicle-a", body, fetcher)).toEqual({
      ok: true,
      outcome: "recorded"
    });
    expect(fetcher).toHaveBeenCalledWith("/api/v1/vehicles/vehicle-a/odometer-readings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  });

  it("reports idempotent replay and chronology review honestly", async () => {
    expect(
      await submitOdometerReading(
        "v",
        body,
        respond(200, { data: { reviewStatus: "accepted" }, meta: { duplicate: true } })
      )
    ).toEqual({ ok: true, outcome: "duplicate" });
    expect(
      await submitOdometerReading(
        "v",
        body,
        respond(201, { data: { reviewStatus: "needs_review" }, meta: { duplicate: false } })
      )
    ).toEqual({ ok: true, outcome: "needs_review" });
    expect(odometerOutcomeMessage("needs_review")).toMatch(/chronological review/);
  });

  it("surfaces server validation, missing vehicles and network failures as errors", async () => {
    expect(
      await submitOdometerReading("v", body, respond(400, { error: { code: "invalid_request" } }))
    ).toMatchObject({ ok: false, message: expect.stringMatching(/not saved/) });
    expect(await submitOdometerReading("v", body, respond(404, {}))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/no longer available/)
    });
    expect(
      await submitOdometerReading("v", body, vi.fn().mockRejectedValue(new Error("offline")))
    ).toMatchObject({ ok: false });
  });
});
