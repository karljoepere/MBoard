import { betterAuth, getCurrentAdapter } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getIP, isAPIError } from "better-auth/api";
import { twoFactor } from "better-auth/plugins/two-factor";
import {
  AccountAuditRepository,
  CODE_STEP_ATTEMPTS_PREFIX,
  DatabaseRateLimiter,
  IdentityRepository,
  REMEMBERED_DEVICE_PREFIX,
  TwoFactorRepository
} from "@mboard/db";
import * as databaseSchema from "@mboard/db";
import { constantTimeEqual } from "@mboard/integrations";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./password-rules";
import { sendPasswordResetEmail, sendVerificationEmail } from "./server/account-email";
import { database } from "./server/database";
import {
  clientIpOptions,
  getServerEnvironment,
  signInRateLimitMax,
  twoFactorIssuer,
  twoFactorRateLimits,
  verifyEmailRateLimitMax
} from "./server/env";
import { logAuthMessage, logEvent } from "./server/log";
import { cappedSessionEnd, SESSION_IDLE_DAYS } from "./server/session-lifetime";
import { signInRules } from "./server/sign-in-limits";

const environment = getServerEnvironment();
const identities = new IdentityRepository(database.db);
const accountAudit = new AccountAuditRepository(database.db);
const loginLimiter = new DatabaseRateLimiter(database.db);
const twoFactorRecords = new TwoFactorRepository(database.db);

/** How long a remembered device skips the code (owner decision of 21 Dec 2026). */
export const REMEMBERED_DEVICE_DAYS = 30;
/** How long a sign-in may wait at the code step (Better Auth's default, stated here). */
export const CODE_STEP_MINUTES = 10;

/** How long the links in the two account emails work. */
const VERIFICATION_LINK_HOURS = 24;
const PASSWORD_RESET_LINK_HOURS = 1;

/** The identifier of an open password-reset token in `verifications` (Better Auth's own). */
const PASSWORD_RESET_PREFIX = "reset-password:";

/** An address nobody can have (RFC 2606), for a sign-in that must find no account. */
const NO_ACCOUNT_EMAIL = "no-account@mboard.invalid";

/**
 * Paths MBoard does not use; Better Auth answers them with 404. Two-factor (ADR-027): reading the
 * secret again after setup (gap 3) and the email/SMS code endpoints. Since M12g also changing the
 * name or picture, which no screen offers.
 */
export const DISABLED_AUTH_PATHS = [
  "/update-user",
  "/two-factor/get-totp-uri",
  "/two-factor/send-otp",
  "/two-factor/verify-otp"
];

/**
 * What one Better Auth request learned in an earlier step for a later one, keyed by the request's
 * own auth context object (Better Auth creates one per request and passes the same object to the
 * hooks, the endpoint and the database hooks; its two-factor plugin keeps its sign-in state the
 * same way).
 */
type RequestNotes = { passwordUserId?: string; twoFactorEnabledUserId?: string };
const requestNotes = new WeakMap<object, RequestNotes>();
function notesFor(context: object): RequestNotes {
  let notes = requestNotes.get(context);
  if (!notes) {
    notes = {};
    requestNotes.set(context, notes);
  }
  return notes;
}

async function recordAudit(userId: string, action: string, summary: string): Promise<void> {
  try {
    await accountAudit.record(userId, action, summary);
  } catch {
    // The change itself has happened; a missing audit row must not report a failure.
    logEvent("warn", `audit.${action}_failed`);
  }
}

export const auth = betterAuth({
  advanced: {
    database: { generateId: "uuid" },
    // Stated, because Better Auth skips its origin and redirect checks in tests unless it is.
    disableOriginCheck: false,
    ipAddress: clientIpOptions(environment),
    useSecureCookies: environment.APP_ENV === "production"
  },
  baseURL: environment.BETTER_AUTH_URL,
  database: drizzleAdapter(database.db, {
    provider: "pg",
    schema: databaseSchema,
    transaction: true,
    usePlural: true
  }),
  databaseHooks: {
    session: {
      create: {
        /**
         * Access may have been withdrawn between the password check and this moment (M12g). A new
         * session that takes over an earlier one's start time also keeps its last possible end.
         */
        before: async (session) => {
          if (!(await identities.getPrincipal(session.userId)))
            throw new APIError("UNAUTHORIZED", {
              code: "SIGN_IN_NOT_ALLOWED",
              message: "This sign-in can't be completed."
            });
          const startedAt = session.createdAt ? new Date(session.createdAt) : new Date();
          return {
            data: {
              ...session,
              expiresAt: cappedSessionEnd(new Date(session.expiresAt), startedAt)
            }
          };
        }
      },
      update: {
        /** Using a session moves its end, but never past its longest lifetime (M12g). */
        before: async (data, endpoint) => {
          const startedAt = endpoint?.context.session?.session.createdAt;
          if (!data.expiresAt || !startedAt) return;
          return {
            data: {
              ...data,
              expiresAt: cappedSessionEnd(new Date(data.expiresAt), new Date(startedAt))
            }
          };
        }
      }
    },
    user: {
      update: {
        /**
         * The two-factor plugin turns the flag on (the first code at setup) and off ("Turn off").
         * Before it does, MBoard closes ADR-027 gaps 1 and 2: turning on signs every other session
         * out and forgets every remembered device, turning off forgets every remembered device.
         * If that fails, the flag is not written and the user is told it failed.
         */
        before: async (data, endpoint) => {
          if (!("twoFactorEnabled" in data) || typeof data.twoFactorEnabled !== "boolean") return;
          const session = endpoint?.context.session;
          if (!session) {
            throw new APIError("INTERNAL_SERVER_ERROR", {
              code: "TWO_FACTOR_CHANGE_FAILED",
              message: "Two-factor sign-in could not be changed."
            });
          }
          try {
            if (data.twoFactorEnabled) {
              await twoFactorRecords.signOutOtherSessionsAndForgetDevices(
                session.user.id,
                session.session.token
              );
              notesFor(endpoint.context).twoFactorEnabledUserId = session.user.id;
            } else {
              await twoFactorRecords.forgetRememberedDevices(session.user.id);
            }
          } catch {
            logEvent("warn", "two_factor.cleanup_failed");
            throw new APIError("INTERNAL_SERVER_ERROR", {
              code: "TWO_FACTOR_CHANGE_FAILED",
              message: "Two-factor sign-in could not be changed."
            });
          }
        }
      }
    },
    account: {
      update: {
        /**
         * A changed or reset password forgets every remembered device (ADR-027 gap 2) and every
         * reset link that is still open (M12g). This runs inside Better Auth's own transaction for
         * the password write, on its connection: if they cannot be deleted, the password is not
         * changed either. The link that is being used is already gone at this point.
         */
        before: async (data, endpoint) => {
          if (typeof (data as { password?: unknown }).password !== "string") return;
          const userId = endpoint
            ? (notesFor(endpoint.context).passwordUserId ?? endpoint.context.session?.user.id)
            : undefined;
          if (!endpoint || !userId) {
            throw new APIError("INTERNAL_SERVER_ERROR", {
              code: "PASSWORD_CHANGE_FAILED",
              message: "The password could not be changed."
            });
          }
          const adapter = await getCurrentAdapter(endpoint.context.adapter);
          for (const prefix of [REMEMBERED_DEVICE_PREFIX, PASSWORD_RESET_PREFIX])
            await adapter.deleteMany({
              model: "verification",
              where: [
                { field: "value", value: userId },
                { field: "identifier", operator: "starts_with", value: prefix }
              ]
            });
        }
      }
    }
  },
  disabledPaths: DISABLED_AUTH_PATHS,
  emailAndPassword: {
    enabled: true,
    maxPasswordLength: PASSWORD_MAX_LENGTH,
    minPasswordLength: PASSWORD_MIN_LENGTH,
    requireEmailVerification: true,
    resetPasswordTokenExpiresIn: PASSWORD_RESET_LINK_HOURS * 60 * 60,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: ({ user, url }) => sendPasswordResetEmail({ email: user.email, url })
  },
  emailVerification: {
    autoSignInAfterVerification: false,
    expiresIn: VERIFICATION_LINK_HOURS * 60 * 60,
    sendOnSignUp: true,
    sendVerificationEmail: ({ user, url }, request) =>
      sendVerificationEmail({ email: user.email, url }, request)
  },
  hooks: {
    before: createAuthMiddleware(async (context) => {
      if (
        context.path === "/sign-up/email" &&
        !constantTimeEqual(
          context.headers?.get("x-mboard-internal-auth") ?? "",
          environment.MBOARD_INTERNAL_AUTH_SECRET
        )
      ) {
        throw new APIError("FORBIDDEN", { message: "Public registration is disabled." });
      }
      if (context.path === "/sign-in/email") {
        const email =
          typeof context.body?.email === "string" ? context.body.email.trim().toLowerCase() : "";
        const clientIp = context.headers
          ? getIP(context.headers, context.context.options)
          : undefined;
        const allowed =
          email !== "" &&
          (await loginLimiter.takeAll(
            signInRules(email, clientIp ?? "no-trusted-ip", environment)
          ));
        if (!allowed) {
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many sign-in attempts." });
        }
        // An account without access is treated as no account: Better Auth then hashes the password
        // and answers as for an unknown address, in the same words and about the same time (M12g).
        if (!(await identities.isEmailAdmitted(email)))
          return { context: { body: { email: NO_ACCOUNT_EMAIL } } };
        return;
      }
      // Changing the password always signs every other session out, whatever the caller asked.
      if (context.path === "/change-password")
        return { context: { body: { revokeOtherSessions: true } } };
      // The reset link names its account only through the token; the remembered-device cleanup
      // in the password write needs the account (see `databaseHooks.account`).
      if (context.path === "/reset-password") {
        const token =
          typeof context.body?.token === "string"
            ? context.body.token
            : typeof context.query?.token === "string"
              ? context.query.token
              : "";
        if (token) {
          const reset = await context.context.internalAdapter.findVerificationValue(
            `${PASSWORD_RESET_PREFIX}${token}`
          );
          if (reset) notesFor(context.context).passwordUserId = reset.value;
        }
        return;
      }
      // Only an authenticator app, and always under MBoard's own name (ADR-027).
      if (context.path === "/two-factor/enable") {
        return {
          context: {
            body: { method: "totp", issuer: twoFactorIssuer(environment) }
          }
        };
      }
      // Access withdrawn during the ten minutes of the code step also blocks the sign-in: the
      // code step's account must still be admitted when the code is checked.
      if (
        context.path === "/two-factor/verify-totp" ||
        context.path === "/two-factor/verify-backup-code"
      ) {
        const cookie = context.context.createAuthCookie("two_factor");
        const identifier = await context.getSignedCookie(cookie.name, context.context.secret);
        if (!identifier) return;
        const pending = await context.context.internalAdapter.findVerificationValue(identifier);
        if (!pending || new Date(pending.expiresAt).getTime() <= Date.now()) return;
        if (await identities.getPrincipal(pending.value)) return;
        await context.context.internalAdapter.deleteVerificationByIdentifier(identifier);
        await context.context.internalAdapter.deleteVerificationByIdentifier(
          `${CODE_STEP_ATTEMPTS_PREFIX}${identifier}`
        );
        throw new APIError("UNAUTHORIZED", {
          code: "SIGN_IN_NOT_ALLOWED",
          message: "This sign-in can't be completed."
        });
      }
    }),
    after: createAuthMiddleware(async (context) => {
      const returned: unknown = context.context.returned;
      if (!returned || isAPIError(returned)) return;
      switch (context.path) {
        case "/change-password": {
          const userId = (returned as { user?: { id?: unknown } }).user?.id;
          if (typeof userId === "string")
            await recordAudit(
              userId,
              "account.password_changed",
              "Owner changed the account password; other sessions were signed out."
            );
          return;
        }
        case "/two-factor/verify-totp": {
          const userId = notesFor(context.context).twoFactorEnabledUserId;
          if (userId)
            await recordAudit(
              userId,
              "account.two_factor_enabled",
              "Two-factor sign-in turned on; other sessions and remembered devices were signed out."
            );
          return;
        }
        case "/two-factor/disable": {
          const userId = context.context.session?.user.id;
          if (userId)
            await recordAudit(
              userId,
              "account.two_factor_disabled",
              "Two-factor sign-in turned off; remembered devices were forgotten."
            );
          return;
        }
        case "/two-factor/generate-backup-codes": {
          const userId = context.context.session?.user.id;
          if (userId)
            await recordAudit(
              userId,
              "account.two_factor_backup_codes_created",
              "New backup codes were created; the earlier codes no longer work."
            );
          return;
        }
        case "/two-factor/verify-backup-code": {
          // Only a code step that ended in a new session is a sign-in with a backup code.
          const userId = context.context.newSession?.user.id;
          if (userId)
            await recordAudit(
              userId,
              "account.two_factor_backup_code_used",
              "Signed in with a backup code."
            );
          return;
        }
        default:
          return;
      }
    })
  },
  // Better Auth's messages and errors can hold what somebody typed: only codes are logged (M12g).
  logger: { log: logAuthMessage },
  onAPIError: {
    onError: (error) => {
      if (!isAPIError(error) || error.statusCode >= 500)
        logEvent("error", "auth.request_failed", error);
    }
  },
  plugins: [
    twoFactor({
      accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 15 * 60 },
      allowPasswordless: false,
      backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: "encrypted" },
      issuer: twoFactorIssuer(environment),
      skipVerificationOnEnable: false,
      totpOptions: { digits: 6, period: 30 },
      trustDeviceMaxAge: REMEMBERED_DEVICE_DAYS * 24 * 60 * 60,
      twoFactorCookieMaxAge: CODE_STEP_MINUTES * 60
    })
  ],
  rateLimit: {
    customRules: {
      "/request-password-reset": { max: 3, window: 60 },
      "/send-verification-email": { max: 3, window: 60 },
      "/sign-in/email": { max: signInRateLimitMax(environment), window: 60 },
      "/verify-email": { max: verifyEmailRateLimitMax(environment), window: 60 },
      ...twoFactorRateLimits(environment)
    },
    enabled: true,
    max: 100,
    window: 60
  },
  secret: environment.BETTER_AUTH_SECRET,
  session: {
    expiresIn: 60 * 60 * 24 * SESSION_IDLE_DAYS,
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
