import { describe, expect, it } from "vitest";

import { bmwActionErrorText } from "./bmw-error";

describe("BMW UI error text", () => {
  it("shows both the sanitized actionable message and API error code", () => {
    expect(
      bmwActionErrorText({
        code: "bmw_container_required",
        message: "No compatible active BMW container is available."
      })
    ).toBe("No compatible active BMW container is available. (bmw_container_required)");
  });

  it("uses a safe fallback without rendering unknown values", () => {
    expect(bmwActionErrorText(undefined)).toBe("The BMW action could not be completed.");
  });
});
