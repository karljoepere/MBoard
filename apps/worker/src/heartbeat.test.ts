import { describe, expect, it, vi } from "vitest";

import { heartbeatTick, sendHealthcheckPing, startHeartbeat, webHealthCheck } from "./heartbeat";

function dependencies(overrides: Partial<Parameters<typeof heartbeatTick>[0]> = {}) {
  return {
    isLoopHealthy: () => true,
    recordHeartbeat: vi.fn(async () => undefined),
    log: vi.fn(),
    ...overrides
  };
}

describe("worker heartbeat", () => {
  it("records without any outbound request when no Healthchecks URL is configured", async () => {
    const deps = dependencies();
    expect(await heartbeatTick(deps)).toBe("recorded");
    expect(deps.recordHeartbeat).toHaveBeenCalledTimes(1);
  });

  it("records nothing and pings nothing while the loop is unhealthy", async () => {
    const send = vi.fn(async () => undefined);
    const deps = dependencies({
      isLoopHealthy: () => false,
      ping: { webHealthy: async () => true, send }
    });
    expect(await heartbeatTick(deps)).toBe("loop_unhealthy");
    expect(deps.recordHeartbeat).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("pings only when the record succeeded and the web answers", async () => {
    const send = vi.fn(async () => undefined);
    expect(
      await heartbeatTick(dependencies({ ping: { webHealthy: async () => true, send } }))
    ).toBe("recorded_and_pinged");
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      await heartbeatTick(dependencies({ ping: { webHealthy: async () => false, send } }))
    ).toBe("web_unhealthy");
    expect(
      await heartbeatTick(
        dependencies({
          ping: {
            webHealthy: async () => {
              throw new Error("synthetic");
            },
            send
          }
        })
      )
    ).toBe("web_unhealthy");
    expect(
      await heartbeatTick(
        dependencies({
          recordHeartbeat: vi.fn(async () => {
            throw new Error("synthetic database failure");
          }),
          ping: { webHealthy: async () => true, send }
        })
      )
    ).toBe("record_failed");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("logs bounded codes only, never an error message", async () => {
    const log = vi.fn();
    await heartbeatTick(
      dependencies({
        log,
        recordHeartbeat: async () => {
          throw new Error("password=synthetic-secret");
        }
      })
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-secret");
    expect(log).toHaveBeenCalledWith("error", "heartbeat_failed", {
      errorCode: "heartbeat_record_failed"
    });
  });

  it("checks the web's health body and status", async () => {
    const answer = (status: number, body: unknown) =>
      vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await webHealthCheck("http://web:3000/api/health", answer(200, { status: "ok" }))).toBe(
      true
    );
    expect(
      await webHealthCheck("http://web:3000/api/health", answer(503, { status: "unavailable" }))
    ).toBe(false);
    expect(await webHealthCheck("http://web:3000/api/health", answer(200, { status: "no" }))).toBe(
      false
    );
  });

  it("treats a non-2xx Healthchecks answer as a failed ping", async () => {
    const fetcher = vi.fn(async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    await expect(
      sendHealthcheckPing("https://hc-ping.example.invalid/synthetic", fetcher)
    ).rejects.toThrow("healthcheck_ping_rejected");
  });

  it("ticks at once, then per interval, and stops on abort", async () => {
    vi.useFakeTimers();
    try {
      const deps = dependencies();
      const abort = new AbortController();
      const done = startHeartbeat(deps, abort.signal, 60_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(deps.recordHeartbeat).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(deps.recordHeartbeat).toHaveBeenCalledTimes(2);
      abort.abort();
      await done;
      await vi.advanceTimersByTimeAsync(180_000);
      expect(deps.recordHeartbeat).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
