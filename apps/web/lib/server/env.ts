import "server-only";

import { createHash } from "node:crypto";

import { resolveStorageDirectory } from "@mboard/integrations";
import { z } from "zod";

function isLoopbackUrl(value: string): boolean {
  const hostname = new URL(value).hostname;
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

const serverEnvironmentSchema = z
  .object({
    APP_ENV: z.enum(["development", "test", "production"]),
    APP_BASE_URL: z.string().url(),
    BETTER_AUTH_URL: z.string().url(),
    BETTER_AUTH_SECRET: z.string().min(32),
    DATABASE_URL: z.string().url(),
    EMAIL_DELIVERY_MODE: z.enum(["capture", "external"]),
    EMAIL_FROM: z.string().min(3),
    EMAIL_PROVIDER_API_KEY: z.string().min(1).optional(),
    MBOARD_INTERNAL_AUTH_SECRET: z.string().min(32),
    BMW_PROVIDER: z.enum(["mock", "personal"]).default("mock"),
    BMW_PERSONAL_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    BMW_ALLOWED_OWNER_EMAIL: z
      .email()
      .transform((value) => value.toLowerCase())
      .optional(),
    BMW_PERSONAL_CLIENT_ID: z.string().min(1).optional(),
    BMW_STREAMING_USERNAME: z.string().min(1).optional(),
    BMW_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive().optional(),
    BMW_ENCRYPTION_KEYS: z.string().min(1).optional(),
    TRUST_PROXY_HEADERS: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    TRUSTED_PROXY_CIDRS: z.string().trim().optional(),
    /** Private attachment storage directory (server-only; never under public/ or .next/). */
    MBOARD_STORAGE_DIR: z.string().trim().optional(),
    /** A lower attachment quota for automated tests only; refused outside APP_ENV=test. */
    MBOARD_TEST_ATTACHMENT_QUOTA_BYTES: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().positive().optional()
    ),
    /**
     * A higher Better Auth sign-in rate limit for automated tests only. Honoured only with
     * APP_ENV=test (see `signInRateLimitMax`) and ignored in every other environment.
     */
    MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX: z.string().trim().optional(),
    /**
     * A higher Better Auth email-verification rate limit for automated tests only (the E2E seed
     * verifies about a hundred accounts). Same rules as the sign-in override.
     */
    MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX: z.string().trim().optional()
  })
  .superRefine((value, context) => {
    if (value.EMAIL_DELIVERY_MODE === "capture") {
      for (const field of ["APP_BASE_URL", "BETTER_AUTH_URL"] as const) {
        if (!isLoopbackUrl(value[field])) {
          context.addIssue({
            code: "custom",
            message: "Captured authentication links require a loopback-only URL.",
            path: [field]
          });
        }
      }
    }
    if (value.MBOARD_TEST_ATTACHMENT_QUOTA_BYTES !== undefined && value.APP_ENV !== "test") {
      context.addIssue({
        code: "custom",
        message: "A test-only attachment quota is permitted only with APP_ENV=test.",
        path: ["MBOARD_TEST_ATTACHMENT_QUOTA_BYTES"]
      });
    }
    if (
      value.APP_ENV === "test" &&
      value.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX &&
      !/^[1-9]\d{0,5}$/.test(value.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX)
    ) {
      context.addIssue({
        code: "custom",
        message: "The test-only sign-in rate limit must be a whole number from 1 to 999999.",
        path: ["MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX"]
      });
    }
    if (
      value.APP_ENV === "test" &&
      value.MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX &&
      !/^[1-9]\d{0,5}$/.test(value.MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "The test-only email-verification rate limit must be a whole number from 1 to 999999.",
        path: ["MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX"]
      });
    }
    if (value.TRUST_PROXY_HEADERS && !value.TRUSTED_PROXY_CIDRS) {
      context.addIssue({
        code: "custom",
        message: "Trusted proxy CIDRs are required before forwarded IP headers can be used.",
        path: ["TRUSTED_PROXY_CIDRS"]
      });
    }
    if (value.BMW_PERSONAL_ENABLED) {
      if (value.APP_ENV !== "development") {
        context.addIssue({
          code: "custom",
          message:
            "Personal BMW access is permitted only in the reviewed local development environment.",
          path: ["BMW_PERSONAL_ENABLED"]
        });
      }
      if (value.BMW_PROVIDER !== "personal") {
        context.addIssue({
          code: "custom",
          message: "The personal BMW provider must be selected explicitly.",
          path: ["BMW_PROVIDER"]
        });
      }
      for (const field of [
        "BMW_ALLOWED_OWNER_EMAIL",
        "BMW_PERSONAL_CLIENT_ID",
        "BMW_STREAMING_USERNAME",
        "BMW_ENCRYPTION_ACTIVE_VERSION",
        "BMW_ENCRYPTION_KEYS"
      ] as const) {
        if (value[field] === undefined) {
          context.addIssue({
            code: "custom",
            message: "Personal BMW access requires explicit server-only configuration.",
            path: [field]
          });
        }
      }
    }
    if (value.APP_ENV === "production") {
      if (value.EMAIL_DELIVERY_MODE !== "external") {
        context.addIssue({
          code: "custom",
          message: "Production cannot use local email capture.",
          path: ["EMAIL_DELIVERY_MODE"]
        });
      }
      if (!value.EMAIL_PROVIDER_API_KEY) {
        context.addIssue({
          code: "custom",
          message: "Production requires an external email provider credential.",
          path: ["EMAIL_PROVIDER_API_KEY"]
        });
      }
      if (!value.APP_BASE_URL.startsWith("https://")) {
        context.addIssue({
          code: "custom",
          message: "Production APP_BASE_URL must use HTTPS.",
          path: ["APP_BASE_URL"]
        });
      }
    }
  });

export type ServerEnvironment = z.infer<typeof serverEnvironmentSchema> & {
  /** The validated absolute private storage directory. */
  storageDirectory: string;
};

let cached: ServerEnvironment | undefined;

function deriveTestSecret(secret: string, purpose: string): string {
  return createHash("sha256").update(`mboard-test:${purpose}:${secret}`).digest("base64url");
}

export function readServerEnvironment(
  source: Record<string, string | undefined> = process.env
): ServerEnvironment {
  const parsed = serverEnvironmentSchema.parse(source);
  const value = {
    ...parsed,
    storageDirectory: resolveStorageDirectory({
      APP_ENV: parsed.APP_ENV,
      MBOARD_STORAGE_DIR: parsed.MBOARD_STORAGE_DIR
    })
  };
  if (value.APP_ENV !== "test") return value;
  return {
    ...value,
    BETTER_AUTH_SECRET: deriveTestSecret(value.BETTER_AUTH_SECRET, "better-auth"),
    MBOARD_INTERNAL_AUTH_SECRET: deriveTestSecret(
      value.MBOARD_INTERNAL_AUTH_SECRET,
      "internal-auth"
    )
  };
}

/** Better Auth's sign-in requests per window outside tests (one shared bucket without a trusted IP). */
export const SIGN_IN_RATE_LIMIT_MAX = 100;

/**
 * The Better Auth `/sign-in/email` limit. Automated tests may raise it with
 * `MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX`: without a trusted client IP every test client shares one
 * bucket whose window restarts with each request, so a full E2E run would otherwise be capped at
 * about 100 sign-ins. The override is honoured only with APP_ENV=test and ignored otherwise; client
 * IPs stay untrusted and the per-email limit of five attempts per minute is unchanged.
 */
export function signInRateLimitMax(
  environment: Pick<ServerEnvironment, "APP_ENV" | "MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX">
): number {
  if (environment.APP_ENV !== "test" || !environment.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX)
    return SIGN_IN_RATE_LIMIT_MAX;
  return Number(environment.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX);
}

/** Email verifications per window outside tests: the value every other Better Auth route has. */
export const VERIFY_EMAIL_RATE_LIMIT_MAX = 100;

/**
 * The Better Auth `/verify-email` limit. The E2E seed verifies each of its accounts through the
 * real route within about a minute, so it may raise the limit with
 * `MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX`; ignored unless APP_ENV=test.
 */
export function verifyEmailRateLimitMax(
  environment: Pick<ServerEnvironment, "APP_ENV" | "MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX">
): number {
  if (environment.APP_ENV !== "test" || !environment.MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX)
    return VERIFY_EMAIL_RATE_LIMIT_MAX;
  return Number(environment.MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX);
}

export function getServerEnvironment(): ServerEnvironment {
  cached ??= readServerEnvironment();
  return cached;
}
