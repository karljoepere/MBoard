import { existsSync } from "node:fs";
import { access, constants, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The ignored development default, relative to the repository root. */
export const DEVELOPMENT_STORAGE_DIRECTORY = ".mboard-storage";

// Runtime configuration paths: the turbopackIgnore markers keep Next from tracing the whole
// project (or the storage directory) into the server output.

/** Walks up from `start` to the pnpm workspace root (the directory with pnpm-workspace.yaml). */
export function findRepositoryRoot(start: string = process.cwd()): string | null {
  let current = resolve(/*turbopackIgnore: true*/ start);
  for (;;) {
    if (existsSync(join(/*turbopackIgnore: true*/ current, "pnpm-workspace.yaml"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function normalized(path: string): string {
  const absolute = resolve(/*turbopackIgnore: true*/ path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/** True when `child` is `parent` or inside it. */
function isWithin(child: string, parent: string): boolean {
  const relation = relative(normalized(parent), normalized(child));
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

export type StorageEnvironment = {
  APP_ENV: "development" | "test" | "production";
  MBOARD_STORAGE_DIR?: string | undefined;
};

/**
 * Resolves and validates the private storage directory. It must lie outside every directory
 * Next.js serves (`public/`, `.next/`) and must not contain the repository or the web app.
 * Development defaults to the ignored `<repository>/.mboard-storage`; tests default to a
 * directory under the system temporary directory; production requires an explicit absolute path.
 */
export function resolveStorageDirectory(
  environment: StorageEnvironment,
  options: { repositoryRoot?: string | null; cwd?: string } = {}
): string {
  const cwd = options.cwd ?? process.cwd();
  const root =
    options.repositoryRoot === undefined ? findRepositoryRoot(cwd) : options.repositoryRoot;
  const configured = environment.MBOARD_STORAGE_DIR?.trim() || undefined;
  let directory: string;
  if (configured) {
    if (environment.APP_ENV === "production" && !isAbsolute(configured))
      throw new Error("MBOARD_STORAGE_DIR must be an absolute path in production.");
    directory = isAbsolute(configured)
      ? resolve(/*turbopackIgnore: true*/ configured)
      : resolve(/*turbopackIgnore: true*/ root ?? cwd, configured);
  } else if (environment.APP_ENV === "production") {
    throw new Error("MBOARD_STORAGE_DIR is required in production.");
  } else if (environment.APP_ENV === "test") {
    directory = join(tmpdir(), "mboard-test-storage");
  } else {
    if (!root) throw new Error("The repository root could not be found for MBOARD_STORAGE_DIR.");
    directory = join(/*turbopackIgnore: true*/ root, DEVELOPMENT_STORAGE_DIRECTORY);
  }

  const appDirectories = new Set<string>([cwd]);
  if (root) appDirectories.add(join(root, "apps", "web"));
  const served = [...appDirectories].flatMap((app) => [join(app, "public"), join(app, ".next")]);
  for (const forbidden of served)
    if (isWithin(directory, forbidden))
      throw new Error("MBOARD_STORAGE_DIR must be outside every statically served directory.");
  for (const container of [...appDirectories, ...(root ? [root] : [])])
    if (isWithin(container, directory))
      throw new Error("MBOARD_STORAGE_DIR must not contain the repository or the web app.");
  if (directory.split(sep).includes("public"))
    throw new Error("MBOARD_STORAGE_DIR must not be inside a public directory.");
  return directory;
}

/** Creates the directory with owner-only permissions and verifies it is a writable directory. */
export async function prepareStorageDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await stat(directory)).isDirectory())
    throw new Error("MBOARD_STORAGE_DIR is not a directory.");
  await access(directory, constants.R_OK | constants.W_OK);
}
