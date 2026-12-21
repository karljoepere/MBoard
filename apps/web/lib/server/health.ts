/**
 * Milestone 12a: the unauthenticated health answer for the reverse proxy, the worker's
 * Healthchecks ping and Docker. It says only whether the database answers a trivial query as the
 * runtime role: no version, count or error ever leaves the server.
 */

export const HEALTH_TIMEOUT_MS = 3_000;

export type HealthAnswer = { status: 200 | 503; body: { status: "ok" | "unavailable" } };

export async function healthAnswer(
  query: () => Promise<unknown>,
  timeoutMs = HEALTH_TIMEOUT_MS
): Promise<HealthAnswer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      query(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("health_timeout")), timeoutMs);
      })
    ]);
    return { status: 200, body: { status: "ok" } };
  } catch {
    return { status: 503, body: { status: "unavailable" } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const HEALTH_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow"
} as const;
