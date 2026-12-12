import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { AccountAuditRepository, DatabaseRateLimiter, IdentityRepository } from "@mboard/db";
import * as databaseSchema from "@mboard/db";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./password-rules";
import { database } from "./server/database";
import { deliverActionEmail } from "./server/email";
import { getServerEnvironment, signInRateLimitMax, verifyEmailRateLimitMax } from "./server/env";

const environment = getServerEnvironment();
const identities = new IdentityRepository(database.db);
const accountAudit = new AccountAuditRepository(database.db);
const loginLimiter = new DatabaseRateLimiter(database.db);
const trustedProxyCidrs = environment.TRUSTED_PROXY_CIDRS?.split(",")
  .map((value) => value.trim())
  .filter(Boolean);

export const auth = betterAuth({
  advanced: {
    database: { generateId: "uuid" },
    ipAddress: environment.TRUST_PROXY_HEADERS
      ? { ipAddressHeaders: ["x-forwarded-for"], trustedProxies: trustedProxyCidrs ?? [] }
      : { ipAddressHeaders: [] },
    useSecureCookies: environment.APP_ENV === "production"
  },
  baseURL: environment.BETTER_AUTH_URL,
  database: drizzleAdapter(database.db, {
    provider: "pg",
    schema: databaseSchema,
    transaction: true,
    usePlural: true
  }),
  emailAndPassword: {
    enabled: true,
    maxPasswordLength: PASSWORD_MAX_LENGTH,
    minPasswordLength: PASSWORD_MIN_LENGTH,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await deliverActionEmail({
        recipient: user.email,
        purpose: "password-reset",
        subject: "Reset your MBoard password",
        actionUrl: url
      });
    }
  },
  emailVerification: {
    autoSignInAfterVerification: false,
    expiresIn: 60 * 60,
    sendOnSignUp: true,
    sendVerificationEmail: async ({ user, url }) => {
      await deliverActionEmail({
        recipient: user.email,
        purpose: "email-verification",
        subject: "Verify your MBoard email",
        actionUrl: url
      });
    }
  },
  hooks: {
    before: createAuthMiddleware(async (context) => {
      if (
        context.path === "/sign-up/email" &&
        context.headers?.get("x-mboard-internal-auth") !== environment.MBOARD_INTERNAL_AUTH_SECRET
      ) {
        throw new APIError("FORBIDDEN", { message: "Public registration is disabled." });
      }
      if (context.path === "/sign-in/email") {
        const email =
          typeof context.body?.email === "string" ? context.body.email.trim().toLowerCase() : "";
        const allowed = email
          ? await loginLimiter.take({
              key: email,
              bucket: "email-password-login",
              max: 5,
              windowSeconds: 60
            })
          : false;
        if (!allowed) {
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many sign-in attempts." });
        }
        if (!(await identities.isEmailAdmitted(email))) {
          throw new APIError("UNAUTHORIZED", { message: "Invalid email or password." });
        }
      }
      // Changing the password always signs every other session out, whatever the caller asked.
      if (context.path === "/change-password")
        return { context: { body: { revokeOtherSessions: true } } };
    }),
    after: createAuthMiddleware(async (context) => {
      if (context.path !== "/change-password") return;
      const returned: unknown = context.context.returned;
      if (!returned || isAPIError(returned)) return;
      const userId = (returned as { user?: { id?: unknown } }).user?.id;
      if (typeof userId !== "string") return;
      try {
        await accountAudit.record(
          userId,
          "account.password_changed",
          "Owner changed the account password; other sessions were signed out."
        );
      } catch {
        // The password is already changed; a missing audit row must not report a failure.
        console.warn("[mboard] audit.password_change_failed");
      }
    })
  },
  rateLimit: {
    customRules: {
      "/request-password-reset": { max: 3, window: 60 },
      "/send-verification-email": { max: 3, window: 60 },
      "/sign-in/email": { max: signInRateLimitMax(environment), window: 60 },
      "/verify-email": { max: verifyEmailRateLimitMax(environment), window: 60 }
    },
    enabled: true,
    max: 100,
    window: 60
  },
  secret: environment.BETTER_AUTH_SECRET,
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    freshAge: 60 * 60 * 24,
    updateAge: 60 * 60 * 24
  },
  trustedOrigins: [environment.APP_BASE_URL],
  user: {
    additionalFields: {
      role: {
        defaultValue: "member",
        input: false,
        required: true,
        type: ["member", "administrator"]
      },
      applicationAccessEnabled: {
        defaultValue: false,
        input: false,
        required: true,
        type: "boolean"
      }
    }
  }
});
