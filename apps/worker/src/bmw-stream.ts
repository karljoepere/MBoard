import { randomUUID } from "node:crypto";

import type { BmwConnectionRepository, TelemetryRepository } from "@mboard/db";
import {
  BMW_MQTT_POLICY,
  BmwProviderError,
  BmwStreamIdentityError,
  BmwStreamRefusedError,
  CredentialUnreadableError,
  constantTimeEqual,
  decryptCredential,
  needsNewSignIn,
  nextBmwReconnectDelay,
  normalizeMeasurement,
  type BmwMqttStream,
  type BmwSessionTokens,
  type NormalizedMeasurement
} from "@mboard/integrations";

import {
  TokenRefreshDeferredError,
  sessionTokens,
  type PersonalTarget,
  type TokenDependencies
} from "./bmw-tokens";

/**
 * Milestone 12f (ADR-030): the live stream of one BMW connection. Three ends are told apart: a
 * planned reconnect (new tokens; not a failure), an ordinary failure (tried again, waiting longer
 * each time) and a refusal by BMW (once more with fresh tokens, then a new sign-in is needed).
 */

/** Long enough that a worker that died can't be followed within BMW's 65 seconds. */
const LEASE_MS = 95_000;
const LEASE_RENEWAL_MS = 30_000;
/** How often a lease that isn't free yet is tried again. */
const LEASE_RETRY_MS = 5_000;
/** New tokens are fetched this long before the old ones end, while the stream still runs. */
const REFRESH_LEAD_MS = 10 * 60_000;
const MINIMUM_SESSION_MS = REFRESH_LEAD_MS + 60_000;
/** With BMW's token endpoint down, a stream still starts on tokens that are good this long. */
const FALLBACK_SESSION_MS = 60_000;
/** A connection that lasted this long wasn't part of a series of failures. */
export const STABLE_CONNECTION_MS = 10 * 60_000;
/** A planned reconnect takes 65 to 80 seconds; a longer gap may have missed data. */
const PLANNED_GAP_MS = 3 * 60_000;
/** A long pause ends early when the owner signs in again or disconnects meanwhile. */
const PAUSE_CHECK_MS = 60_000;
const SKIPPED_LOG_INTERVAL_MS = 60 * 60_000;
const COUNTER_LIMIT = 1_000_000;

export type StreamDependencies = TokenDependencies & {
  connections: TokenDependencies["connections"] &
    Pick<
      BmwConnectionRepository,
      | "acquireLease"
      | "renewLease"
      | "releaseLease"
      | "setStreamStatus"
      | "recordStreamDisconnected"
      | "getWorkerContext"
      | "requestReconcile"
    >;
  telemetry: Pick<TelemetryRepository, "ingest">;
  ownerGateHash: string | null;
  processId: string;
  /** When this worker process started. */
  startedAt: Date;
  createStream: () => Pick<BmwMqttStream, "start" | "stop">;
};

export function shouldLogMqttIngestionSummary(
  result: { inserted: number; conflicts: number },
  lastLoggedAt: number,
  now: number
): boolean {
  return (result.inserted > 0 || result.conflicts > 0) && now - lastLoggedAt >= 60_000;
}

export function sanitizedTelemetryEnvelope(measurements: readonly NormalizedMeasurement[]) {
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

/** Counts what the parser set aside; logs the sums at most hourly, never a key or a value. */
class SkippedMessageCounter {
  private counts = { skippedMessages: 0, unsupportedEntries: 0, malformedEntries: 0 };
  private lastLoggedAt: number | null = null;

  add(
    input: { skippedMessages?: number; unsupportedEntries: number; malformedEntries: number },
    now: number,
    log: StreamDependencies["log"]
  ): void {
    const { counts } = this;
    const sum = (left: number, right: number) => Math.min(COUNTER_LIMIT, left + right);
    counts.skippedMessages = sum(counts.skippedMessages, input.skippedMessages ?? 0);
    counts.unsupportedEntries = sum(counts.unsupportedEntries, input.unsupportedEntries);
    counts.malformedEntries = sum(counts.malformedEntries, input.malformedEntries);
    if (counts.skippedMessages + counts.malformedEntries === 0) return;
    if (this.lastLoggedAt !== null && now - this.lastLoggedAt < SKIPPED_LOG_INTERVAL_MS) return;
    log("info", "mqtt_messages_skipped", { ...counts });
    this.lastLoggedAt = now;
    this.counts = { skippedMessages: 0, unsupportedEntries: 0, malformedEntries: 0 };
  }
}

function streamErrorCode(error: unknown): string {
  if (error instanceof BmwStreamRefusedError) return `stream_${error.refused}_refused`;
  if (error instanceof BmwStreamIdentityError) return "stream_wrong_vehicle";
  if (error instanceof TokenRefreshDeferredError) return error.code;
  if (error instanceof CredentialUnreadableError) return "credentials_unreadable";
  if (error instanceof BmwProviderError) return error.code;
  if (
    error instanceof Error &&
    ["connection_lease_lost", "personal_owner_not_allowed"].includes(error.message)
  )
    return error.message;
  return "stream_error";
}

/** How one connection (or attempt) ended. */
type ConnectionEnd = {
  kind: "stopped" | "planned" | "deferred" | "failed" | "finished";
  errorCode: string | null;
  /** The connection had been subscribed for this long. */
  connectedMs: number;
  retryAt?: Date;
  stateVersion: number | null;
};

/** What the next connection needs to know about the earlier ones. */
type SessionMemory = {
  attempt: number;
  previousEndPlanned: boolean;
  /** Set after a refusal: the next try must not use these tokens again. */
  refusedTokenVersion: number | null;
  lastIngestionSummaryAt: number;
  skipped: SkippedMessageCounter;
};

export async function runPersonalStreamSession(
  dependencies: StreamDependencies,
  target: PersonalTarget,
  signal: AbortSignal
): Promise<void> {
  const { clock, connections } = dependencies;
  const { ownerId, connectionId, vehicleId } = target;
  const memory: SessionMemory = {
    attempt: 0,
    previousEndPlanned: false,
    refusedTokenVersion: null,
    lastIngestionSummaryAt: 0,
    skipped: new SkippedMessageCounter()
  };
  const context = () => connections.getWorkerContext(ownerId, connectionId, vehicleId);

  while (!signal.aborted) {
    const workerId = `${dependencies.processId}:stream:${randomUUID()}`;
    const lease = await connections.acquireLease({
      ownerId,
      connectionId,
      workerId,
      now: clock.now(),
      durationMs: LEASE_MS,
      minimumGapMs: BMW_MQTT_POLICY.minimumReconnectMs,
      workerStartedAt: dependencies.startedAt
    });
    if (!lease) {
      // Held by another worker, or the 65 seconds since the last connection aren't over.
      if (!(await context())) return;
      await clock.delay(LEASE_RETRY_MS, signal);
      continue;
    }
    const end = await runConnection(dependencies, target, signal, memory, {
      owner: workerId,
      generation: lease.generation,
      lastStreamDisconnectedAt: lease.lastStreamDisconnectedAt
    });
    memory.previousEndPlanned = end.kind === "planned";
    if (signal.aborted || end.kind === "stopped" || end.kind === "finished") return;

    if (end.kind !== "failed" || end.connectedMs >= STABLE_CONNECTION_MS) memory.attempt = 0;
    const pauseMs =
      end.kind === "deferred"
        ? Math.max(
            end.retryAt!.getTime() - clock.now().getTime(),
            end.connectedMs > 0 ? BMW_MQTT_POLICY.minimumReconnectMs : 1_000
          )
        : nextBmwReconnectDelay(end.kind === "planned" ? 0 : memory.attempt++);
    const until = clock.now().getTime() + pauseMs;
    while (!signal.aborted) {
      const remaining = until - clock.now().getTime();
      if (remaining <= 0) break;
      await clock.delay(Math.min(remaining, PAUSE_CHECK_MS), signal);
      if (signal.aborted) return;
      const current = await context();
      if (!current) return;
      if (end.stateVersion !== null && current.connection.stateVersion !== end.stateVersion) break;
    }
  }
}

async function runConnection(
  dependencies: StreamDependencies,
  target: PersonalTarget,
  signal: AbortSignal,
  memory: SessionMemory,
  lease: { owner: string; generation: number; lastStreamDisconnectedAt: Date | null }
): Promise<ConnectionEnd> {
  const { clock, connections, keyring, log } = dependencies;
  const { ownerId, connectionId, vehicleId } = target;
  const held = {
    ownerId,
    connectionId,
    workerId: lease.owner,
    generation: lease.generation
  };
  const fence = {
    streamFence: { leaseOwner: lease.owner, leaseGeneration: lease.generation }
  };
  const stream = dependencies.createStream();
  /** Aborts with the worker, and when this connection ends for any reason. */
  const over = new AbortController();
  const stop = () => over.abort();
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();

  let connectionStarted = false;
  let connectedAt: number | null = null;
  let stateVersion: number | null = null;
  let renewal: Promise<Error | null> | null = null;
  const ended = (
    kind: ConnectionEnd["kind"],
    details: Partial<Pick<ConnectionEnd, "errorCode" | "retryAt">> = {}
  ): ConnectionEnd => ({
    kind,
    errorCode: null,
    ...details,
    connectedMs: connectedAt === null ? 0 : clock.now().getTime() - connectedAt,
    stateVersion
  });

  const connection = async (): Promise<ConnectionEnd> => {
    await connections.setStreamStatus({ ...held, status: "connecting" });
    const context = await connections.getWorkerContext(ownerId, connectionId, vehicleId);
    if (!context?.connection.encryptedStreamingUsername) return ended("finished");
    stateVersion = context.connection.stateVersion;
    if (
      !dependencies.ownerGateHash ||
      !context.connection.personalOwnerHash ||
      !constantTimeEqual(dependencies.ownerGateHash, context.connection.personalOwnerHash)
    )
      throw new Error("personal_owner_not_allowed");
    const tokens = await sessionTokens(dependencies, target, fence, {
      minimumValidityMs: MINIMUM_SESSION_MS,
      fallbackValidityMs: FALLBACK_SESSION_MS,
      ...(memory.refusedTokenVersion === null
        ? {}
        : { refusedTokenVersion: memory.refusedTokenVersion })
    });
    const username = decryptCredential(
      context.connection.encryptedStreamingUsername,
      { ownerId, connectionId, kind: "streaming_username" },
      keyring
    );
    if (over.signal.aborted) return ended("stopped");

    const failure = createObservedFailureSignal();
    connectionStarted = true;
    try {
      await stream.start({
        username,
        idToken: tokens.idToken,
        vin: context.link.externalVin,
        signal: over.signal,
        onSkipped: ({ unsupportedEntries, malformedEntries }) =>
          memory.skipped.add(
            { skippedMessages: 1, unsupportedEntries, malformedEntries },
            clock.now().getTime(),
            log
          ),
        onEnvelope: async (envelope) => {
          memory.attempt = 0;
          memory.skipped.add(envelope, clock.now().getTime(), log);
          const { receivedAt } = envelope;
          const measurements = envelope.measurements.flatMap((measurement) => {
            const value = normalizeMeasurement(measurement, receivedAt);
            return value ? [{ ...value }] : [];
          });
          const ingestion = await dependencies.telemetry.ingest({
            ownerId,
            vehicleId,
            connectionId,
            source: "bmw_mqtt",
            receivedAt,
            leaseOwner: lease.owner,
            leaseGeneration: lease.generation,
            measurements,
            sanitizedRaw: sanitizedTelemetryEnvelope(measurements)
          });
          const summaryAt = clock.now().getTime();
          if (shouldLogMqttIngestionSummary(ingestion, memory.lastIngestionSummaryAt, summaryAt)) {
            memory.lastIngestionSummaryAt = summaryAt;
            log("info", "mqtt_ingestion_summary", {
              measurementCount: measurements.length,
              inserted: ingestion.inserted,
              duplicates: ingestion.duplicates,
              conflicts: ingestion.conflicts
            });
          }
        },
        onError: failure.fail
      });
    } catch (error) {
      if (!(error instanceof BmwStreamRefusedError)) throw error;
      const errorCode = streamErrorCode(error);
      if (memory.refusedTokenVersion === null) {
        memory.refusedTokenVersion = tokens.authTokenVersion;
        throw error;
      }
      // Refused again with freshly refreshed tokens: only a new sign-in can help.
      await connections.requireReauthorization({
        ownerId,
        connectionId,
        errorCode,
        expectedStateVersion: tokens.authStateVersion,
        expectedTokenVersion: tokens.authTokenVersion,
        ...fence
      });
      return ended("finished", { errorCode });
    }
    failure.throwIfFailed();
    if (!(await connections.setStreamStatus({ ...held, status: "subscribed", errorCode: null })))
      throw new Error("connection_lease_lost");
    memory.refusedTokenVersion = null;
    connectedAt = clock.now().getTime();
    const gapMs = lease.lastStreamDisconnectedAt
      ? connectedAt - lease.lastStreamDisconnectedAt.getTime()
      : null;
    const interrupted = gapMs !== null && (!memory.previousEndPlanned || gapMs > PLANNED_GAP_MS);
    log("info", "mqtt_subscription_succeeded", { reconnected: gapMs !== null, interrupted });
    // A snapshot fills what the stream missed while it was down (ADR-030).
    if (interrupted)
      await connections.requestReconcile(ownerId, connectionId, vehicleId, clock.now(), {
        interrupted
      });

    void renewLease(dependencies, held, over.signal, failure.fail);
    renewal = renewTokens(dependencies, target, fence, tokens, over.signal);
    const ending = await Promise.race([
      failure.promise.then(() => null),
      renewal,
      aborted(over.signal).then(() => null)
    ]);
    if (over.signal.aborted) return ended("stopped");
    failure.throwIfFailed();
    if (ending instanceof Error) throw ending;
    return ended("planned");
  };

  let end: ConnectionEnd;
  try {
    end = await connection();
  } catch (error) {
    const errorCode = streamErrorCode(error);
    if (signal.aborted) end = ended("stopped");
    else if (needsNewSignIn(error)) end = ended("finished", { errorCode });
    else if (error instanceof TokenRefreshDeferredError)
      end = ended("deferred", { errorCode, retryAt: error.retryAt });
    else end = ended("failed", { errorCode });
    if (end.kind !== "stopped") log("error", "stream_session_failed", { errorCode });
  }
  signal.removeEventListener("abort", stop);
  over.abort();
  await stream.stop();
  // A refresh that BMW has answered must still be stored, which needs the lease.
  await renewal;
  // Before the lease goes: if this fails, the lease runs out first, which takes longer than 65 s.
  if (connectionStarted)
    await connections.recordStreamDisconnected({ ownerId, connectionId, at: clock.now() });
  await connections.releaseLease({
    ...held,
    streamStatus: end.kind === "stopped" || end.kind === "finished" ? "stopped" : "backoff",
    errorCode: end.errorCode
  });
  return end;
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

async function renewLease(
  { clock, connections }: StreamDependencies,
  held: { ownerId: string; connectionId: string; workerId: string; generation: number },
  over: AbortSignal,
  fail: (error: Error) => void
): Promise<void> {
  while (!over.aborted) {
    await clock.delay(LEASE_RENEWAL_MS, over);
    if (over.aborted) return;
    const renewed = await connections
      .renewLease({ ...held, now: clock.now(), durationMs: LEASE_MS })
      .catch(() => false);
    if (!renewed) return fail(new Error("connection_lease_lost"));
  }
}

/**
 * Waits until new tokens are stored; the stream keeps running meanwhile. With BMW's token endpoint
 * failing it tries again after each pause, until the tokens the stream runs on end. Resolves with
 * the error that ends the connection, or `null` for a planned reconnect.
 */
async function renewTokens(
  dependencies: StreamDependencies,
  target: PersonalTarget,
  fence: { streamFence: { leaseOwner: string; leaseGeneration: number } },
  current: BmwSessionTokens,
  over: AbortSignal
): Promise<Error | null> {
  const { clock } = dependencies;
  const expiresAt = current.idTokenExpiresAt.getTime();
  const firstTokenEnds = Math.min(expiresAt, current.accessTokenExpiresAt.getTime());
  const startedAt = clock.now().getTime();
  // Halfway for tokens that live only a few minutes, so they aren't renewed without a pause.
  let next = Math.max(firstTokenEnds - REFRESH_LEAD_MS, startedAt + (expiresAt - startedAt) / 2);
  for (;;) {
    await clock.delay(Math.max(0, Math.min(next, expiresAt) - clock.now().getTime()), over);
    if (over.aborted) return null;
    try {
      const renewed = await sessionTokens(dependencies, target, fence, {
        minimumValidityMs: MINIMUM_SESSION_MS
      });
      if (renewed.authTokenVersion !== current.authTokenVersion) return null;
      next = expiresAt;
    } catch (error) {
      if (!(error instanceof TokenRefreshDeferredError)) return error as Error;
      if (clock.now().getTime() >= expiresAt) return error;
      next = error.retryAt.getTime();
    }
  }
}
