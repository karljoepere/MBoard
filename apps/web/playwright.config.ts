import { defineConfig, devices } from "@playwright/test";
import { config as loadEnvironment } from "dotenv";
import { resolve } from "node:path";

loadEnvironment({
  path: resolve(process.cwd(), "../../.env.test.local"),
  override: true,
  quiet: true
});

const localChannel = process.env.PLAYWRIGHT_CHANNEL;

export default defineConfig({
  expect: { timeout: 5_000 },
  fullyParallel: false,
  reporter: "list",
  testDir: "./e2e",
  use: {
    baseURL: "http://localhost:3000",
    ...(localChannel ? { channel: localChannel } : {}),
    screenshot: "only-on-failure",
    trace: "retain-on-failure"
  },
  webServer: {
    command: "pnpm dev",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    url: "http://localhost:3000"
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
