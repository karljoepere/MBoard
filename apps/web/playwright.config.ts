import { defineConfig, devices } from "@playwright/test";
import { config as loadEnvironment } from "dotenv";
import { resolve } from "node:path";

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

export default defineConfig({
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  timeout: process.env.CI ? 90_000 : 30_000,
  fullyParallel: false,
  reporter: "list",
  testDir: "./e2e",
  workers: process.env.CI ? 1 : 4,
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
      // The tablet width exercises only the Overview (M4) and maintenance/history (M5a) suites;
      // the shell, security and workflow suites keep their established desktop/mobile accounts.
      name: "tablet",
      testMatch: /(overview|maintenance)\.spec\.ts$/,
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
