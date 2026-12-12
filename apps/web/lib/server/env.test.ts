import { describe, expect, it } from "vitest";

import {
  SIGN_IN_RATE_LIMIT_MAX,
  VERIFY_EMAIL_RATE_LIMIT_MAX,
  readServerEnvironment,
  signInRateLimitMax,
  verifyEmailRateLimitMax
} from "./env";

const baseEnvironment = {
  APP_ENV: "development",
  APP_BASE_URL: "http://127.0.0.1:3000",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  BETTER_AUTH_SECRET: "development-auth-secret-with-more-than-32-characters",
  DATABASE_URL: "postgres://runtime:password@127.0.0.1:54329/mboard_dev",
  EMAIL_DELIVERY_MODE: "capture",
  EMAIL_FROM: "MBoard Local <no-reply@mboard.local>",
  MBOARD_INTERNAL_AUTH_SECRET: "development-internal-secret-with-more-than-32-characters",
  TRUST_PROXY_HEADERS: "false"
} as const;

describe("server environment security boundaries", () => {
  it("requires loopback URLs whenever secret-bearing email capture is enabled", () => {
    expect(() =>
      readServerEnvironment({ ...baseEnvironment, APP_BASE_URL: "http://192.0.2.10:3000" })
    ).toThrow(/loopback/i);
    expect(() =>
      readServerEnvironment({ ...baseEnvironment, BETTER_AUTH_URL: "http://0.0.0.0:3000" })
    ).toThrow(/loopback/i);
  });

  it("derives effective test secrets distinct from development without rotating local files", () => {
    const development = readServerEnvironment(baseEnvironment);
    const test = readServerEnvironment({
      ...baseEnvironment,
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3100",
      BETTER_AUTH_URL: "http://127.0.0.1:3100"
    });
    expect(test.BETTER_AUTH_SECRET).not.toBe(development.BETTER_AUTH_SECRET);
    expect(test.MBOARD_INTERNAL_AUTH_SECRET).not.toBe(development.MBOARD_INTERNAL_AUTH_SECRET);
  });

  it("refuses forwarded IP trust without an explicit proxy allowlist", () => {
    expect(() =>
      readServerEnvironment({ ...baseEnvironment, TRUST_PROXY_HEADERS: "true" })
    ).toThrow(/proxy CIDRs/i);
  });

  it("refuses production email capture even on a loopback URL", () => {
    expect(() =>
      readServerEnvironment({
        ...baseEnvironment,
        APP_ENV: "production",
        APP_BASE_URL: "https://localhost:3000",
        BETTER_AUTH_URL: "https://localhost:3000"
      })
    ).toThrow(/capture/i);
  });

  it("fails closed unless personal BMW access is complete and local-development only", () => {
    expect(() =>
      readServerEnvironment({ ...baseEnvironment, BMW_PERSONAL_ENABLED: "true" })
    ).toThrow(/personal BMW/i);
    expect(() =>
      readServerEnvironment({
        ...baseEnvironment,
        APP_ENV: "test",
        APP_BASE_URL: "http://127.0.0.1:3100",
        BETTER_AUTH_URL: "http://127.0.0.1:3100",
        BMW_PROVIDER: "personal",
        BMW_PERSONAL_ENABLED: "true",
        BMW_ALLOWED_OWNER_EMAIL: "owner@example.invalid",
        BMW_PERSONAL_CLIENT_ID: "synthetic-client",
        BMW_STREAMING_USERNAME: "synthetic-stream",
        BMW_ENCRYPTION_ACTIVE_VERSION: "1",
        BMW_ENCRYPTION_KEYS: "1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
      })
    ).toThrow(/local development/i);
  });

  it("validates the private storage directory and keeps the test quota test-only", () => {
    expect(readServerEnvironment(baseEnvironment).storageDirectory).toMatch(/\.mboard-storage$/);
    expect(() =>
      readServerEnvironment({ ...baseEnvironment, MBOARD_STORAGE_DIR: "apps/web/public/files" })
    ).toThrow(/statically served/);
    expect(() =>
      readServerEnvironment({ ...baseEnvironment, MBOARD_TEST_ATTACHMENT_QUOTA_BYTES: "1000" })
    ).toThrow(/test-only attachment quota/);
    const test = readServerEnvironment({
      ...baseEnvironment,
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3100",
      BETTER_AUTH_URL: "http://127.0.0.1:3100",
      MBOARD_TEST_ATTACHMENT_QUOTA_BYTES: "1000"
    });
    expect(test.MBOARD_TEST_ATTACHMENT_QUOTA_BYTES).toBe(1000);
  });

  it("honours the sign-in rate-limit override only with APP_ENV=test (M5d)", () => {
    const testEnvironment = {
      ...baseEnvironment,
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3100",
      BETTER_AUTH_URL: "http://127.0.0.1:3100"
    } as const;
    expect(SIGN_IN_RATE_LIMIT_MAX).toBe(100);
    expect(signInRateLimitMax(readServerEnvironment(testEnvironment))).toBe(100);
    expect(
      signInRateLimitMax(
        readServerEnvironment({ ...testEnvironment, MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX: "1000" })
      )
    ).toBe(1000);
    expect(() =>
      readServerEnvironment({ ...testEnvironment, MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX: "lots" })
    ).toThrow(/test-only sign-in rate limit/);
    // Development parses the variable but ignores it.
    expect(
      signInRateLimitMax(
        readServerEnvironment({ ...baseEnvironment, MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX: "1000" })
      )
    ).toBe(100);
    // Production ignores it, whatever its value.
    for (const value of ["1000", "999999", "lots", ""])
      expect(
        signInRateLimitMax({ APP_ENV: "production", MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX: value })
      ).toBe(100);
  });

  it("honours the email-verification rate-limit override only with APP_ENV=test (M11b)", () => {
    const testEnvironment = {
      ...baseEnvironment,
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3100",
      BETTER_AUTH_URL: "http://127.0.0.1:3100"
    } as const;
    const name = "MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX";
    expect(VERIFY_EMAIL_RATE_LIMIT_MAX).toBe(100);
    expect(verifyEmailRateLimitMax(readServerEnvironment(testEnvironment))).toBe(100);
    expect(
      verifyEmailRateLimitMax(readServerEnvironment({ ...testEnvironment, [name]: "1000" }))
    ).toBe(1000);
    expect(() => readServerEnvironment({ ...testEnvironment, [name]: "0" })).toThrow(
      /test-only email-verification rate limit/
    );
    expect(
      verifyEmailRateLimitMax(readServerEnvironment({ ...baseEnvironment, [name]: "1000" }))
    ).toBe(100);
    for (const value of ["1000", "lots", ""])
      expect(verifyEmailRateLimitMax({ APP_ENV: "production", [name]: value })).toBe(100);
  });
});
