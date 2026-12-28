import "server-only";

import type { RateLimitRule } from "@mboard/db";

import type { ServerEnvironment } from "./env";

const QUARTER_HOUR = 15 * 60;

/**
 * Milestone 12g (ADR-031): password sign-ins per window, counted before the password is checked.
 *
 * - One client may try one address five times a minute, and twenty times a quarter of an hour.
 *   Failures from one client therefore never lock the right person out on another.
 * - All clients together may try one address fifty times a quarter of an hour, against guessing
 *   that is spread over many clients. A single client stops at twenty, so it can't use this up.
 */
export const SIGN_IN_LIMITS = {
  perClientPerMinute: 5,
  perClientPerQuarterHour: 20,
  perEmailPerQuarterHour: 50
} as const;

/**
 * Tests run without a trusted client address and sign the same people in again and again, so
 * `MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX` (APP_ENV=test only) also raises the two longer windows. The
 * five a minute stay.
 */
export function signInRules(
  email: string,
  clientIp: string,
  environment: Pick<ServerEnvironment, "APP_ENV" | "MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX">
): RateLimitRule[] {
  const raised =
    environment.APP_ENV === "test" && environment.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX
      ? Number(environment.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX)
      : null;
  const client = `${email}\n${clientIp}`;
  return [
    {
      key: client,
      bucket: "sign-in-client",
      max: SIGN_IN_LIMITS.perClientPerMinute,
      windowSeconds: 60
    },
    {
      key: client,
      bucket: "sign-in-client-long",
      max: raised ?? SIGN_IN_LIMITS.perClientPerQuarterHour,
      windowSeconds: QUARTER_HOUR
    },
    {
      key: email,
      bucket: "sign-in-email",
      max: raised ?? SIGN_IN_LIMITS.perEmailPerQuarterHour,
      windowSeconds: QUARTER_HOUR
    }
  ];
}
