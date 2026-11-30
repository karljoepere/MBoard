/**
 * Startup smoke checks for the owner-run CLIs in `apps/web/scripts`. tsx compiles this package
 * as CommonJS, where top-level `await` fails before any code runs; these checks start each script
 * the way its pnpm command does. They run with a minimal environment (no database URL or other
 * configuration), so neither script can connect to any database or read any file.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

function start(script: string, args: string[] = []) {
  // Only what Node needs to start; no APP_ENV, DATABASE_URL or any other configuration.
  const minimalEnvironment: NodeJS.ProcessEnv = { NODE_ENV: "test" };
  for (const name of ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE"])
    if (process.env[name] !== undefined) minimalEnvironment[name] = process.env[name];
  const result = spawnSync(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", resolve(repositoryRoot, script), ...args],
    { cwd: repositoryRoot, env: minimalEnvironment, encoding: "utf8", timeout: 60_000 }
  );
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

describe("owner-run CLI startup", () => {
  it("starts the history importer and prints its usage without arguments", () => {
    const { status, output } = start("apps/web/scripts/import-history.ts");
    expect(output).not.toContain("Transform failed");
    expect(output).toContain(
      "Usage: pnpm import:history -- --file <path> --owner-email <email> [--apply] [--allow-unlinked]"
    );
    expect(status).toBe(2);
  }, 60_000);

  it("starts storage:verify and stops safely without configuration", () => {
    const { status, output } = start("apps/web/scripts/storage-verify.ts");
    expect(output).not.toContain("Transform failed");
    expect(output).toContain(
      "Storage verification stopped with an unexpected error (code unknown); nothing was changed."
    );
    expect(status).toBe(1);
  }, 60_000);
});
