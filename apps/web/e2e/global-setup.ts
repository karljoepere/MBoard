import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { FullConfig } from "@playwright/test";

import { warmUpRoutes } from "./warm-up";

/**
 * Starts every E2E run with an empty temporary attachment storage directory, then warms the
 * development server's routes (the web server is already running when the global setup starts).
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const directory = process.env.MBOARD_STORAGE_DIR;
  if (!directory || !resolve(directory).startsWith(resolve(tmpdir())))
    throw new Error("E2E attachment storage must be a directory under the system temp directory.");
  if (resolve(directory) !== resolve(join(tmpdir(), "mboard-e2e-storage")))
    throw new Error("Unexpected E2E attachment storage directory.");
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const baseUrl = config.projects[0]?.use.baseURL;
  if (!baseUrl || !config.configFile) throw new Error("The Playwright baseURL is not configured.");
  await warmUpRoutes(baseUrl, join(dirname(config.configFile), "app"));
}
