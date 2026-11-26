import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import * as databaseSchema from "@mboard/db";

import { database } from "./server/database";
import { deliverActionEmail } from "./server/email";
import { getServerEnvironment } from "./server/env";

const environment = getServerEnvironment();

export const auth = betterAuth({
  advanced: {
    database: { generateId: "uuid" },
    ipAddress: { ipAddressHeaders: ["x-real-ip"] },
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
    maxPasswordLength: 128,
    minPasswordLength: 12,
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
    })
  },
  rateLimit: {
    customRules: {
      "/request-password-reset": { max: 3, window: 60 },
      "/send-verification-email": { max: 3, window: 60 },
      "/sign-in/email": { max: 5, window: 60 }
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
      }
    }
  }
});
