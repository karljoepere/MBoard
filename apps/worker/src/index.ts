import { pathToFileURL } from "node:url";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import {
  BmwConnectionRepository,
  DevelopmentEmailRepository,
  OperationsStatusRepository,
  ReminderRunRepository,
  TelemetryRepository,
  createDatabase
} from "@mboard/db";
import {
  BmwMqttStream,
  BmwProviderError,
  DeterministicMockBmwProvider,
  PersonalBmwCarDataProvider,
  decryptCredential,
  encryptCredential,
  isPermanentMqttAuthenticationError,
  normalizeMeasurement,
  nextBmwReconnectDelay,
  parseCredentialKeyring,
  redactCredentialFields,
  type CredentialKeyring,
  type NormalizedMeasurement
} from "@mboard/integrations";
import {
  createEmailDelivery,
  emailSettingsIssues,
  type EmailSettings
} from "@mboard/integrations/email";
import { z } from "zod";

import {
  LOOP_HEALTHY_WITHIN_MS,
  sendHealthcheckPing,
  startHeartbeat,
  webHealthCheck
} from "./heartbeat";
import { startReminders } from "./reminders";

/**
 * The database and role each environment's worker must connect to. Production uses the same
 * role names as development (so the owner's development dump restores with its grants) and its
 * own database `mboard`.
 */
export function expectedWorkerDatabase(appEnv: "development" | "test" | "production"): {
  database: string;
  role: string;
} {
  if (appEnv === "test") return { database: "mboard_test", role: "mboard_test_worker" };
  return { database: appEnv === "production" ? "mboard" : "mboard_dev", role: "mboard_worker" };
}

const optionalUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().url().optional()
);

/** A variable that is set but empty counts as unset (compose passes `${NAME:-}` as ""). */
function withoutEmptyValues(source: unknown): unknown {
  if (typeof source !== "object" || source === null) return source;
  return Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
}

/** The complete email settings, or `null` when any is missing (reminders can't run then). */
function workerEmailSettings(value: {
  APP_ENV: EmailSettings["APP_ENV"];
  APP_BASE_URL?: string | undefined;
  EMAIL_DELIVERY_MODE?: EmailSettings["EMAIL_DELIVERY_MODE"] | undefined;
  EMAIL_FROM?: string | undefined;
  EMAIL_PROVIDER_API_KEY?: string | undefined;
}): EmailSettings | null {
  if (!value.APP_BASE_URL || !value.EMAIL_DELIVERY_MODE || !value.EMAIL_FROM) return null;
  return {
    APP_ENV: value.APP_ENV,
    APP_BASE_URL: value.APP_BASE_URL,
    EMAIL_DELIVERY_MODE: value.EMAIL_DELIVERY_MODE,
    EMAIL_FROM: value.EMAIL_FROM,
    EMAIL_PROVIDER_API_KEY: value.EMAIL_PROVIDER_API_KEY
  };
}

const workerEnvironmentObject = z
  .object({
    APP_ENV: z.enum(["development", "test", "production"]),
    DATABASE_WORKER_URL: z.string().url(),
    BMW_PROVIDER: z.enum(["mock", "personal"]).default("mock"),
    BMW_PERSONAL_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    BMW_PERSONAL_CLIENT_ID: z.string().min(1).optional(),
    BMW_ALLOWED_OWNER_EMAIL: z
      .string()
      .email()
      .transform((value) => value.toLowerCase())
      .optional(),
    BMW_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive().optional(),
    BMW_ENCRYPTION_KEYS: z.string().min(1).optional(),
    /** Shown in Administration → Health; set by the image build. */
    MBOARD_VERSION: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/)
        .default("dev")
    ),
    /** Healthchecks.io check for "worker alive and site up"; no request at all when unset. */
    HEALTHCHECKS_WORKER_URL: optionalUrl,
    /** The web's internal health route (e.g. http://web:3000/api/health). */
    MBOARD_WEB_HEALTH_URL: optionalUrl,
    /**
     * M12d: the daily reminder email. The email settings are the web's own values and required in
     * production; without them in development or tests no reminder runs. `off` stops the job.
     */
    MBOARD_REMINDERS: z.enum(["on", "off"]).default("on"),
    APP_BASE_URL: z.string().url().optional(),
    EMAIL_DELIVERY_MODE: z.enum(["capture", "external"]).optional(),
    EMAIL_FROM: z.string().min(3).optional(),
    EMAIL_PROVIDER_API_KEY: z.string().min(1).optional()
  })
  .superRefine((value, context) => {
    const databaseUrl = new URL(value.DATABASE_WORKER_URL);
    const expected = expectedWorkerDatabase(value.APP_ENV);
    if (
      databaseUrl.pathname.slice(1) !== expected.database ||
      databaseUrl.username !== expected.role
    ) {
      context.addIssue({
        code: "custom",
        message: "Worker database URL must use the dedicated worker role and expected database.",
        path: ["DATABASE_WORKER_URL"]
      });
    }
    if (value.HEALTHCHECKS_WORKER_URL) {
      if (!value.HEALTHCHECKS_WORKER_URL.startsWith("https://"))
        context.addIssue({
          code: "custom",
          message: "The Healthchecks URL must use HTTPS.",
          path: ["HEALTHCHECKS_WORKER_URL"]
        });
      if (!value.MBOARD_WEB_HEALTH_URL)
        context.addIssue({
          code: "custom",
          message: "The Healthchecks ping also needs the web's internal health URL.",
          path: ["MBOARD_WEB_HEALTH_URL"]
        });
    }
    const email = workerEmailSettings(value);
    if (email)
      for (const { path, message } of emailSettingsIssues(email))
        context.addIssue({ code: "custom", message, path: [path] });
    else if (value.APP_ENV === "production")
      for (const field of ["APP_BASE_URL", "EMAIL_DELIVERY_MODE", "EMAIL_FROM"] as const)
        if (value[field] === undefined)
          context.addIssue({
            code: "custom",
            message: "Production reminder emails need the web's email settings.",
            path: [field]
          });
    if (!value.BMW_PERSONAL_ENABLED) return;
    // ADR-026: the owner's personal BMW connection runs in local development or on the owner's
    // production server, never in tests; it always needs the explicit provider choice.
    if (value.APP_ENV === "test" || value.BMW_PROVIDER !== "personal") {
      context.addIssue({
        code: "custom",
        message:
          "Personal BMW worker access needs APP_ENV=development or production and BMW_PROVIDER=personal.",
        path: ["BMW_PERSONAL_ENABLED"]
      });
    }
    for (const field of [
      "BMW_PERSONAL_CLIENT_ID",
      "BMW_ALLOWED_OWNER_EMAIL",
      "BMW_ENCRYPTION_ACTIVE_VERSION",
      "BMW_ENCRYPTION_KEYS"
    ] as const) {
      if (value[field] === undefined)
        context.addIssue({
          code: "custom",
          message: "Personal BMW worker configuration is incomplete.",
          path: [field]
        });
    }
  });

export const environmentSchema = z.preprocess(withoutEmptyValues, workerEnvironmentObject);

type WorkerEnvironment = z.infer<typeof environmentSchema>;
type WorkerDependencies = {
  connections: BmwConnectionRepository;
  telemetry: TelemetryRepository;
  environment: WorkerEnvironment;
  keyring: CredentialKeyring | null;
  processId: string;
  ownerGateHash: string | null;
};

type PersonalTarget = { ownerId: string; connectionId: string; vehicleId: string };

export function nextRestRetryDelay(
  attemptCount: number,
  retryAfterSeconds?: number,
  random = Math.random
): number {
  if (retryAfterSeconds !== undefined) {
    return Math.max(retryAfterSeconds * 1_000, 60_000);
  }
  const base = Math.min(60_000 * 2 ** Math.max(0, attemptCount - 1), 15 * 60_000);
  return Math.round(base * (0.8 + random() * 0.4));
}

export function shouldLogMqttIngestionSummary(
  result: { inserted: number; conflicts: number },
  lastLoggedAt: number,
  now: number
): boolean {
  return (result.inserted > 0 || result.conflicts > 0) && now - lastLoggedAt >= 60_000;
}

function ownerGateHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function sameIdentity(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function personalProvider(dependencies: WorkerDependencies, target: PersonalTarget) {
  const clientId = dependencies.environment.BMW_PERSONAL_CLIENT_ID;
  if (!clientId) throw new Error("personal_provider_configuration_missing");
  return new PersonalBmwCarDataProvider(clientId, fetch, async () => {
    const reservation = await dependencies.connections.reserveRestRequest(
      target.ownerId,
      target.connectionId
    );
    if (!reservation.allowed)
      throw new BmwProviderError(
        "local_quota_exhausted",
        "The local BMW REST request budget is exhausted.",
        Math.ceil((reservation.resetAt.getTime() - Date.now()) / 1_000)
      );
  });
}

function sanitizedTelemetryEnvelope(measurements: readonly NormalizedMeasurement[]) {
  return measurements.map((measurement) => ({
    descriptor: measurement.descriptor,
    measuredAt: measurement.measuredAt?.toISOString() ?? null,
    observedAt: measurement.observedAt.toISOString(),
    providerEnvelopeAt: measurement.providerEnvelopeAt?.toISOString() ?? null,
    normalizedValue: measurement.normalizedValue,
    normalizedStatusCode: measurement.normalizedStatusCode,
    structuredValue: measurement.structuredValue,
    canonicalUnit: measurement.canonicalUnit,
    originalValue: measurement.originalValue,
    originalUnit: measurement.originalUnit,
    availability: measurement.availability,
    reason: measurement.reason
  }));
}

function log(level: "info" | "error", event: string, details: Record<string, unknown> = {}) {
  const redacted = redactCredentialFields(details) as Record<string, unknown>;
  process.stdout.write(
    `${JSON.stringify({ level, event, ...redacted, at: new Date().toISOString() })}\n`
  );
}

const allowedWorkerErrors = new Set([
  "vehicle_scope_missing",
  "worker_scope_unavailable",
  "personal_provider_disabled",
  "personal_provider_configuration_missing",
  "personal_mapping_incomplete",
  "refresh_token_unavailable",
  "refresh_scope_unavailable",
  "refresh_fence_lost",
  "connection_lease_lost",
  "connection_disconnected",
  "worker_claim_expired",
  "personal_owner_not_allowed"
]);

/** A setting the worker refuses to start with. Holds the variables' names, never their values. */
export class WorkerConfigurationError extends Error {
  constructor(readonly settings: readonly string[]) {
    super("worker_configuration_invalid");
  }
}

const UNREACHABLE_DATABASE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  // PostgreSQL: starting up, shutting down, or too many connections.
  "57P03",
  "57P01",
  "53300"
]);

function isDatabaseUnreachable(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, errors, message } = error as {
    code?: unknown;
    errors?: unknown;
    message?: unknown;
  };
  if (typeof code === "string" && UNREACHABLE_DATABASE_CODES.has(code)) return true;
  // Several addresses for one name fail together as an AggregateError.
  if (Array.isArray(errors)) return errors.some(isDatabaseUnreachable);
  return message === "Connection terminated unexpectedly";
}

/** The fields of the worker's last log line: a bounded code and, if known, the settings' names. */
export function workerFatalDetails(error: unknown): { errorCode: string; settings?: string[] } {
  if (error instanceof WorkerConfigurationError)
    return { errorCode: error.message, settings: [...error.settings] };
  if (isDatabaseUnreachable(error)) return { errorCode: "database_unreachable" };
  return { errorCode: workerErrorCode(error) };
}

function readWorkerEnvironment(source: Record<string, string | undefined>): {
  environment: WorkerEnvironment;
  keyring: CredentialKeyring | null;
} {
  const parsed = environmentSchema.safeParse(source);
  if (!parsed.success)
    throw new WorkerConfigurationError([
      ...new Set(parsed.error.issues.map(({ path }) => String(path[0] ?? "unknown")))
    ]);
  const environment = parsed.data;
  if (!environment.BMW_ENCRYPTION_KEYS || !environment.BMW_ENCRYPTION_ACTIVE_VERSION)
    return { environment, keyring: null };
  try {
    const keyring = parseCredentialKeyring(
      environment.BMW_ENCRYPTION_KEYS,
      environment.BMW_ENCRYPTION_ACTIVE_VERSION
    );
    return { environment, keyring };
  } catch {
    throw new WorkerConfigurationError(["BMW_ENCRYPTION_KEYS", "BMW_ENCRYPTION_ACTIVE_VERSION"]);
  }
}

function workerErrorCode(error: unknown): string {
  if (error instanceof BmwProviderError) return error.code;
  if (error instanceof Error && allowedWorkerErrors.has(error.message)) return error.message;
  return "unexpected_worker_error";
}

function abortWait(signal: AbortSignal): { promise: Promise<void>; cancel: () => void } {
  let listener: (() => void) | null = null;
  const promise = new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    listener = resolve;
    signal.addEventListener("abort", listener, { once: true });
  });
  return {
    promise,
    cancel: () => {
      if (listener) signal.removeEventListener("abort", listener);
      listener = null;
    }
  };
}

export function createObservedFailureSignal(): {
  promise: Promise<void>;
  fail: (error: Error) => void;
  throwIfFailed: () => void;
} {
  let failure: Error | null = null;
  let resolveFailure!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveFailure = resolve;
  });
  return {
    promise,
    fail: (error) => {
      if (failure) return;
      failure = error;
      resolveFailure();
    },
    throwIfFailed: () => {
      if (failure) throw failure;
    }
  };
}

function cancellableDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function freshPersonalTokens(
  dependencies: WorkerDependencies,
  target: PersonalTarget,
  connection: Awaited<ReturnType<BmwConnectionRepository["getPrivateConnection"]>>,
  now: Date,
  fence:
    | { streamFence: { leaseOwner: string; leaseGeneration: number } }
    | { syncFence: { runId: string; claimToken: string } }
) {
  if (!connection || !dependencies.keyring || !dependencies.environment.BMW_PERSONAL_CLIENT_ID)
    throw new Error("personal_provider_configuration_missing");
  const context = { ownerId: target.ownerId, connectionId: target.connectionId };
  let refreshRequested = false;
  let authGeneration = {
    stateVersion: connection.stateVersion,
    tokenVersion: connection.tokenVersion
  };
  try {
    const tokens = await dependencies.connections.withSerializedRefresh({
      ownerId: target.ownerId,
      connectionId: target.connectionId,
      now,
      ...fence,
      refresh: async (current) => {
        authGeneration = {
          stateVersion: current.stateVersion,
          tokenVersion: current.tokenVersion
        };
        const currentAccess = current.encryptedAccessToken
          ? decryptCredential(
              current.encryptedAccessToken,
              { ...context, kind: "access_token" },
              dependencies.keyring!
            )
          : null;
        const currentId = current.encryptedIdToken
          ? decryptCredential(
              current.encryptedIdToken,
              { ...context, kind: "id_token" },
              dependencies.keyring!
            )
          : null;
        const stillFresh =
          currentAccess &&
          currentId &&
          current.accessTokenExpiresAt &&
          current.idTokenExpiresAt &&
          Math.min(current.accessTokenExpiresAt.getTime(), current.idTokenExpiresAt.getTime()) >
            now.getTime() + 5 * 60_000;
        if (stillFresh)
          return {
            value: {
              accessToken: currentAccess,
              idToken: currentId,
              idTokenExpiresAt: current.idTokenExpiresAt!,
              authStateVersion: current.stateVersion,
              authTokenVersion: current.tokenVersion
            },
            encryptedAccessToken: current.encryptedAccessToken!,
            encryptedIdToken: current.encryptedIdToken!,
            accessTokenExpiresAt: current.accessTokenExpiresAt!,
            idTokenExpiresAt: current.idTokenExpiresAt!,
            write: false
          };
        if (!current.encryptedRefreshToken || !current.encryptedStreamingUsername)
          throw new Error("refresh_token_unavailable");
        const refreshToken = decryptCredential(
          current.encryptedRefreshToken,
          { ...context, kind: "refresh_token" },
          dependencies.keyring!
        );
        const expectedIdentity = decryptCredential(
          current.encryptedStreamingUsername,
          { ...context, kind: "streaming_username" },
          dependencies.keyring!
        );
        refreshRequested = true;
        const tokens = await personalProvider(dependencies, target).refreshTokens(
          refreshToken,
          now,
          current.refreshTokenExpiresAt ?? undefined
        );
        const accountHash = createHash("sha256").update(tokens.gcid).digest("hex");
        if (
          !sameIdentity(tokens.gcid, expectedIdentity) ||
          !current.externalAccountHash ||
          !sameIdentity(accountHash, current.externalAccountHash)
        )
          throw new BmwProviderError("unauthorized", "BMW account identity changed.");
        return {
          value: {
            accessToken: tokens.accessToken,
            idToken: tokens.idToken,
            idTokenExpiresAt: tokens.idTokenExpiresAt,
            authStateVersion: current.stateVersion,
            authTokenVersion: current.tokenVersion + 1
          },
          encryptedAccessToken: encryptCredential(
            tokens.accessToken,
            { ...context, kind: "access_token" },
            dependencies.keyring!
          ),
          encryptedIdToken: encryptCredential(
            tokens.idToken,
            { ...context, kind: "id_token" },
            dependencies.keyring!
          ),
          ...(tokens.refreshTokenReplaced
            ? {
                encryptedRefreshToken: encryptCredential(
                  tokens.refreshToken,
                  { ...context, kind: "refresh_token" },
                  dependencies.keyring!
                ),
                refreshTokenExpiresAt: tokens.refreshTokenExpiresAt
              }
            : {}),
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          idTokenExpiresAt: tokens.idTokenExpiresAt
        };
      }
    });
    if (refreshRequested)
      log("info", "token_refresh_persisted", { tokenVersion: tokens.authTokenVersion });
    return tokens;
  } catch (error) {
    if (error instanceof BmwProviderError && error.code === "invalid_grant") {
      await dependencies.connections.requireReauthorization({
        ownerId: target.ownerId,
        connectionId: target.connectionId,
        errorCode: "invalid_grant",
        expectedStateVersion: authGeneration.stateVersion,
        expectedTokenVersion: authGeneration.tokenVersion,
        ...fence
      });
    } else if (
      refreshRequested &&
      !(
        error instanceof Error &&
        ["refresh_fence_lost", "refresh_scope_unavailable"].includes(error.message)
      )
    ) {
      await dependencies.connections.requireReauthorization({
        ownerId: target.ownerId,
        connectionId: target.connectionId,
        errorCode: "refresh_outcome_uncertain",
        expectedStateVersion: authGeneration.stateVersion,
        expectedTokenVersion: authGeneration.tokenVersion,
        ...fence
      });
    }
    throw error;
  }
}

async function runPersonalStreamSession(
  dependencies: WorkerDependencies,
  target: PersonalTarget,
  signal: AbortSignal
): Promise<void> {
  if (!dependencies.keyring) throw new Error("personal_provider_configuration_missing");
  let attempt = 0;
  let hasConnected = false;
  let lastIngestionSummaryAt = 0;
  while (!signal.aborted) {
    const workerId = `${dependencies.processId}:stream:${randomUUID()}`;
    const now = new Date();
    const lease = await dependencies.connections.acquireLease({
      ownerId: target.ownerId,
      connectionId: target.connectionId,
      workerId,
      now,
      durationMs: 90_000
    });
    if (!lease) return;
    await dependencies.connections.setStreamStatus({
      ownerId: target.ownerId,
      connectionId: target.connectionId,
      workerId,
      generation: lease.generation,
      status: "connecting",
      errorCode: null
    });
    const stream = new BmwMqttStream();
    let renewal: ReturnType<typeof setInterval> | undefined;
    let sessionErrorCode: string | null = null;
    let permanentAuthenticationFailure = false;
    let authGeneration: { stateVersion: number; tokenVersion: number } | null = null;
    try {
      const context = await dependencies.connections.getWorkerContext(
        target.ownerId,
        target.connectionId,
        target.vehicleId
      );
      if (!context?.connection.encryptedStreamingUsername) return;
      if (
        !dependencies.ownerGateHash ||
        !context.connection.personalOwnerHash ||
        !sameIdentity(dependencies.ownerGateHash, context.connection.personalOwnerHash)
      )
        throw new Error("personal_owner_not_allowed");
      const tokens = await freshPersonalTokens(
        dependencies,
        target,
        context.connection,
        new Date(),
        { streamFence: { leaseOwner: workerId, leaseGeneration: lease.generation } }
      );
      authGeneration = {
        stateVersion: tokens.authStateVersion,
        tokenVersion: tokens.authTokenVersion
      };
      const username = decryptCredential(
        context.connection.encryptedStreamingUsername,
        { ownerId: target.ownerId, connectionId: target.connectionId, kind: "streaming_username" },
        dependencies.keyring
      );
      let streamReady = false;
      let startupStreamError: Error | null = null;
      const sessionFailure = createObservedFailureSignal();
      await stream.start({
        username,
        idToken: tokens.idToken,
        vin: context.link.externalVin,
        signal,
        onEnvelope: async (envelope) => {
          const receivedAt = envelope.receivedAt;
          attempt = 0;
          const measurements = envelope.measurements.flatMap((measurement) => {
            const value = normalizeMeasurement(measurement, receivedAt);
            return value ? [{ ...value }] : [];
          });
          const ingestion = await dependencies.telemetry.ingest({
            ownerId: target.ownerId,
            vehicleId: target.vehicleId,
            connectionId: target.connectionId,
            source: "bmw_mqtt",
            receivedAt,
            leaseOwner: workerId,
            leaseGeneration: lease.generation,
            measurements,
            sanitizedRaw: sanitizedTelemetryEnvelope(measurements)
          });
          const summaryAt = Date.now();
          if (shouldLogMqttIngestionSummary(ingestion, lastIngestionSummaryAt, summaryAt)) {
            lastIngestionSummaryAt = summaryAt;
            log("info", "mqtt_ingestion_summary", {
              measurementCount: measurements.length,
              inserted: ingestion.inserted,
              duplicates: ingestion.duplicates,
              conflicts: ingestion.conflicts
            });
          }
        },
        onError: (error) => {
          if (streamReady) sessionFailure.fail(error);
          else startupStreamError = error;
        }
      });
      streamReady = true;
      if (startupStreamError) throw startupStreamError;
      const subscribed = await dependencies.connections.setStreamStatus({
        ownerId: target.ownerId,
        connectionId: target.connectionId,
        workerId,
        generation: lease.generation,
        status: "subscribed",
        errorCode: null
      });
      if (!subscribed) throw new Error("connection_lease_lost");
      log("info", "mqtt_subscription_succeeded", { reconnected: hasConnected });
      if (hasConnected) {
        await dependencies.connections.requestReconcile(
          target.ownerId,
          target.connectionId,
          target.vehicleId
        );
      }
      hasConnected = true;
      renewal = setInterval(() => {
        void dependencies.connections
          .renewLease({
            ownerId: target.ownerId,
            connectionId: target.connectionId,
            workerId,
            generation: lease.generation,
            now: new Date(),
            durationMs: 90_000
          })
          .then((renewed) => {
            if (!renewed) sessionFailure.fail(new Error("connection_lease_lost"));
          })
          .catch(() => sessionFailure.fail(new Error("connection_lease_lost")));
      }, 30_000);
      const tokenRotationDelay = Math.max(
        1_000,
        tokens.idTokenExpiresAt.getTime() - Date.now() - 2 * 60_000
      );
      const aborted = abortWait(signal);
      let tokenTimeout: ReturnType<typeof setTimeout> | undefined;
      const tokenElapsed = new Promise<void>((resolve) => {
        tokenTimeout = setTimeout(resolve, tokenRotationDelay);
      });
      try {
        await Promise.race([sessionFailure.promise, tokenElapsed, aborted.promise]);
        sessionFailure.throwIfFailed();
      } finally {
        if (tokenTimeout) clearTimeout(tokenTimeout);
        aborted.cancel();
      }
    } catch (error) {
      permanentAuthenticationFailure =
        (error instanceof BmwProviderError &&
          (error.code === "invalid_grant" ||
            error.code === "unauthorized" ||
            error.code === "forbidden")) ||
        (error instanceof Error && isPermanentMqttAuthenticationError(error));
      sessionErrorCode = permanentAuthenticationFailure
        ? "authorization_failed"
        : error instanceof BmwProviderError
          ? error.code
          : error instanceof Error && error.message === "connection_lease_lost"
            ? "connection_lease_lost"
            : "stream_error";
      if (permanentAuthenticationFailure && authGeneration)
        await dependencies.connections.requireReauthorization({
          ownerId: target.ownerId,
          connectionId: target.connectionId,
          errorCode: "stream_authorization_failed",
          expectedStateVersion: authGeneration.stateVersion,
          expectedTokenVersion: authGeneration.tokenVersion,
          streamFence: { leaseOwner: workerId, leaseGeneration: lease.generation }
        });
      log("error", "stream_session_failed", {
        errorCode: sessionErrorCode
      });
    } finally {
      if (renewal) clearInterval(renewal);
      await stream.stop();
      await dependencies.connections.setStreamStatus({
        ownerId: target.ownerId,
        connectionId: target.connectionId,
        workerId,
        generation: lease.generation,
        status: signal.aborted ? "stopped" : "backoff",
        errorCode: sessionErrorCode
      });
      await dependencies.connections.releaseLease({
        ownerId: target.ownerId,
        connectionId: target.connectionId,
        workerId,
        generation: lease.generation
      });
    }
    if (signal.aborted) return;
    if (permanentAuthenticationFailure) return;
    const delay = nextBmwReconnectDelay(attempt++);
    await cancellableDelay(delay, signal);
  }
}

export async function runWorkerOnce(dependencies: WorkerDependencies): Promise<boolean> {
  const run = await dependencies.connections.claimNextSync(dependencies.processId);
  if (!run) return false;
  if (!run.vehicle_id) {
    await dependencies.connections.completeSync({
      ownerId: run.owner_id,
      runId: run.id,
      connectionId: run.connection_id,
      status: "failed",
      claimToken: run.claim_token,
      errorCode: "vehicle_scope_missing"
    });
    return true;
  }
  try {
    const context = await dependencies.connections.getWorkerContext(
      run.owner_id,
      run.connection_id,
      run.vehicle_id
    );
    if (!context) throw new Error("worker_scope_unavailable");
    const operationStartedAt = new Date();
    if (context.connection.providerMode === "mock") {
      const provider = new DeterministicMockBmwProvider();
      const snapshot = await provider.getSnapshot("", context.link.externalVin);
      const receivedAt = snapshot.receivedAt;
      const normalized = snapshot.measurements.flatMap((measurement) => {
        const value = normalizeMeasurement(measurement, receivedAt);
        return value ? [{ ...value }] : [];
      });
      await dependencies.telemetry.ingest({
        ownerId: run.owner_id,
        vehicleId: run.vehicle_id,
        connectionId: run.connection_id,
        source: "mock",
        receivedAt,
        syncRunId: run.id,
        syncClaimToken: run.claim_token,
        measurements: normalized,
        sanitizedRaw: sanitizedTelemetryEnvelope(normalized)
      });
    } else {
      if (!dependencies.environment.BMW_PERSONAL_ENABLED || !dependencies.keyring)
        throw new Error("personal_provider_disabled");
      if (
        !dependencies.ownerGateHash ||
        !context.connection.personalOwnerHash ||
        !sameIdentity(dependencies.ownerGateHash, context.connection.personalOwnerHash)
      )
        throw new Error("personal_owner_not_allowed");
      const clientId = dependencies.environment.BMW_PERSONAL_CLIENT_ID;
      if (!clientId) throw new Error("personal_provider_configuration_missing");
      if (!context.link.containerId) throw new Error("personal_mapping_incomplete");
      const tokens = await freshPersonalTokens(
        dependencies,
        { ownerId: run.owner_id, connectionId: run.connection_id, vehicleId: run.vehicle_id },
        context.connection,
        operationStartedAt,
        { syncFence: { runId: run.id, claimToken: run.claim_token } }
      );
      const snapshot = await personalProvider(dependencies, {
        ownerId: run.owner_id,
        connectionId: run.connection_id,
        vehicleId: run.vehicle_id
      }).getSnapshot(tokens.accessToken, context.link.externalVin, context.link.containerId);
      const receivedAt = snapshot.receivedAt;
      const normalized = snapshot.measurements.flatMap((measurement) => {
        const value = normalizeMeasurement(measurement, receivedAt);
        return value ? [{ ...value }] : [];
      });
      await dependencies.telemetry.ingest({
        ownerId: run.owner_id,
        vehicleId: run.vehicle_id,
        connectionId: run.connection_id,
        source: "bmw_rest",
        receivedAt,
        syncRunId: run.id,
        syncClaimToken: run.claim_token,
        measurements: normalized,
        sanitizedRaw: sanitizedTelemetryEnvelope(normalized)
      });
    }
    const completed = await dependencies.connections.completeSync({
      ownerId: run.owner_id,
      runId: run.id,
      connectionId: run.connection_id,
      status: "succeeded",
      claimToken: run.claim_token
    });
    log("info", completed ? "sync_succeeded" : "sync_completion_fenced", {
      provider: context.connection.providerMode
    });
  } catch (error) {
    const errorCode = workerErrorCode(error);
    const retryable =
      error instanceof BmwProviderError &&
      (error.code === "rate_limited" ||
        error.code === "provider_unavailable" ||
        error.code === "local_quota_exhausted");
    if (retryable && run.attempt_count < 3) {
      const retryDelayMs = nextRestRetryDelay(run.attempt_count, error.retryAfterSeconds);
      await dependencies.connections.retrySync({
        ownerId: run.owner_id,
        runId: run.id,
        connectionId: run.connection_id,
        errorCode,
        nextAttemptAt: new Date(Date.now() + retryDelayMs),
        claimToken: run.claim_token
      });
      log("info", "sync_retry_scheduled", { errorCode, retryDelayMs });
    } else {
      await dependencies.connections.completeSync({
        ownerId: run.owner_id,
        runId: run.id,
        connectionId: run.connection_id,
        status: "failed",
        claimToken: run.claim_token,
        errorCode: errorCode.slice(0, 120)
      });
      log("error", "sync_failed", { errorCode });
    }
  }
  return true;
}

export async function startWorker(
  source: Record<string, string | undefined> = process.env,
  options: { signal?: AbortSignal; idlePollMs?: number; now?: () => Date } = {}
) {
  const { environment, keyring } = readWorkerEnvironment(source);
  const database = createDatabase(environment.DATABASE_WORKER_URL);
  const { database: expectedDatabase, role: expectedRole } = expectedWorkerDatabase(
    environment.APP_ENV
  );
  let identity: { rows: Array<{ current_user: string; current_database: string }> };
  try {
    identity = await database.pool.query<{ current_user: string; current_database: string }>(
      "select current_user, current_database() as current_database"
    );
  } catch (error) {
    await database.pool.end();
    throw error;
  }
  if (
    identity.rows[0]?.current_user !== expectedRole ||
    identity.rows[0]?.current_database !== expectedDatabase
  ) {
    await database.pool.end();
    throw new Error("worker_database_identity_mismatch");
  }
  const dependencies: WorkerDependencies = {
    connections: new BmwConnectionRepository(database.db),
    telemetry: new TelemetryRepository(database.db),
    environment,
    keyring,
    processId: `worker:${process.pid}:${randomUUID()}`,
    ownerGateHash: environment.BMW_ALLOWED_OWNER_EMAIL
      ? ownerGateHash(environment.BMW_ALLOWED_OWNER_EMAIL)
      : null
  };
  const abort = new AbortController();
  const streamSessions = new Map<string, Promise<void>>();
  let nextCleanupAt = 0;
  let nextPeriodicReconcileAt = 0;
  const stop = () => abort.abort();
  const stopFromExternalSignal = () => abort.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (options.signal?.aborted) abort.abort();
  else options.signal?.addEventListener("abort", stopFromExternalSignal, { once: true });
  log("info", "worker_started", { provider: environment.BMW_PROVIDER });
  const operations = new OperationsStatusRepository(database.db);
  let lastLoopAt = Date.now();
  const healthchecksUrl = environment.HEALTHCHECKS_WORKER_URL;
  const webHealthUrl = environment.MBOARD_WEB_HEALTH_URL;
  const heartbeat = startHeartbeat(
    {
      isLoopHealthy: () => Date.now() - lastLoopAt < LOOP_HEALTHY_WITHIN_MS,
      recordHeartbeat: () => operations.recordWorkerHeartbeat(environment.MBOARD_VERSION),
      ...(healthchecksUrl && webHealthUrl
        ? {
            ping: {
              webHealthy: () => webHealthCheck(webHealthUrl),
              send: () => sendHealthcheckPing(healthchecksUrl)
            }
          }
        : {}),
      log
    },
    abort.signal
  );
  const emailSettings =
    environment.MBOARD_REMINDERS === "on" ? workerEmailSettings(environment) : null;
  let reminders: Promise<void> = Promise.resolve();
  if (emailSettings) {
    const captured = new DevelopmentEmailRepository(database.db);
    reminders = startReminders({
      repository: new ReminderRunRepository(database.db),
      deliver: createEmailDelivery({
        settings: emailSettings,
        capture: (email) => captured.capture(email),
        log: (event, details) => log(event === "email_delivered" ? "info" : "error", event, details)
      }),
      appBaseUrl: emailSettings.APP_BASE_URL,
      signal: abort.signal,
      ...(options.now ? { now: options.now } : {}),
      log
    });
  } else
    log("info", "reminders_disabled", {
      reason: environment.MBOARD_REMINDERS === "off" ? "switched_off" : "email_not_configured"
    });
  try {
    while (!abort.signal.aborted) {
      lastLoopAt = Date.now();
      if (Date.now() >= nextCleanupAt) {
        try {
          const cleaned = await dependencies.telemetry.cleanup();
          log("info", "retention_cleanup_completed", cleaned);
        } catch {
          log("error", "retention_cleanup_failed", {
            errorCode: "retention_cleanup_failed"
          });
        }
        nextCleanupAt = Date.now() + 60 * 60_000;
      }
      const handled = await runWorkerOnce(dependencies);
      if (environment.BMW_PERSONAL_ENABLED) {
        const discoveredTargets = await dependencies.connections.listReadyPersonalStreams(
          ownerGateHash(environment.BMW_ALLOWED_OWNER_EMAIL!)
        );
        const targets: PersonalTarget[] = [];
        for (const target of discoveredTargets) {
          if (
            await dependencies.connections.getWorkerContext(
              target.ownerId,
              target.connectionId,
              target.vehicleId
            )
          )
            targets.push(target);
        }
        if (Date.now() >= nextPeriodicReconcileAt) {
          for (const target of targets) {
            await dependencies.connections.requestReconcile(
              target.ownerId,
              target.connectionId,
              target.vehicleId
            );
          }
          nextPeriodicReconcileAt = Date.now() + 5 * 60_000;
        }
        for (const target of targets) {
          const key = target.connectionId;
          if (streamSessions.has(key)) continue;
          const session = runPersonalStreamSession(dependencies, target, abort.signal)
            .catch(() => {
              log("error", "stream_session_rejected", {
                errorCode: "stream_session_rejected"
              });
            })
            .finally(() => streamSessions.delete(key));
          streamSessions.set(key, session);
        }
      }
      if (!handled) await cancellableDelay(options.idlePollMs ?? 1_000, abort.signal);
    }
  } finally {
    abort.abort();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    options.signal?.removeEventListener("abort", stopFromExternalSignal);
    let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(streamSessions.values()),
      new Promise<void>((resolve) => {
        shutdownTimer = setTimeout(resolve, 15_000);
      })
    ]);
    if (shutdownTimer) clearTimeout(shutdownTimer);
    await Promise.all([heartbeat, reminders]);
    await database.pool.end();
    log("info", "worker_stopped");
  }
}

export const personalWorkerCapabilities = { stream: BmwMqttStream, encryptCredential };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startWorker().catch((error: unknown) => {
    log("error", "worker_fatal", workerFatalDetails(error));
    process.exitCode = 1;
  });
}
