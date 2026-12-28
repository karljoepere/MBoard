import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { DatabaseRateLimiter, IdentityRepository, type RateLimitRule } from "@mboard/db";

import { runInBackground } from "./background-tasks";
import { database } from "./database";
import { deliverActionEmail } from "./email";
import { logEvent } from "./log";

const HOUR = 60 * 60;

/**
 * Milestone 12g (ADR-031): how many account emails MBoard sends. The provider's free plan has 100
 * emails a day. Password resets and repeated verification emails can be asked for by anyone who
 * knows an address, so together they never use more than 60 of them; the other 40 stay for the
 * daily reminders (one per person), their previews (three per person and day) and registrations
 * (one per invitation, which only an administrator can issue).
 */
export const ACCOUNT_EMAIL_LIMITS = {
  perRecipientPerHour: 3,
  passwordResetsPerDay: 30,
  verificationsPerDay: 30
} as const;

const limiter = new DatabaseRateLimiter(database.db);
const identities = new IdentityRepository(database.db);

function rules(kind: "password-reset" | "email-verification", email: string): RateLimitRule[] {
  return [
    {
      key: email.toLowerCase(),
      bucket: `${kind}-recipient`,
      max: ACCOUNT_EMAIL_LIMITS.perRecipientPerHour,
      windowSeconds: HOUR
    },
    {
      key: "everyone",
      bucket: `${kind}-total`,
      max:
        kind === "password-reset"
          ? ACCOUNT_EMAIL_LIMITS.passwordResetsPerDay
          : ACCOUNT_EMAIL_LIMITS.verificationsPerDay,
      windowSeconds: 24 * HOUR
    }
  ];
}

/**
 * Sends after the answer, and only to an admitted account that is within both limits. The answer
 * is the same in every case, so whoever asked learns nothing about the address.
 */
function sendWithinLimits(
  kind: "password-reset" | "email-verification",
  email: string,
  url: string
): void {
  const event = kind === "password-reset" ? "email.password_reset" : "email.verification";
  runInBackground(event, async () => {
    if (!(await identities.isEmailAdmitted(email))) return;
    if (!(await limiter.takeAll(rules(kind, email)))) {
      logEvent("warn", `${event}_limited`);
      return;
    }
    await deliverActionEmail({ recipient: email, purpose: kind, actionUrl: url });
  });
}

export async function sendPasswordResetEmail(input: { email: string; url: string }): Promise<void> {
  sendWithinLimits("password-reset", input.email, input.url);
}

type Registration = { emailSent: boolean };
const registration = new AsyncLocalStorage<Registration>();

/**
 * Better Auth catches an error of the verification email at sign-up, so the registration route
 * could not tell the person that no email is on its way. This runs the sign-up and says whether
 * its email went out.
 */
export async function withRegistrationEmail<T>(
  signUp: () => Promise<T>
): Promise<{ result: T; emailSent: boolean }> {
  const outcome: Registration = { emailSent: false };
  const result = await registration.run(outcome, signUp);
  return { result, emailSent: outcome.emailSent };
}

/**
 * At sign-up (a server-side call without a request) the email is sent at once, and
 * `withRegistrationEmail` learns the result. Everywhere else somebody asked for it again.
 */
export async function sendVerificationEmail(
  input: { email: string; url: string },
  request: Request | undefined
): Promise<void> {
  if (request) {
    sendWithinLimits("email-verification", input.email, input.url);
    return;
  }
  await deliverActionEmail({
    recipient: input.email,
    purpose: "email-verification",
    actionUrl: input.url
  });
  const outcome = registration.getStore();
  if (outcome) outcome.emailSent = true;
}
