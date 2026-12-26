import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { expect, test } from "@playwright/test";

import { signIn } from "./helpers";

/**
 * M12c performance baseline (docs/TESTING.md). Runs only with MBOARD_PERF=1, against the
 * production build and the synthetic dataset of `e2e/perf-seed.ts` (about ten times the owner's
 * history). It measures the server's full response time (request sent until the body has been
 * read) for every app page and the heaviest API reads, 20 requests each after two warm-ups, and
 * writes the medians and 95th percentiles to `test-results/performance.json`.
 */
test.skip(process.env.MBOARD_PERF !== "1", "Performance baseline runs only with MBOARD_PERF=1.");
test.describe.configure({ mode: "serial" });

const REQUESTS = 20;
const WARM_UPS = 2;

function percentile(sorted: number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? Number.NaN;
}

test("server response times with the synthetic 10× dataset", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Measured once, from the desktop project.");
  test.setTimeout(15 * 60_000);
  await signIn(page, "e2e-perf-owner@example.invalid");
  const request = page.context().request;
  const vehicles = (await (await request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string }>;
  };
  const vehicleId = vehicles.data[0]?.id;
  expect(vehicleId).toBeTruthy();
  const api = `/api/v1/vehicles/${vehicleId}`;

  const targets = [
    "/",
    "/maintenance",
    "/history",
    "/wheels-tires",
    "/fuel-consumption",
    "/statistics-expenses",
    "/statistics-expenses?year=2020",
    "/modifications",
    "/factory-specification",
    "/gallery",
    "/settings",
    "/settings/garage",
    "/settings/bmw",
    "/settings/data",
    "/settings/help",
    `${api}/history`,
    `${api}/expenses`,
    `${api}/fuel`,
    `${api}/telemetry`,
    `${api}/odometer-readings`,
    `${api}/service-events`,
    `${api}/action-items`,
    `${api}/gallery`,
    `${api}/gallery/photos`,
    "/api/v1/export"
  ];

  const results: Array<{
    target: string;
    status: number;
    bytes: number;
    gzipBytes: number;
    encoding: string;
    medianMs: number;
    p95Ms: number;
  }> = [];
  for (const target of targets) {
    const times: number[] = [];
    let status = 0;
    let bytes = 0;
    let gzipBytes = 0;
    let encoding = "none";
    for (let index = 0; index < WARM_UPS + REQUESTS; index += 1) {
      const started = performance.now();
      const response = await request.get(target, { maxRedirects: 0 });
      const body = await response.body();
      const elapsed = performance.now() - started;
      status = response.status();
      bytes = body.byteLength;
      if (index === 0) {
        gzipBytes = gzipSync(body).byteLength;
        // What the server itself sends (Playwright asks for gzip, deflate and br).
        encoding = response.headers()["content-encoding"] ?? "none";
      }
      if (index >= WARM_UPS) times.push(elapsed);
      // The export allows one download at a time per owner; let the slot close.
      if (target === "/api/v1/export") await page.waitForTimeout(100);
    }
    times.sort((a, b) => a - b);
    results.push({
      target: target.replace(vehicleId ?? "", ":vehicleId"),
      status,
      bytes,
      gzipBytes,
      encoding,
      medianMs: Math.round(percentile(times, 50)),
      p95Ms: Math.round(percentile(times, 95))
    });
  }
  console.table(results);
  await writeFile(
    join(testInfo.project.outputDir, "performance.json"),
    `${JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2)}\n`
  );
  for (const result of results) expect(result.status, result.target).toBe(200);
});
