import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Removes the run's synthetic attachment files; nothing stored during E2E outlives the run. */
export default async function globalTeardown(): Promise<void> {
  const expected = resolve(join(tmpdir(), "mboard-e2e-storage"));
  const directory = process.env.MBOARD_STORAGE_DIR;
  if (directory && resolve(directory) === expected)
    await rm(expected, { recursive: true, force: true });
}
