import { describe, expect, it } from "vitest";

import {
  SIGN_IN_RATE_LIMIT_MAX,
  VERIFY_EMAIL_RATE_LIMIT_MAX,
  isCidr,
  readServerEnvironment,
  signInRateLimitMax,
  TWO_FACTOR_RATE_LIMITS,
  trustedProxyList,
  twoFactorIssuer,
  twoFactorRateLimits,
  verifyEmailRateLimitMax
} from "./env";
import { mockBmwConnectionAllowedForEnvironment } from "./bmw-gate";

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

  it("limits the two-factor routes per minute, raised only with APP_ENV=test (M12b)", () => {
    const testEnvironment = {
      ...baseEnvironment,
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3100",
      BETTER_AUTH_URL: "http://127.0.0.1:3100"
    } as const;
    const name = "MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX";
    // Mistyping a code twice and retyping it stays well inside the limit.
    expect(TWO_FACTOR_RATE_LIMITS["/two-factor/verify-totp"]).toEqual({ max: 10, window: 60 });
    expect(TWO_FACTOR_RATE_LIMITS["/two-factor/verify-backup-code"]).toEqual({
      max: 10,
      window: 60
    });
    for (const path of [
      "/two-factor/enable",
      "/two-factor/disable",
      "/two-factor/generate-backup-codes"
    ] as const)
      expect(TWO_FACTOR_RATE_LIMITS[path]).toEqual({ max: 5, window: 60 });
    expect(twoFactorRateLimits(readServerEnvironment(testEnvironment))).toEqual(
      TWO_FACTOR_RATE_LIMITS
    );
    const raised = twoFactorRateLimits(
      readServerEnvironment({ ...testEnvironment, [name]: "500" })
    );
    expect(Object.values(raised).every(({ max, window }) => max === 500 && window === 60)).toBe(
      true
    );
    expect(() => readServerEnvironment({ ...testEnvironment, [name]: "0" })).toThrow(
      /test-only two-factor rate limit/
    );
    expect(
      twoFactorRateLimits(readServerEnvironment({ ...baseEnvironment, [name]: "500" }))
    ).toEqual(TWO_FACTOR_RATE_LIMITS);
    for (const value of ["500", "lots", ""])
      expect(twoFactorRateLimits({ APP_ENV: "production", [name]: value })).toEqual(
        TWO_FACTOR_RATE_LIMITS
      );
  });

  it("names the authenticator entry 'MBoard' only in production (M12b)", () => {
    expect(twoFactorIssuer({ APP_ENV: "production" })).toBe("MBoard");
    expect(twoFactorIssuer({ APP_ENV: "development" })).toBe("MBoard (local)");
    expect(twoFactorIssuer({ APP_ENV: "test" })).toBe("MBoard (local)");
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

describe("production environment (M12a)", () => {
  const production = {
    ...baseEnvironment,
    APP_ENV: "production",
    APP_BASE_URL: "https://mboard.example.invalid",
    BETTER_AUTH_URL: "https://mboard.example.invalid",
    DATABASE_URL: "postgres://mboard_app:synthetic@postgres:5432/mboard",
    EMAIL_DELIVERY_MODE: "external",
    EMAIL_FROM: "MBoard <no-reply@mboard.example.invalid>",
    EMAIL_PROVIDER_API_KEY: "re_synthetic_key",
    TRUST_PROXY_HEADERS: "true",
    TRUSTED_PROXY_CIDRS: "10.240.12.10/32",
    MBOARD_STORAGE_DIR: "/var/lib/mboard/storage"
  } as const;
  const personal = {
    BMW_PROVIDER: "personal",
    BMW_PERSONAL_ENABLED: "true",
    BMW_ALLOWED_OWNER_EMAIL: "owner@example.invalid",
    BMW_PERSONAL_CLIENT_ID: "synthetic-client",
    BMW_STREAMING_USERNAME: "synthetic-stream",
    BMW_ENCRYPTION_ACTIVE_VERSION: "1",
    BMW_ENCRYPTION_KEYS: "1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
  } as const;

  it("accepts the complete production configuration", () => {
    const parsed = readServerEnvironment(production);
    expect(parsed.TRUST_PROXY_HEADERS).toBe(true);
    expect(parsed.BMW_PERSONAL_ENABLED).toBe(false);
    // M12c: a validated production environment never offers the synthetic mock connection,
    // with or without personal BMW, while development and test keep it.
    expect(mockBmwConnectionAllowedForEnvironment(parsed)).toBe(false);
    expect(
      mockBmwConnectionAllowedForEnvironment(readServerEnvironment({ ...production, ...personal }))
    ).toBe(false);
    expect(mockBmwConnectionAllowedForEnvironment(readServerEnvironment(baseEnvironment))).toBe(
      true
    );
  });

  it("treats empty optional values from compose as unset", () => {
    const parsed = readServerEnvironment({
      ...production,
      BMW_PROVIDER: "mock",
      BMW_PERSONAL_ENABLED: "false",
      BMW_ALLOWED_OWNER_EMAIL: "",
      BMW_PERSONAL_CLIENT_ID: "",
      BMW_STREAMING_USERNAME: "",
      BMW_ENCRYPTION_ACTIVE_VERSION: "",
      BMW_ENCRYPTION_KEYS: ""
    });
    expect(parsed.BMW_ALLOWED_OWNER_EMAIL).toBeUndefined();
    expect(parsed.BMW_ENCRYPTION_ACTIVE_VERSION).toBeUndefined();
    // An empty required value is still missing, not accepted.
    expect(() => readServerEnvironment({ ...production, EMAIL_PROVIDER_API_KEY: "" })).toThrow();
    expect(() =>
      readServerEnvironment({ ...production, ...personal, BMW_ENCRYPTION_KEYS: "" })
    ).toThrow(/BMW/);
  });

  it("requires the trusted proxy with valid CIDRs", () => {
    expect(() => readServerEnvironment({ ...production, TRUST_PROXY_HEADERS: "false" })).toThrow(
      /TRUST_PROXY_HEADERS/
    );
    for (const cidrs of ["10.240.12.10/33", "not-an-ip", "10.0.0.1, 10.0.0.2/x", " , ", "::1/129"])
      expect(() => readServerEnvironment({ ...production, TRUSTED_PROXY_CIDRS: cidrs })).toThrow(
        /TRUSTED_PROXY_CIDRS|proxy CIDRs/
      );
  });

  it("requires the storage directory, HTTPS URLs, a provider key and a valid sender", () => {
    expect(() => readServerEnvironment({ ...production, MBOARD_STORAGE_DIR: undefined })).toThrow(
      /MBOARD_STORAGE_DIR/
    );
    expect(() =>
      readServerEnvironment({ ...production, BETTER_AUTH_URL: "http://mboard.example.invalid" })
    ).toThrow(/HTTPS/);
    expect(() =>
      readServerEnvironment({ ...production, EMAIL_PROVIDER_API_KEY: undefined })
    ).toThrow(/email provider credential/);
    for (const sender of ["MBoard", "MBoard <no-reply>", "Bad\nName <a@b.ee>"])
      expect(() => readServerEnvironment({ ...production, EMAIL_FROM: sender })).toThrow(
        /EMAIL_FROM/
      );
    expect(
      readServerEnvironment({ ...production, EMAIL_FROM: "no-reply@mboard.ee" }).EMAIL_FROM
    ).toBe("no-reply@mboard.ee");
  });

  it("allows the owner's personal BMW mode in production and development, never in tests", () => {
    expect(readServerEnvironment({ ...production, ...personal }).BMW_PERSONAL_ENABLED).toBe(true);
    expect(readServerEnvironment({ ...baseEnvironment, ...personal }).BMW_PERSONAL_ENABLED).toBe(
      true
    );
    expect(() =>
      readServerEnvironment({
        ...baseEnvironment,
        APP_ENV: "test",
        APP_BASE_URL: "http://127.0.0.1:3100",
        BETTER_AUTH_URL: "http://127.0.0.1:3100",
        ...personal
      })
    ).toThrow(/personal BMW/i);
    expect(() =>
      readServerEnvironment({ ...production, ...personal, BMW_PROVIDER: "mock" })
    ).toThrow(/personal BMW provider/i);
    expect(() =>
      readServerEnvironment({ ...production, ...personal, BMW_ALLOWED_OWNER_EMAIL: undefined })
    ).toThrow(/explicit server-only configuration/);
  });

  it("recognises IP addresses and CIDRs", () => {
    for (const value of ["10.240.12.10", "10.240.12.0/24", "::1", "fd00::/8", "0.0.0.0/0"])
      expect(isCidr(value)).toBe(true);
    for (const value of [
      "10.240.12.10/",
      "10.240.12.10/33",
      "10.240.12",
      "/24",
      "a/b/c",
      "fd00::/200"
    ])
      expect(isCidr(value)).toBe(false);
    expect(trustedProxyList(" 10.0.0.1/32 , ,::1 ")).toEqual(["10.0.0.1/32", "::1"]);
  });
});
