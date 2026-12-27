import { describe, expect, it } from "vitest";

import {
  ACCOUNT,
  HOUR,
  MINUTE,
  createHarness,
  target,
  type TokenAnswer
} from "../test/bmw-harness";
import { RefreshPauses, TokenRefreshDeferredError, sessionTokens } from "./bmw-tokens";

/** The tokens are good for two minutes at first, so the first call has to renew them. */
async function setUp() {
  const harness = createHarness({ validForMs: 2 * MINUTE });
  const lease = await harness.connections.repository.acquireLease({
    workerId: "synthetic-lease",
    now: harness.clock.now(),
    durationMs: 40 * 24 * HOUR
  });
  const renew = (options: { fallbackValidityMs?: number; refusedTokenVersion?: number } = {}) =>
    sessionTokens(
      harness.dependencies,
      target,
      { streamFence: { leaseOwner: "synthetic-lease", leaseGeneration: lease!.generation } },
      { minimumValidityMs: 5 * MINUTE, ...options }
    );
  const failure = async () => {
    const error = await renew().catch((caught: unknown) => caught);
    if (!(error instanceof TokenRefreshDeferredError)) throw error;
    return Math.round((error.retryAt.getTime() - harness.clock.now().getTime()) / 1_000);
  };
  const wait = harness.clock.skip;
  return { ...harness, renew, failure, wait };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe("a token refresh that fails without a refusal", () => {
  const failures: Array<[string, TokenAnswer, number]> = [
    [
      "a DNS error",
      () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("lookup"), { code: "ENOTFOUND" })
        });
      },
      60
    ],
    [
      "a timeout",
      () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
      60
    ],
    ["429 without Retry-After", () => json(429, { error: "slow" }), 60],
    ["429 with Retry-After", () => json(429, {}, { "retry-after": "1800" }), 1_800],
    ["429 with an absurd Retry-After", () => json(429, {}, { "retry-after": "9999999" }), 86_400],
    ["503", () => new Response("<html>down</html>", { status: 503 }), 60],
    ["503 with Retry-After", () => json(503, {}, { "retry-after": "600" }), 600],
    ["malformed JSON", () => new Response("{not json", { status: 200 }), 60],
    ["an incomplete answer", () => json(200, { access_token: "only" }), 60],
    [
      "an answer that breaks off",
      () =>
        new Response(
          new ReadableStream({ start: (controller) => controller.error(new Error("reset")) })
        ),
      60
    ]
  ];

  it.each(failures)(
    "keeps the tokens and asks for no sign-in: %s",
    async (_name, answer, pause) => {
      const { connections, endpoint, failure, renew, clock, wait, lines } = await setUp();
      const before = { ...connections.row };
      endpoint.answers = [answer];
      expect(await failure()).toBe(pause);
      expect(connections.row).toMatchObject({
        status: "ready",
        tokenVersion: 1,
        encryptedRefreshToken: before.encryptedRefreshToken,
        tokenRefreshFailingSince: clock.now()
      });
      expect(JSON.stringify(lines)).not.toMatch(/refresh-0|access-0|synthetic-account/);

      // During the pause BMW isn't asked again; afterwards the same refresh token works.
      await expect(renew()).rejects.toBeInstanceOf(TokenRefreshDeferredError);
      expect(endpoint.requests).toHaveLength(1);
      wait(pause * 1_000);
      await expect(renew()).resolves.toMatchObject({
        accessToken: "access-1",
        authTokenVersion: 2
      });
      expect(endpoint.requests.map(({ refreshToken }) => refreshToken)).toEqual([
        "refresh-0",
        "refresh-0"
      ]);
      expect(connections.row).toMatchObject({
        status: "ready",
        tokenVersion: 2,
        tokenRefreshFailingSince: null
      });
    }
  );

  it("waits 1, 2, 5, 10 and then 15 minutes, and remembers since when it fails", async () => {
    const { connections, endpoint, failure, wait } = await setUp();
    const since = connections.row.tokenRefreshFailingSince;
    expect(since).toBeNull();
    endpoint.always = () => json(503, {});
    const pauses: number[] = [];
    let first: Date | null = null;
    for (let turn = 0; turn < 7; turn += 1) {
      pauses.push(await failure());
      first ??= connections.row.tokenRefreshFailingSince;
      wait(pauses.at(-1)! * 1_000);
    }
    expect(pauses).toEqual([60, 120, 300, 600, 900, 900, 900]);
    expect(connections.row.tokenRefreshFailingSince).toEqual(first);
    expect(connections.row.status).toBe("ready");
  });

  it("uses the stored tokens as long as they are good when the caller allows it", async () => {
    const { endpoint, renew, wait } = await setUp();
    endpoint.always = () => json(503, {});
    await expect(renew({ fallbackValidityMs: MINUTE })).resolves.toMatchObject({
      accessToken: "access-0",
      authTokenVersion: 1
    });
    // Not when BMW has just refused exactly these.
    await expect(
      renew({ fallbackValidityMs: MINUTE, refusedTokenVersion: 1 })
    ).rejects.toBeInstanceOf(TokenRefreshDeferredError);
    wait(MINUTE + 1);
    await expect(renew({ fallbackValidityMs: MINUTE })).rejects.toBeInstanceOf(
      TokenRefreshDeferredError
    );
  });

  it("treats another refresh in progress as a short pause, not as a failure", async () => {
    const { connections, dependencies, clock } = await setUp();
    const busy = await sessionTokens(
      {
        ...dependencies,
        connections: {
          ...dependencies.connections,
          withSerializedRefresh: () => Promise.reject(new Error("refresh_operation_busy"))
        }
      },
      target,
      { syncFence: { runId: "synthetic", claimToken: "synthetic" } },
      { minimumValidityMs: 5 * MINUTE }
    ).catch((error: unknown) => error);
    expect(busy).toMatchObject({
      code: "refresh_operation_busy",
      retryAt: new Date(clock.now().getTime() + MINUTE)
    });
    expect(connections.row.tokenRefreshFailingSince).toBeNull();
  });
});

describe("a refusal by BMW", () => {
  const refusals: Array<[string, TokenAnswer, string]> = [
    ["400 invalid_grant", () => json(400, { error: "invalid_grant" }), "invalid_grant"],
    ["400 with another body", () => new Response("no", { status: 400 }), "invalid_grant"],
    ["401", () => json(401, {}), "invalid_grant"],
    ["403 invalid_grant", () => json(403, { error: "invalid_grant" }), "invalid_grant"]
  ];

  it.each(refusals)("asks for a new sign-in: %s", async (_name, answer, code) => {
    const { connections, endpoint, renew } = await setUp();
    endpoint.answers = [answer];
    await expect(renew()).rejects.toMatchObject({ code });
    expect(connections.row).toMatchObject({
      status: "reauthorization_required",
      lastErrorCode: code
    });
  });

  it("asks for a new sign-in when the tokens belong to another BMW account", async () => {
    const { connections, endpoint, renew } = await setUp();
    endpoint.answers = [() => endpoint.tokens({ gcid: `${ACCOUNT}-other` })];
    await expect(renew()).rejects.toMatchObject({ code: "account_mismatch" });
    expect(connections.row).toMatchObject({
      status: "reauthorization_required",
      lastErrorCode: "account_mismatch",
      tokenVersion: 1
    });
  });

  it("ends the same way when BMW had used the token up in a request whose answer was lost", async () => {
    const { connections, endpoint, failure, renew, wait } = await setUp();
    endpoint.answers = [
      () => {
        throw new TypeError("socket hang up");
      },
      () => json(400, { error: "invalid_grant" })
    ];
    wait((await failure()) * 1_000);
    await expect(renew()).rejects.toMatchObject({ code: "invalid_grant" });
    expect(connections.row.status).toBe("reauthorization_required");
  });
});

describe("the pause between refreshes", () => {
  it("ends when the connection got other tokens", () => {
    const pauses = new RefreshPauses();
    const now = new Date();
    const versions = { stateVersion: 1, tokenVersion: 1 };
    const retryAt = pauses.failed("connection", versions, now, 86_400);
    expect(pauses.pausedUntil("connection", versions, now)).toEqual(retryAt);
    expect(pauses.pausedUntil("other", versions, now)).toBeNull();
    expect(pauses.pausedUntil("connection", { stateVersion: 2, tokenVersion: 2 }, now)).toBeNull();
  });
});
