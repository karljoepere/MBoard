import { pathToFileURL } from "node:url";

import { BmwConnectionRepository, TelemetryRepository, createDatabase } from "@mboard/db";
import {
  BmwMqttStream,
  BmwProviderError,
  DeterministicMockBmwProvider,
  PersonalBmwCarDataProvider,
  decryptCredential,
  encryptCredential,
  normalizeMeasurement,
  nextBmwReconnectDelay,
  parseCredentialKeyring,
  redactCredentialFields,
  type CredentialKeyring,
  type NormalizedMeasurement
} from "@mboard/integrations";
import { z } from "zod";

const environmentSchema = z
  .object({
    APP_ENV: z.enum(["development", "test", "production"]),
    DATABASE_WORKER_URL: z.string().url(),
    BMW_PROVIDER: z.enum(["mock", "personal"]).default("mock"),
    BMW_PERSONAL_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    BMW_PERSONAL_CLIENT_ID: z.string().min(1).optional(),
    BMW_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive().optional(),
    BMW_ENCRYPTION_KEYS: z.string().min(1).optional()
  })
  .superRefine((value, context) => {
    if (!value.BMW_PERSONAL_ENABLED) return;
    if (value.APP_ENV !== "development" || value.BMW_PROVIDER !== "personal") {
      context.addIssue({
        code: "custom",
        message: "Personal BMW worker access is local-development only and must be explicit.",
        path: ["BMW_PERSONAL_ENABLED"]
      });
    }
    for (const field of [
      "BMW_PERSONAL_CLIENT_ID",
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

type WorkerEnvironment = z.infer<typeof environmentSchema>;
type WorkerDependencies = {
  connections: BmwConnectionRepository;
  telemetry: TelemetryRepository;
  environment: WorkerEnvironment;
  keyring: CredentialKeyring | null;
};

type PersonalTarget = { ownerId: string; connectionId: string; vehicleId: string };

export function nextRestRetryDelay(
  attemptCount: number,
  retryAfterSeconds?: number,
  random = Math.random
): number {
  if (retryAfterSeconds !== undefined) {
    return Math.min(Math.max(retryAfterSeconds * 1_000, 60_000), 6 * 60 * 60_000);
  }
  const base = Math.min(60_000 * 2 ** Math.max(0, attemptCount - 1), 15 * 60_000);
  return Math.round(base * (0.8 + random() * 0.4));
}

function sanitizedTelemetryEnvelope(measurements: readonly NormalizedMeasurement[]) {
  return measurements.map((measurement) => ({
    descriptor: measurement.descriptor,
    measuredAt: measurement.measuredAt.toISOString(),
    providerEnvelopeAt: measurement.providerEnvelopeAt?.toISOString() ?? null,
    normalizedValue: measurement.normalizedValue,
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

async function freshPersonalTokens(
  dependencies: WorkerDependencies,
  target: PersonalTarget,
  connection: Awaited<ReturnType<BmwConnectionRepository["getPrivateConnection"]>>,
  now: Date
) {
  if (!connection || !dependencies.keyring || !dependencies.environment.BMW_PERSONAL_CLIENT_ID)
    throw new Error("personal_provider_configuration_missing");
  const context = { ownerId: target.ownerId, connectionId: target.connectionId };
  const accessToken = connection.encryptedAccessToken
    ? decryptCredential(
        connection.encryptedAccessToken,
        { ...context, kind: "access_token" },
        dependencies.keyring
      )
    : null;
  const idToken = connection.encryptedIdToken
    ? decryptCredential(
        connection.encryptedIdToken,
        { ...context, kind: "id_token" },
        dependencies.keyring
      )
    : null;
  const refreshNeeded =
    !accessToken ||
    !idToken ||
    !connection.accessTokenExpiresAt ||
    !connection.idTokenExpiresAt ||
    Math.min(connection.accessTokenExpiresAt.getTime(), connection.idTokenExpiresAt.getTime()) <=
      now.getTime() + 5 * 60_000;
  if (!refreshNeeded) {
    return { accessToken, idToken, idTokenExpiresAt: connection.idTokenExpiresAt! };
  }
  if (!connection.encryptedRefreshToken) throw new Error("refresh_token_unavailable");
  const refreshToken = decryptCredential(
    connection.encryptedRefreshToken,
    { ...context, kind: "refresh_token" },
    dependencies.keyring
  );
  try {
    const tokens = await new PersonalBmwCarDataProvider(
      dependencies.environment.BMW_PERSONAL_CLIENT_ID
    ).refreshTokens(refreshToken, now);
    const rotated = await dependencies.connections.rotateTokens({
      ownerId: target.ownerId,
      connectionId: target.connectionId,
      expectedTokenVersion: connection.tokenVersion,
      encryptedAccessToken: encryptCredential(
        tokens.accessToken,
        { ...context, kind: "access_token" },
        dependencies.keyring
      ),
      encryptedIdToken: encryptCredential(
        tokens.idToken,
        { ...context, kind: "id_token" },
        dependencies.keyring
      ),
      encryptedRefreshToken: encryptCredential(
        tokens.refreshToken,
        { ...context, kind: "refresh_token" },
        dependencies.keyring
      ),
      accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      idTokenExpiresAt: tokens.idTokenExpiresAt,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt
    });
    if (!rotated) throw new Error("refresh_version_conflict");
    return {
      accessToken: tokens.accessToken,
      idToken: tokens.idToken,
      idTokenExpiresAt: tokens.idTokenExpiresAt
    };
  } catch (error) {
    if (error instanceof BmwProviderError && error.code === "invalid_grant") {
      await dependencies.connections.requireReauthorization(
        target.ownerId,
        target.connectionId,
        "invalid_grant"
      );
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
  while (!signal.aborted) {
    const workerId = `worker-${process.pid}`;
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
    try {
      const context = await dependencies.connections.getWorkerContext(
        target.ownerId,
        target.connectionId,
        target.vehicleId
      );
      if (!context?.connection.encryptedStreamingUsername) return;
      const tokens = await freshPersonalTokens(
        dependencies,
        target,
        context.connection,
        new Date()
      );
      const username = decryptCredential(
        context.connection.encryptedStreamingUsername,
        { ownerId: target.ownerId, connectionId: target.connectionId, kind: "streaming_username" },
        dependencies.keyring
      );
      let sessionFailure: ((error: Error) => void) | undefined;
      const failed = new Promise<never>((_resolve, reject) => {
        sessionFailure = reject;
      });
      await stream.start({
        username,
        idToken: tokens.idToken,
        vin: context.link.externalVin,
        onEnvelope: async (envelope) => {
          const receivedAt = new Date();
          attempt = 0;
          const measurements = envelope.measurements.flatMap((measurement) => {
            const value = normalizeMeasurement(measurement);
            return value ? [{ ...value }] : [];
          });
          await dependencies.telemetry.ingest({
            ownerId: target.ownerId,
            vehicleId: target.vehicleId,
            connectionId: target.connectionId,
            source: "bmw_mqtt",
            receivedAt,
            leaseGeneration: lease.generation,
            measurements,
            sanitizedRaw: sanitizedTelemetryEnvelope(measurements)
          });
        },
        onError: (error) => sessionFailure?.(error)
      });
      await dependencies.connections.setStreamStatus({
        ownerId: target.ownerId,
        connectionId: target.connectionId,
        workerId,
        generation: lease.generation,
        status: "subscribed",
        errorCode: null
      });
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
            if (!renewed) sessionFailure?.(new Error("connection_lease_lost"));
          });
      }, 30_000);
      const tokenRotationDelay = Math.max(
        1_000,
        tokens.idTokenExpiresAt.getTime() - Date.now() - 2 * 60_000
      );
      await Promise.race([
        failed,
        new Promise<void>((resolve) => setTimeout(resolve, tokenRotationDelay)),
        new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true })
        )
      ]);
    } catch (error) {
      sessionErrorCode =
        error instanceof BmwProviderError
          ? error.code
          : error instanceof Error && error.message === "connection_lease_lost"
            ? "connection_lease_lost"
            : "stream_error";
      log("error", "stream_session_failed", {
        connectionId: target.connectionId,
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
    const delay = nextBmwReconnectDelay(attempt++);
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, delay);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true }
      );
    });
  }
}

export async function runWorkerOnce(dependencies: WorkerDependencies): Promise<boolean> {
  const run = await dependencies.connections.claimNextSync();
  if (!run) return false;
  if (!run.vehicle_id) {
    await dependencies.connections.completeSync({
      ownerId: run.owner_id,
      runId: run.id,
      connectionId: run.connection_id,
      status: "failed",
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
    const receivedAt = new Date();
    if (context.connection.providerMode === "mock") {
      const provider = new DeterministicMockBmwProvider();
      const snapshot = await provider.getSnapshot("", context.link.externalVin);
      const normalized = snapshot.measurements.flatMap((measurement) => {
        const value = normalizeMeasurement(measurement);
        return value ? [{ ...value }] : [];
      });
      await dependencies.telemetry.ingest({
        ownerId: run.owner_id,
        vehicleId: run.vehicle_id,
        connectionId: run.connection_id,
        source: "mock",
        receivedAt,
        measurements: normalized,
        sanitizedRaw: sanitizedTelemetryEnvelope(normalized)
      });
    } else {
      if (!dependencies.environment.BMW_PERSONAL_ENABLED || !dependencies.keyring)
        throw new Error("personal_provider_disabled");
      const clientId = dependencies.environment.BMW_PERSONAL_CLIENT_ID;
      if (!clientId) throw new Error("personal_provider_configuration_missing");
      const workerId = `worker-${process.pid}`;
      const lease = await dependencies.connections.acquireLease({
        ownerId: run.owner_id,
        connectionId: run.connection_id,
        workerId,
        now: receivedAt,
        durationMs: 90_000
      });
      if (!lease) throw new Error("connection_lease_unavailable");
      try {
        if (!context.link.containerId) throw new Error("personal_mapping_incomplete");
        const tokens = await freshPersonalTokens(
          dependencies,
          { ownerId: run.owner_id, connectionId: run.connection_id, vehicleId: run.vehicle_id },
          context.connection,
          receivedAt
        );
        const snapshot = await new PersonalBmwCarDataProvider(clientId).getSnapshot(
          tokens.accessToken,
          context.link.externalVin,
          context.link.containerId
        );
        const normalized = snapshot.measurements.flatMap((measurement) => {
          const value = normalizeMeasurement(measurement);
          return value ? [{ ...value }] : [];
        });
        await dependencies.telemetry.ingest({
          ownerId: run.owner_id,
          vehicleId: run.vehicle_id,
          connectionId: run.connection_id,
          source: "bmw_rest",
          receivedAt,
          leaseGeneration: lease.generation,
          measurements: normalized,
          sanitizedRaw: sanitizedTelemetryEnvelope(normalized)
        });
      } finally {
        await dependencies.connections.releaseLease({
          ownerId: run.owner_id,
          connectionId: run.connection_id,
          workerId,
          generation: lease.generation
        });
      }
    }
    await dependencies.connections.completeSync({
      ownerId: run.owner_id,
      runId: run.id,
      connectionId: run.connection_id,
      status: "succeeded"
    });
    log("info", "sync_succeeded", { runId: run.id, provider: context.connection.providerMode });
  } catch (error) {
    const errorCode =
      error instanceof BmwProviderError
        ? error.code
        : error instanceof Error
          ? error.message
          : "unexpected_worker_error";
    const retryable =
      error instanceof BmwProviderError &&
      (error.code === "rate_limited" || error.code === "provider_unavailable");
    if (retryable && run.attempt_count < 3) {
      const retryDelayMs = nextRestRetryDelay(run.attempt_count, error.retryAfterSeconds);
      await dependencies.connections.retrySync({
        ownerId: run.owner_id,
        runId: run.id,
        connectionId: run.connection_id,
        errorCode,
        nextAttemptAt: new Date(Date.now() + retryDelayMs)
      });
      log("info", "sync_retry_scheduled", { runId: run.id, errorCode, retryDelayMs });
    } else {
      await dependencies.connections.completeSync({
        ownerId: run.owner_id,
        runId: run.id,
        connectionId: run.connection_id,
        status: "failed",
        errorCode: errorCode.slice(0, 120)
      });
      log("error", "sync_failed", { runId: run.id, errorCode });
    }
  }
  return true;
}

export async function startWorker(source: Record<string, string | undefined> = process.env) {
  const environment = environmentSchema.parse(source);
  const database = createDatabase(environment.DATABASE_WORKER_URL);
  const keyring =
    environment.BMW_ENCRYPTION_KEYS && environment.BMW_ENCRYPTION_ACTIVE_VERSION
      ? parseCredentialKeyring(
          environment.BMW_ENCRYPTION_KEYS,
          environment.BMW_ENCRYPTION_ACTIVE_VERSION
        )
      : null;
  const dependencies: WorkerDependencies = {
    connections: new BmwConnectionRepository(database.db),
    telemetry: new TelemetryRepository(database.db),
    environment,
    keyring
  };
  const abort = new AbortController();
  const streamSessions = new Map<string, Promise<void>>();
  let nextCleanupAt = 0;
  let nextPeriodicReconcileAt = 0;
  const stop = () => abort.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  log("info", "worker_started", { provider: environment.BMW_PROVIDER });
  try {
    while (!abort.signal.aborted) {
      if (Date.now() >= nextCleanupAt) {
        try {
          const cleaned = await dependencies.telemetry.cleanup();
          log("info", "retention_cleanup_completed", cleaned);
        } catch (error) {
          log("error", "retention_cleanup_failed", {
            errorCode: error instanceof Error ? error.message : "unexpected_cleanup_error"
          });
        }
        nextCleanupAt = Date.now() + 60 * 60_000;
      }
      const handled = await runWorkerOnce(dependencies);
      if (environment.BMW_PERSONAL_ENABLED) {
        const targets = await dependencies.connections.listReadyPersonalStreams();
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
          const session = runPersonalStreamSession(dependencies, target, abort.signal).finally(() =>
            streamSessions.delete(key)
          );
          streamSessions.set(key, session);
        }
      }
      if (!handled)
        await new Promise<void>((resolve) => {
          const timeout = setTimeout(resolve, 1_000);
          abort.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timeout);
              resolve();
            },
            { once: true }
          );
        });
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await Promise.allSettled(streamSessions.values());
    await database.pool.end();
    log("info", "worker_stopped");
  }
}

export const personalWorkerCapabilities = { stream: BmwMqttStream, encryptCredential };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startWorker().catch((error: unknown) => {
    log("error", "worker_fatal", {
      errorCode: error instanceof Error ? error.message : "unexpected_worker_error"
    });
    process.exitCode = 1;
  });
}
