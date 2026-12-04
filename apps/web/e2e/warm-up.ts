import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * `next dev` compiles each route on its first request. Measured on the M6 suite, the first
 * request to an API route spent 2–3.5 s compiling, and a test that waited the default 5 s for a
 * dialog to close after its first save timed out. The E2E global setup therefore requests every
 * application route once before any test starts, so the tests measure the application instead
 * of the compiler.
 *
 * Every request is an anonymous GET: dashboard pages redirect to the sign-in page, API routes
 * answer 401, 404 or 405, and nothing is read or written. Dynamic segments get a placeholder
 * UUID. The BMW device-authorization routes are skipped on principle; the suite uses only the
 * deterministic mock connection.
 */
const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";
const SKIPPED = [/^\/api\/v1\/bmw\/authorize(\/|$)/];
const CONCURRENCY = 4;
const REQUEST_TIMEOUT = 120_000;

/** Maps the App Router files below `appDirectory` to one request path per page or route. */
export function warmUpPaths(appDirectory: string): string[] {
  const paths: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.name === "page.tsx" || entry.name === "route.ts") {
        const segments = relative(appDirectory, directory)
          .split(sep)
          .filter((segment) => segment && !/^\(.+\)$/.test(segment))
          .map((segment) =>
            segment.startsWith("[...")
              ? "get-session"
              : segment.startsWith("[")
                ? PLACEHOLDER_ID
                : segment
          );
        const url = `/${segments.join("/")}`;
        if (!SKIPPED.some((pattern) => pattern.test(url))) paths.push(url);
      }
    }
  };
  visit(appDirectory);
  return paths.sort();
}

/** Requests every path once (a few at a time) and reports how long the warm-up took. */
export async function warmUpRoutes(baseUrl: string, appDirectory: string): Promise<void> {
  const paths = warmUpPaths(appDirectory);
  const started = performance.now();
  const queue = [...paths];
  const serverErrors: string[] = [];
  const worker = async () => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const response = await fetch(new URL(path, baseUrl), {
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
      });
      await response.arrayBuffer();
      if (response.status >= 500) serverErrors.push(`${response.status} ${path}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`E2E warm-up: requested ${paths.length} routes in ${seconds} s.`);
  // The warm-up asserts nothing, but an anonymous GET should never fail on the server.
  if (serverErrors.length > 0)
    console.warn(`E2E warm-up: server errors for ${serverErrors.join(", ")}.`);
}
