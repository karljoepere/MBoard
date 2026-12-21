import "server-only";

import { createHash } from "node:crypto";
import { isIP } from "node:net";

import { resolveStorageDirectory } from "@mboard/integrations";
import { z } from "zod";

/** `true` for an IPv4/IPv6 address with an optional prefix length within its family. */
export function isCidr(value: string): boolean {
  const [address, prefix, ...rest] = value.split("/");
  if (rest.length > 0 || !address) return false;
  const family = isIP(address);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/** The comma-separated trusted proxy list, trimmed, without empty entries. */
export function trustedProxyList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** `Name <address>` or a bare address, as Resend accepts it. */
const SENDER_PATTERN =
  /^(?:[^<>\r\n]{1,64} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/;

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
    MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX: z.string().trim().optional(),
    /**
     * A higher limit for Better Auth's two-factor routes for automated tests only (every E2E
     * project shares one bucket without a trusted client IP). Same rules as the sign-in override.
     */
    MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX: z.string().trim().optional()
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
    if (
      value.APP_ENV === "test" &&
      value.MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX &&
      !/^[1-9]\d{0,5}$/.test(value.MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX)
    ) {
      context.addIssue({
        code: "custom",
        message: "The test-only two-factor rate limit must be a whole number from 1 to 999999.",
        path: ["MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX"]
      });
    }
    if (value.TRUST_PROXY_HEADERS && !value.TRUSTED_PROXY_CIDRS) {
      context.addIssue({
        code: "custom",
        message: "Trusted proxy CIDRs are required before forwarded IP headers can be used.",
        path: ["TRUSTED_PROXY_CIDRS"]
      });
    }
    if (
      value.TRUSTED_PROXY_CIDRS &&
      (trustedProxyList(value.TRUSTED_PROXY_CIDRS).length === 0 ||
        !trustedProxyList(value.TRUSTED_PROXY_CIDRS).every(isCidr))
    ) {
      context.addIssue({
        code: "custom",
        message: "TRUSTED_PROXY_CIDRS must be a comma-separated list of IP addresses or CIDRs.",
        path: ["TRUSTED_PROXY_CIDRS"]
      });
    }
    if (value.BMW_PERSONAL_ENABLED) {
      // ADR-026: the owner's local development or the owner's production server; never tests.
      if (value.APP_ENV === "test") {
        context.addIssue({
          code: "custom",
          message:
            "Personal BMW access is permitted only in local development or on the owner's production server.",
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
      if (!value.BETTER_AUTH_URL.startsWith("https://")) {
        context.addIssue({
          code: "custom",
          message: "Production BETTER_AUTH_URL must use HTTPS.",
          path: ["BETTER_AUTH_URL"]
        });
      }
      if (!SENDER_PATTERN.test(value.EMAIL_FROM)) {
        context.addIssue({
          code: "custom",
          message: 'Production EMAIL_FROM must be "Name <address>" or an address.',
          path: ["EMAIL_FROM"]
        });
      }
      // M12a: the only way in is the reverse proxy, so the client IP comes from it (rate limits).
      if (!value.TRUST_PROXY_HEADERS) {
        context.addIssue({
          code: "custom",
          message: "Production runs behind the reverse proxy: TRUST_PROXY_HEADERS must be true.",
          path: ["TRUST_PROXY_HEADERS"]
        });
      }
      if (!value.MBOARD_STORAGE_DIR) {
        context.addIssue({
          code: "custom",
          message: "Production requires an explicit absolute MBOARD_STORAGE_DIR.",
          path: ["MBOARD_STORAGE_DIR"]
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

/**
 * A variable that is set but empty counts as unset (M12a): compose passes `${NAME:-}` as "" for
 * every optional value the owner left out, such as the BMW settings before BMW is reconnected.
 */
export function withoutEmptyValues(
  source: Record<string, string | undefined>
): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
}

export function readServerEnvironment(
  source: Record<string, string | undefined> = process.env
): ServerEnvironment {
  const parsed = serverEnvironmentSchema.parse(withoutEmptyValues(source));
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

/**
 * Better Auth's client IP source (rate limits for sign-in, change password and the guest-link
 * limiter's `getIP`). Without a trusted proxy, no header is read and all clients share one bucket.
 * With it (production, M12a), `X-Forwarded-For` is read right to left, the listed proxies are
 * skipped and the first other address is the client. Caddy replaces any client-sent
 * `X-Forwarded-For` with the address it sees, and the web container is reachable only through it.
 */
export function clientIpOptions(
  environment: Pick<ServerEnvironment, "TRUST_PROXY_HEADERS" | "TRUSTED_PROXY_CIDRS">
): { ipAddressHeaders: string[]; trustedProxies?: string[] } {
  if (!environment.TRUST_PROXY_HEADERS) return { ipAddressHeaders: [] };
  return {
    ipAddressHeaders: ["x-forwarded-for"],
    trustedProxies: trustedProxyList(environment.TRUSTED_PROXY_CIDRS)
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

/**
 * Milestone 12b (ADR-027): Better Auth's rate limits for the two-factor routes, per client IP
 * (behind Caddy, from `TRUSTED_PROXY_CIDRS`) and per minute. Without these the plugin allows three
 * requests per ten seconds on every `/two-factor/*` route, which a person who mistypes a code
 * twice and then retypes it quickly could exceed. The code step itself is further limited by the
 * plugin: five attempts per sign-in, and ten consecutive failures lock the account's second factor
 * for fifteen minutes. Tests may raise every maximum with `MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX`
 * (APP_ENV=test only).
 */
export const TWO_FACTOR_RATE_LIMITS = {
  "/two-factor/verify-totp": { max: 10, window: 60 },
  "/two-factor/verify-backup-code": { max: 10, window: 60 },
  "/two-factor/enable": { max: 5, window: 60 },
  "/two-factor/disable": { max: 5, window: 60 },
  "/two-factor/generate-backup-codes": { max: 5, window: 60 }
} as const;

export function twoFactorRateLimits(
  environment: Pick<ServerEnvironment, "APP_ENV" | "MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX">
): Record<keyof typeof TWO_FACTOR_RATE_LIMITS, { max: number; window: number }> {
  const override =
    environment.APP_ENV === "test" && environment.MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX
      ? Number(environment.MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX)
      : null;
  const rules = {} as Record<keyof typeof TWO_FACTOR_RATE_LIMITS, { max: number; window: number }>;
  for (const [path, rule] of Object.entries(TWO_FACTOR_RATE_LIMITS))
    rules[path as keyof typeof TWO_FACTOR_RATE_LIMITS] = {
      max: override ?? rule.max,
      window: rule.window
    };
  return rules;
}

/**
 * The issuer shown in the authenticator app: "MBoard" in production and "MBoard (local)"
 * everywhere else, so the owner can tell a development entry from the real one.
 */
export function twoFactorIssuer(environment: Pick<ServerEnvironment, "APP_ENV">): string {
  return environment.APP_ENV === "production" ? "MBoard" : "MBoard (local)";
}

export function getServerEnvironment(): ServerEnvironment {
  cached ??= readServerEnvironment();
  return cached;
}
