import type { BmwConnectionRepository } from "@mboard/db";
import {
  BmwProviderError,
  CredentialUnreadableError,
  keepStoredTokens,
  needsNewSignIn,
  readStoredTokens,
  renewStoredTokens,
  tokensValidFor,
  type BmwSessionTokens,
  type CredentialKeyring,
  type PersonalBmwCarDataProvider
} from "@mboard/integrations";

import type { Clock } from "./clock";
import type { WorkerLog } from "./log";

/**
 * Milestone 12f (ADR-030): renewing BMW tokens. A new sign-in is asked for only when BMW refuses
 * the refresh token or answers for another account. After any other failure (no connection, a
 * timeout, 429, 5xx, an unreadable answer) the stored tokens stay and the next try waits, longer
 * each time.
 */

export type PersonalTarget = { ownerId: string; connectionId: string; vehicleId: string };

export type RefreshFence =
  | { streamFence: { leaseOwner: string; leaseGeneration: number } }
  | { syncFence: { runId: string; claimToken: string } };

const REFRESH_PAUSES_MS = [1, 2, 5, 10, 15].map((minutes) => minutes * 60_000);
/** Another refresh of the same connection is running: look again after this. */
const REFRESH_COLLISION_PAUSE_MS = 60_000;

/** The refresh didn't happen or didn't work, and is tried again later. Not a refusal by BMW. */
export class TokenRefreshDeferredError extends Error {
  constructor(
    readonly code: "token_refresh_failing" | "refresh_operation_busy",
    readonly retryAt: Date
  ) {
    super(code);
    this.name = "TokenRefreshDeferredError";
  }
}

type Versions = { stateVersion: number; tokenVersion: number };

/**
 * The pause after failed refreshes, per connection and shared by its stream and its syncs. Only in
 * memory: a restarted worker tries once at once. New tokens (a changed version) end the pause.
 */
export class RefreshPauses {
  private readonly pauses = new Map<string, Versions & { failures: number; retryAt: Date }>();

  private current(connectionId: string, versions: Versions) {
    const pause = this.pauses.get(connectionId);
    if (!pause) return null;
    if (
      pause.stateVersion === versions.stateVersion &&
      pause.tokenVersion === versions.tokenVersion
    )
      return pause;
    this.pauses.delete(connectionId);
    return null;
  }

  /** When the next refresh may be tried; `null` when it may be now. */
  pausedUntil(connectionId: string, versions: Versions, now: Date): Date | null {
    const pause = this.current(connectionId, versions);
    return pause && pause.retryAt > now ? pause.retryAt : null;
  }

  failed(connectionId: string, versions: Versions, now: Date, retryAfterSeconds?: number): Date {
    const failures = (this.current(connectionId, versions)?.failures ?? 0) + 1;
    const pauseMs = Math.max(
      REFRESH_PAUSES_MS[Math.min(failures, REFRESH_PAUSES_MS.length) - 1]!,
      (retryAfterSeconds ?? 0) * 1_000
    );
    const retryAt = new Date(now.getTime() + pauseMs);
    this.pauses.set(connectionId, {
      stateVersion: versions.stateVersion,
      tokenVersion: versions.tokenVersion,
      failures,
      retryAt
    });
    return retryAt;
  }

  succeeded(connectionId: string): void {
    this.pauses.delete(connectionId);
  }
}

export type TokenDependencies = {
  connections: Pick<
    BmwConnectionRepository,
    "withSerializedRefresh" | "requireReauthorization" | "recordRefreshFailure"
  >;
  keyring: CredentialKeyring;
  provider: Pick<PersonalBmwCarDataProvider, "refreshTokens">;
  pauses: RefreshPauses;
  clock: Clock;
  log: WorkerLog;
};

/** What a failed refresh leaves unchanged and says nothing about BMW's view of the token. */
const LOCAL_REFRESH_ERRORS = new Set([
  "refresh_fence_lost",
  "refresh_scope_unavailable",
  "refresh_token_unavailable"
]);

export async function sessionTokens(
  dependencies: TokenDependencies,
  target: PersonalTarget,
  fence: RefreshFence,
  options: {
    /** Renews tokens that expire sooner than this. */
    minimumValidityMs: number;
    /** While a refresh is failing, stored tokens are still used if they are good this long. */
    fallbackValidityMs?: number;
    /** BMW refused a login with the tokens of this version: renew them whatever their age. */
    refusedTokenVersion?: number;
  }
): Promise<BmwSessionTokens> {
  const { connections, clock, keyring, pauses } = dependencies;
  const { ownerId, connectionId } = target;
  const context = { ownerId, connectionId };
  let requested = false;
  let versions: Versions | null = null;
  let stored: BmwSessionTokens | null = null;

  const deferred = (error: TokenRefreshDeferredError): BmwSessionTokens => {
    if (
      stored &&
      options.fallbackValidityMs !== undefined &&
      stored.authTokenVersion !== options.refusedTokenVersion &&
      tokensValidFor(stored, clock.now(), options.fallbackValidityMs)
    )
      return stored;
    throw error;
  };

  try {
    const tokens = await connections.withSerializedRefresh({
      ownerId,
      connectionId,
      now: clock.now(),
      ...fence,
      refresh: async (current) => {
        versions = { stateVersion: current.stateVersion, tokenVersion: current.tokenVersion };
        stored = readStoredTokens(current, context, keyring);
        if (
          stored &&
          current.tokenVersion !== options.refusedTokenVersion &&
          tokensValidFor(stored, clock.now(), options.minimumValidityMs)
        )
          return keepStoredTokens(current, stored);
        const pausedUntil = pauses.pausedUntil(connectionId, versions, clock.now());
        if (pausedUntil) throw new TokenRefreshDeferredError("token_refresh_failing", pausedUntil);
        return renewStoredTokens({
          stored: current,
          context,
          keyring,
          refreshTokens: (...input) => dependencies.provider.refreshTokens(...input),
          now: clock.now(),
          onRequested: () => {
            requested = true;
          }
        });
      }
    });
    if (requested) {
      pauses.succeeded(connectionId);
      dependencies.log("info", "token_refresh_persisted", {
        tokenVersion: tokens.authTokenVersion
      });
    }
    return tokens;
  } catch (error) {
    if (error instanceof TokenRefreshDeferredError) return deferred(error);
    if (error instanceof Error && error.message === "refresh_operation_busy")
      return deferred(
        new TokenRefreshDeferredError(
          "refresh_operation_busy",
          new Date(clock.now().getTime() + REFRESH_COLLISION_PAUSE_MS)
        )
      );
    const at: Versions | null = versions;
    if (!at) throw error;
    const { stateVersion, tokenVersion } = at as Versions;
    if (needsNewSignIn(error)) {
      await connections.requireReauthorization({
        ownerId,
        connectionId,
        errorCode: error.code,
        expectedStateVersion: stateVersion,
        expectedTokenVersion: tokenVersion,
        ...fence
      });
      throw error;
    }
    if (
      !requested ||
      error instanceof CredentialUnreadableError ||
      (error instanceof Error && LOCAL_REFRESH_ERRORS.has(error.message))
    )
      throw error;
    // Any other failure says nothing about the token: keep it and try again later. If BMW did use
    // it up in a request whose answer was lost, the next try is refused and ends above.
    const now = clock.now();
    const retryAt = pauses.failed(
      connectionId,
      { stateVersion, tokenVersion },
      now,
      error instanceof BmwProviderError ? error.retryAfterSeconds : undefined
    );
    await connections.recordRefreshFailure({
      ownerId,
      connectionId,
      expectedStateVersion: stateVersion,
      expectedTokenVersion: tokenVersion,
      at: now
    });
    dependencies.log("error", "token_refresh_failed", {
      errorCode: error instanceof BmwProviderError ? error.code : "refresh_not_stored",
      retryInSeconds: Math.round((retryAt.getTime() - now.getTime()) / 1_000)
    });
    return deferred(new TokenRefreshDeferredError("token_refresh_failing", retryAt));
  }
}
