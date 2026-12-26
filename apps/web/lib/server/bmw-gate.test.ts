import { describe, expect, it } from "vitest";

import {
  mockBmwConnectionAllowedForEnvironment,
  personalBmwAccessAllowedForEnvironment
} from "./bmw-gate";

const owner = {
  userId: "00000000-0000-4000-8000-000000000001",
  role: "member" as const,
  email: "owner@example.invalid"
};

describe("personal BMW owner gate", () => {
  it("requires both explicit activation and the exact configured owner email", () => {
    expect(
      personalBmwAccessAllowedForEnvironment(owner, {
        BMW_PERSONAL_ENABLED: true,
        BMW_ALLOWED_OWNER_EMAIL: "owner@example.invalid"
      })
    ).toBe(true);
    expect(
      personalBmwAccessAllowedForEnvironment(owner, {
        BMW_PERSONAL_ENABLED: false,
        BMW_ALLOWED_OWNER_EMAIL: "owner@example.invalid"
      })
    ).toBe(false);
    expect(
      personalBmwAccessAllowedForEnvironment(owner, {
        BMW_PERSONAL_ENABLED: true,
        BMW_ALLOWED_OWNER_EMAIL: "someone-else@example.invalid"
      })
    ).toBe(false);
  });

  it("does not let the administrator role bypass the owner allowlist", () => {
    expect(
      personalBmwAccessAllowedForEnvironment(
        { ...owner, role: "administrator", email: "admin@example.invalid" },
        {
          BMW_PERSONAL_ENABLED: true,
          BMW_ALLOWED_OWNER_EMAIL: "owner@example.invalid"
        }
      )
    ).toBe(false);
  });
});

describe("synthetic mock connection (M12c)", () => {
  it("is offered in development and test and not in production", () => {
    expect(mockBmwConnectionAllowedForEnvironment({ APP_ENV: "development" })).toBe(true);
    expect(mockBmwConnectionAllowedForEnvironment({ APP_ENV: "test" })).toBe(true);
    expect(mockBmwConnectionAllowedForEnvironment({ APP_ENV: "production" })).toBe(false);
  });
});
