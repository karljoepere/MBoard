import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Starts every E2E run with an empty temporary attachment storage directory. */
export default async function globalSetup(): Promise<void> {
  const directory = process.env.MBOARD_STORAGE_DIR;
  if (!directory || !resolve(directory).startsWith(resolve(tmpdir())))
    throw new Error("E2E attachment storage must be a directory under the system temp directory.");
  if (resolve(directory) !== resolve(join(tmpdir(), "mboard-e2e-storage")))
    throw new Error("Unexpected E2E attachment storage directory.");
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
}
