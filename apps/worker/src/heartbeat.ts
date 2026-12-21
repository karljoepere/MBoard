/**
 * Milestone 12a: the worker's heartbeat. Every minute, while the worker's own loop is healthy, it
 * records its row in `operations_status` (Administration → Health) and, when a Healthchecks URL
 * is configured, pings it — but only if the web's internal `/api/health` also answers, so one
 * external dead-man check covers both "worker alive" and "site up". Without a URL (development,
 * tests, CI) no outbound request is made.
 */

export const HEARTBEAT_INTERVAL_MS = 60_000;
/** The loop counts as healthy if it finished an iteration this recently. */
export const LOOP_HEALTHY_WITHIN_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export type HeartbeatOutcome =
  | "recorded"
  | "recorded_and_pinged"
  | "loop_unhealthy"
  | "record_failed"
  | "web_unhealthy"
  | "ping_failed";

export type HeartbeatDependencies = {
  isLoopHealthy: () => boolean;
  recordHeartbeat: () => Promise<void>;
  /** Both present or both absent: the ping needs the web check. */
  ping?: { webHealthy: () => Promise<boolean>; send: () => Promise<void> };
  log: (level: "info" | "error", event: string, details?: Record<string, unknown>) => void;
};

export async function heartbeatTick(
  dependencies: HeartbeatDependencies
): Promise<HeartbeatOutcome> {
  if (!dependencies.isLoopHealthy()) {
    dependencies.log("error", "heartbeat_skipped", { errorCode: "loop_unhealthy" });
    return "loop_unhealthy";
  }
  try {
    await dependencies.recordHeartbeat();
  } catch {
    dependencies.log("error", "heartbeat_failed", { errorCode: "heartbeat_record_failed" });
    return "record_failed";
  }
  if (!dependencies.ping) return "recorded";
  let webHealthy = false;
  try {
    webHealthy = await dependencies.ping.webHealthy();
  } catch {
    webHealthy = false;
  }
  if (!webHealthy) {
    dependencies.log("error", "healthcheck_ping_skipped", { errorCode: "web_unhealthy" });
    return "web_unhealthy";
  }
  try {
    await dependencies.ping.send();
    return "recorded_and_pinged";
  } catch {
    dependencies.log("error", "healthcheck_ping_failed", { errorCode: "ping_failed" });
    return "ping_failed";
  }
}

/** `true` when the web's health route answers `200 {"status":"ok"}` in time. */
export async function webHealthCheck(url: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  const response = await fetcher(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (response.status !== 200) return false;
  const body = (await response.json().catch(() => null)) as { status?: unknown } | null;
  return body?.status === "ok";
}

/** A Healthchecks.io ping: a GET to the check's own URL. The answer's body is ignored. */
export async function sendHealthcheckPing(
  url: string,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const response = await fetcher(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) throw new Error("healthcheck_ping_rejected");
}

/**
 * Runs a tick at once and then every interval until the signal aborts. Ticks never overlap and
 * never throw.
 */
export function startHeartbeat(
  dependencies: HeartbeatDependencies,
  signal: AbortSignal,
  intervalMs = HEARTBEAT_INTERVAL_MS
): Promise<void> {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (timer) clearTimeout(timer);
      resolve();
    };
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", stop, { once: true });
    const run = async () => {
      await heartbeatTick(dependencies);
      if (!signal.aborted) timer = setTimeout(() => void run(), intervalMs);
    };
    void run();
  });
}
