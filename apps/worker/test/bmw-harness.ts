import { randomUUID } from "node:crypto";

import {
  PersonalBmwCarDataProvider,
  bmwAccountHash,
  encryptBmwTokens,
  encryptCredential,
  parseCredentialKeyring
} from "@mboard/integrations";

import type { StreamDependencies } from "../src/bmw-stream";
import { RefreshPauses, type PersonalTarget } from "../src/bmw-tokens";
import type { Clock } from "../src/clock";

/**
 * Synthetic pieces for the worker's BMW tests (M12f): a clock that jumps from one timer to the
 * next, a connection row in memory that follows the repository's rules, and BMW's token endpoint
 * as a stubbed transport. Nothing here opens a connection.
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const VIN = "WBADUMMY000000001";
export const ACCOUNT = "synthetic-account";
export const OWNER_HASH = "synthetic-owner-hash";
export const START = new Date("2026-12-27T06:00:00Z").getTime();
export const TOPIC = `${ACCOUNT}/${VIN}`;

export const keyring = parseCredentialKeyring(`1:${Buffer.alloc(32, 7).toString("base64")}`, 1);

export const target: PersonalTarget = {
  ownerId: randomUUID(),
  connectionId: randomUUID(),
  vehicleId: randomUUID()
};

export class SimulatedClock implements Clock {
  private time = START;
  private timers: Array<{ at: number; resolve: () => void }> = [];

  now = () => new Date(this.time);
  elapsed = () => this.time - START;
  pending = () => this.timers.length;

  delay = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const timer = {
        at: this.time + Math.max(0, ms),
        resolve: () => {
          signal.removeEventListener("abort", stop);
          this.timers = this.timers.filter((other) => other !== timer);
          resolve();
        }
      };
      const stop = () => timer.resolve();
      signal.addEventListener("abort", stop, { once: true });
      this.timers.push(timer);
    });

  /** Moves the time on when nothing is waiting for it. */
  skip = (ms: number) => {
    this.time += ms;
  };

  /** Lets sockets and promises finish without moving the simulated time. */
  async settle(busy: () => boolean = () => false): Promise<void> {
    for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    const deadline = Date.now() + 2_000;
    while (this.timers.length === 0 || busy()) {
      if (Date.now() > deadline) throw new Error("The simulation is stuck.");
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }

  /** Jumps from timer to timer until this much simulated time has passed since the start. */
  async runTo(elapsed: number, options: { busy?: () => boolean; over?: () => boolean } = {}) {
    for (;;) {
      if (options.over?.()) return;
      await this.settle(() => !options.over?.() && Boolean(options.busy?.())).catch((error) => {
        if (!options.over?.()) throw error;
      });
      if (options.over?.()) return;
      const next = this.timers.reduce<(typeof this.timers)[number] | null>(
        (first, timer) => (!first || timer.at < first.at ? timer : first),
        null
      );
      if (!next || next.at > START + elapsed) {
        this.time = Math.max(this.time, START + elapsed);
        return;
      }
      this.time = Math.max(this.time, next.at);
      next.resolve();
    }
  }
}

function idToken(expiresAt: number, serial: number): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ exp: Math.floor(expiresAt / 1_000), serial })}.synthetic`;
}

export type TokenAnswer = () => Response | Promise<Response>;

/** BMW's token endpoint: scripted answers first, then new tokens valid for an hour. */
export class TokenEndpoint {
  answers: TokenAnswer[] = [];
  /** Answers every request until it is cleared. */
  always: TokenAnswer | null = null;
  requests: Array<{ at: number; refreshToken: string | null }> = [];
  private serial = 0;

  constructor(private readonly clock: SimulatedClock) {}

  tokens(overrides: Record<string, unknown> = {}): Response {
    this.serial += 1;
    return Response.json({
      access_token: `access-${this.serial}`,
      id_token: idToken(this.clock.now().getTime() + HOUR, this.serial),
      refresh_token: `refresh-${this.serial}`,
      expires_in: 3_600,
      gcid: ACCOUNT,
      scope: "synthetic",
      ...overrides
    });
  }

  transport = async (_url: string, init: RequestInit): Promise<Response> => {
    this.requests.push({
      at: this.clock.elapsed(),
      refreshToken: (init.body as URLSearchParams).get("refresh_token")
    });
    return (this.always ?? this.answers.shift() ?? (() => this.tokens()))();
  };
}

type Row =
  Awaited<ReturnType<StreamDependencies["connections"]["getWorkerContext"]>> extends infer Context
    ? NonNullable<Context> extends { connection: infer Connection }
      ? Connection
      : never
    : never;

/** One connection row that follows `BmwConnectionRepository`'s rules for the calls in use. */
export class MemoryConnections {
  readonly history: string[] = [];
  readonly reconciles: Array<{ at: number; interrupted: boolean }> = [];
  readonly disconnects: number[] = [];
  row: Row;

  constructor(
    private readonly clock: SimulatedClock,
    validForMs = HOUR
  ) {
    const context = { ownerId: target.ownerId, connectionId: target.connectionId };
    const expiresAt = new Date(clock.now().getTime() + validForMs);
    this.row = {
      id: target.connectionId,
      ownerId: target.ownerId,
      providerMode: "personal",
      status: "ready",
      liveEnabled: true,
      personalOwnerHash: OWNER_HASH,
      stateVersion: 1,
      tokenVersion: 1,
      leaseGeneration: 0,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastStreamDisconnectedAt: null,
      tokenRefreshFailingSince: null,
      lastErrorCode: null,
      streamStatus: "stopped",
      externalAccountHash: bmwAccountHash(ACCOUNT),
      encryptedStreamingUsername: encryptCredential(
        ACCOUNT,
        { ...context, kind: "streaming_username" },
        keyring
      ),
      ...encryptBmwTokens(
        {
          accessToken: "access-0",
          idToken: idToken(expiresAt.getTime(), 0),
          refreshToken: "refresh-0",
          accessTokenExpiresAt: expiresAt,
          idTokenExpiresAt: expiresAt,
          refreshTokenExpiresAt: new Date(clock.now().getTime() + 14 * 24 * HOUR),
          refreshTokenReplaced: true,
          gcid: ACCOUNT,
          scope: "synthetic"
        },
        context,
        keyring
      )
    } as unknown as Row;
  }

  private holds(fence: { leaseOwner: string; leaseGeneration: number }): boolean {
    return (
      this.row.status === "ready" &&
      this.row.leaseOwner === fence.leaseOwner &&
      this.row.leaseGeneration === fence.leaseGeneration &&
      this.row.leaseExpiresAt! > this.clock.now()
    );
  }

  repository = {
    acquireLease: async (input: {
      workerId: string;
      now: Date;
      durationMs: number;
      minimumGapMs?: number;
      workerStartedAt?: Date;
    }) => {
      const { row } = this;
      const last =
        row.lastStreamDisconnectedAt ??
        (row.leaseGeneration > 0 ? (input.workerStartedAt ?? null) : null);
      if (
        row.status !== "ready" ||
        (row.leaseExpiresAt && row.leaseExpiresAt > input.now) ||
        (last && input.now.getTime() - last.getTime() < input.minimumGapMs!)
      )
        return null;
      row.leaseGeneration += 1;
      row.leaseOwner = input.workerId;
      row.leaseExpiresAt = new Date(input.now.getTime() + input.durationMs);
      return {
        generation: row.leaseGeneration,
        expiresAt: row.leaseExpiresAt,
        lastStreamDisconnectedAt: row.lastStreamDisconnectedAt
      };
    },
    renewLease: async (input: {
      workerId: string;
      generation: number;
      now: Date;
      durationMs: number;
    }) => {
      if (!this.holds({ leaseOwner: input.workerId, leaseGeneration: input.generation }))
        return false;
      this.row.leaseExpiresAt = new Date(input.now.getTime() + input.durationMs);
      return true;
    },
    releaseLease: async (input: {
      workerId: string;
      generation: number;
      streamStatus?: "stopped" | "backoff";
      errorCode?: string | null;
    }) => {
      if (this.row.leaseOwner !== input.workerId) return false;
      this.row.leaseOwner = null;
      this.row.leaseExpiresAt = null;
      this.row.streamStatus = input.streamStatus ?? "stopped";
      if (input.errorCode !== undefined) this.row.lastErrorCode = input.errorCode;
      this.history.push(`${this.row.streamStatus}:${input.errorCode ?? "-"}`);
      return true;
    },
    setStreamStatus: async (input: {
      workerId: string;
      generation: number;
      status: Row["streamStatus"];
      errorCode?: string | null;
    }) => {
      if (this.row.leaseOwner !== input.workerId) return false;
      this.row.streamStatus = input.status;
      if (input.errorCode !== undefined) this.row.lastErrorCode = input.errorCode;
      this.history.push(input.status);
      return true;
    },
    recordStreamDisconnected: async ({ at }: { at: Date }) => {
      this.row.lastStreamDisconnectedAt = at;
      this.disconnects.push(at.getTime() - START);
    },
    getWorkerContext: async () =>
      this.row.status === "ready"
        ? { connection: { ...this.row }, link: { externalVin: VIN, containerId: "synthetic" } }
        : null,
    requestReconcile: async (
      _owner: string,
      _connection: string,
      _vehicle: string,
      now: Date,
      options: { interrupted?: boolean }
    ) => {
      this.reconciles.push({
        at: now.getTime() - START,
        interrupted: options.interrupted === true
      });
      return true;
    },
    withSerializedRefresh: async (input: {
      streamFence?: { leaseOwner: string; leaseGeneration: number };
      refresh: (row: Row) => Promise<{ value: unknown; write?: boolean }>;
    }) => {
      const held = () => !input.streamFence || this.holds(input.streamFence);
      if (!held()) throw new Error("refresh_fence_lost");
      const { value, write, ...stored } = await input.refresh({ ...this.row });
      if (!held()) throw new Error("refresh_fence_lost");
      if (write !== false)
        Object.assign(this.row, stored, {
          tokenVersion: this.row.tokenVersion + 1,
          tokenRefreshFailingSince: null
        });
      return value;
    },
    requireReauthorization: async (input: { errorCode: string; expectedTokenVersion: number }) => {
      if (this.row.tokenVersion !== input.expectedTokenVersion || this.row.status !== "ready")
        return false;
      Object.assign(this.row, {
        status: "reauthorization_required",
        lastErrorCode: input.errorCode,
        leaseOwner: null,
        leaseExpiresAt: null
      });
      return true;
    },
    recordRefreshFailure: async ({ at }: { at: Date }) => {
      this.row.tokenRefreshFailingSince ??= at;
    }
  };
}

export type LogLine = { event: string; at: number } & Record<string, unknown>;

export function createHarness(
  options: { clock?: SimulatedClock; connections?: MemoryConnections; validForMs?: number } = {}
) {
  const clock = options.clock ?? new SimulatedClock();
  const connections = options.connections ?? new MemoryConnections(clock, options.validForMs);
  const endpoint = new TokenEndpoint(clock);
  const lines: LogLine[] = [];
  const ingested: Array<{ at: number; descriptors: string[] }> = [];
  const dependencies: Omit<StreamDependencies, "createStream"> = {
    connections: connections.repository as unknown as StreamDependencies["connections"],
    keyring,
    provider: new PersonalBmwCarDataProvider("synthetic-client", endpoint.transport),
    pauses: new RefreshPauses(),
    clock,
    log: (_level, event, details = {}) =>
      void lines.push({ ...details, event, at: clock.elapsed() }),
    telemetry: {
      ingest: async ({ measurements }) => {
        ingested.push({
          at: clock.elapsed(),
          descriptors: measurements.map(({ descriptor }) => descriptor)
        });
        return { inserted: measurements.length, duplicates: 0, conflicts: 0 };
      }
    },
    ownerGateHash: OWNER_HASH,
    processId: "synthetic-worker",
    startedAt: clock.now()
  };
  return { clock, connections, endpoint, lines, ingested, dependencies };
}
