import { describe, expect, it } from "vitest";

import { healthAnswer } from "./health";

describe("health answer (M12a)", () => {
  it("is 200 ok when the query answers", async () => {
    expect(await healthAnswer(async () => ({ rows: [{ "?column?": 1 }] }))).toEqual({
      status: 200,
      body: { status: "ok" }
    });
  });

  it("is 503 without any detail when the query fails", async () => {
    const answer = await healthAnswer(async () => {
      throw new Error("password authentication failed for user mboard_app");
    });
    expect(answer).toEqual({ status: 503, body: { status: "unavailable" } });
    expect(JSON.stringify(answer)).not.toContain("mboard_app");
  });

  it("is 503 when the query hangs past the timeout", async () => {
    expect(await healthAnswer(() => new Promise(() => undefined), 20)).toEqual({
      status: 503,
      body: { status: "unavailable" }
    });
  });
});
