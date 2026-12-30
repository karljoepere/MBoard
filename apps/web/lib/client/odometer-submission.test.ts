import { describe, expect, it, vi } from "vitest";

import {
  odometerJumpQuestion,
  odometerOutcomeMessage,
  odometerRequestBody,
  odometerTimeNow,
  submitOdometerReading
} from "./odometer-submission";

describe("odometer request body", () => {
  it("produces the existing API body and leaves numeric validation to the server", () => {
    const body = odometerRequestBody("83978", "2026-11-28T14:09");
    expect(body?.km).toBe(83_978);
    // Tallinn time, whatever the browser's zone is: UTC+2 in winter, UTC+3 in summer.
    expect(body?.measuredAt).toBe("2026-11-28T12:09:00.000Z");
    expect(odometerRequestBody("1", "2026-07-01T14:09")?.measuredAt).toBe(
      "2026-07-01T11:09:00.000Z"
    );
    expect(odometerRequestBody("-1", "2026-11-28T14:09")?.km).toBe(-1);
  });

  it("refuses missing kilometres or an unparseable time instead of inventing values", () => {
    expect(odometerRequestBody("", "2026-11-28T14:09")).toBeNull();
    expect(odometerRequestBody("10", "")).toBeNull();
  });

  it("starts at the current Tallinn time", () => {
    expect(odometerTimeNow(new Date("2026-11-28T07:05:30Z"))).toBe("2026-11-28T09:05");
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
    ).toEqual({
      ok: false,
      message: "The request could not be sent. Check your connection and try again."
    });
  });

  it("asks before a jump and sends the confirmation only after it", async () => {
    const jump = {
      differenceKm: 758_000,
      lastKm: 84_100,
      lastMeasuredAt: "2026-11-27T12:00:00.000Z"
    };
    const refused = respond(409, {
      error: { code: "odometer_jump_confirmation_required", message: "…", detail: { jump } }
    });
    expect(await submitOdometerReading("v", body, refused)).toEqual({ ok: false, jump });
    expect(odometerJumpQuestion(jump)).toBe(
      "That's 758,000 km more than the last reading. Save anyway?"
    );
    const confirmed = respond(201, { data: { reviewStatus: "accepted" }, meta: {} });
    await submitOdometerReading("v", { ...body, confirmJump: true }, confirmed);
    expect(JSON.parse(confirmed.mock.calls[0]?.[1].body)).toEqual({ ...body, confirmJump: true });
  });

  it("says that the same reading is marked as wrong", async () => {
    const result = await submitOdometerReading(
      "v",
      body,
      respond(200, { data: { reviewStatus: "rejected" }, meta: { duplicate: true } })
    );
    expect(result).toEqual({ ok: true, outcome: "rejected" });
    expect(odometerOutcomeMessage("rejected")).toMatch(/marked as wrong/);
  });
});
