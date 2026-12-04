import { defineConfig, devices } from "@playwright/test";
import { config as loadEnvironment } from "dotenv";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

loadEnvironment({
  path: resolve(process.cwd(), "../../.env.test.local"),
  override: true,
  quiet: true
});

const localChannel = process.env.PLAYWRIGHT_CHANNEL;
const testBaseUrl = "http://127.0.0.1:3100";
if (process.env.APP_ENV !== "test") throw new Error("Playwright requires APP_ENV=test.");
if (new URL(process.env.DATABASE_URL ?? "http://invalid").pathname !== "/mboard_test") {
  throw new Error("Playwright requires the isolated mboard_test runtime database.");
}
process.env.APP_BASE_URL = testBaseUrl;
process.env.BETTER_AUTH_URL = testBaseUrl;
// The E2E server stores attachments in its own temporary directory (cleared by the global
// setup and removed by the teardown) and uses a test-only 3 MB quota so the quota message can
// be exercised with small synthetic files.
process.env.MBOARD_STORAGE_DIR = join(tmpdir(), "mboard-e2e-storage");
process.env.MBOARD_TEST_ATTACHMENT_QUOTA_BYTES = String(3 * 1024 * 1024);
// Better Auth's sign-in limiter has no trusted client IP in tests, so every test shares one bucket
// whose window restarts with each request; a full run makes roughly 100 sign-ins. The test-only
// override (honoured only with APP_ENV=test) leaves ample headroom.
process.env.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX = "1000";

export default defineConfig({
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  timeout: process.env.CI ? 90_000 : 30_000,
  fullyParallel: false,
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  reporter: "list",
  testDir: "./e2e",
  // All projects share one `next dev` server, whose rendering runs on a single JavaScript thread
  // (measured at about one saturated core), so more workers only queue behind it: on mains power
  // the full suite took 4.8 min with four workers and 4.5–5.1 min with two, but with four each
  // response took twice as long (Overview median 0.99 s vs 0.49 s) and the longest flows needed
  // 22–25 s of their 30 s budget instead of 10–13 s. On a throttled CPU (battery saver) four
  // workers failed 14 of 27 Maintenance/History tests. The four-connection test pool remains the
  // upper bound. CI runs one worker.
  workers: process.env.CI ? 1 : 2,
  use: {
    baseURL: testBaseUrl,
    ...(localChannel ? { channel: localChannel } : {}),
    screenshot: "only-on-failure",
    trace: "retain-on-failure"
  },
  webServer: {
    command: "pnpm dev:test",
    reuseExistingServer: false,
    timeout: 120_000,
    url: testBaseUrl
  },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        browserName: "chromium",
        extraHTTPHeaders: { "x-real-ip": "192.0.2.30" },
        viewport: { height: 900, width: 1440 }
      }
    },
    {
      // The tablet width exercises only the Overview (M4), maintenance/history (M5a), attachment
      // (M5b), history provenance (M5c), UI polish (M5d) and wheels and tires (M6) suites; the shell, security and
      // workflow suites keep their established desktop/mobile accounts.
      name: "tablet",
      testMatch:
        /(overview|maintenance|attachments|history-provenance|ui-polish|wheels-tires)\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        browserName: "chromium",
        extraHTTPHeaders: { "x-real-ip": "192.0.2.32" },
        viewport: { height: 1024, width: 768 }
      }
    },
    {
      name: "mobile",
      use: {
        ...devices["iPhone 13"],
        browserName: "chromium",
        extraHTTPHeaders: { "x-real-ip": "192.0.2.31" },
        viewport: { height: 844, width: 390 }
      }
    }
  ]
});
