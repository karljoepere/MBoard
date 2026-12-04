import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * The only paths `pnpm clean` may remove: regenerable build and test output, relative to the
 * repository root. Other workspaces produce no build or test output folders today; add theirs
 * here (and to the unit test) when one does. Anything not listed is refused.
 */
export const CLEAN_TARGETS = [
  "apps/web/.next",
  "apps/web/playwright-report",
  "apps/web/test-results"
] as const;

/**
 * Names that must never be removed, even if someone adds them to the allowlist by mistake:
 * owner data, credentials, storage, dependencies and the repository itself. Environment files
 * (`.env*`) are refused by prefix.
 */
const PROTECTED_SEGMENTS = new Set([
  ".git",
  ".mboard-storage",
  "backups",
  "credentials",
  "node_modules",
  "private",
  "uploads"
]);

export class CleanRefusedError extends Error {
  override name = "CleanRefusedError";
}

/**
 * Checks that a relative path stays strictly inside the repository root and touches no protected
 * name, without consulting the allowlist. Returns the absolute path.
 */
export function assertSafeTarget(root: string, target: string): string {
  if (!target || isAbsolute(target))
    throw new CleanRefusedError(`Refusing "${target}": not a path relative to the repository.`);
  const base = resolve(root);
  const path = resolve(base, target);
  const inside = relative(base, path);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    throw new CleanRefusedError(`Refusing "${target}": outside the repository root.`);
  for (const segment of inside.split(sep)) {
    if (PROTECTED_SEGMENTS.has(segment.toLowerCase()) || segment.toLowerCase().startsWith(".env"))
      throw new CleanRefusedError(`Refusing "${target}": "${segment}" is protected.`);
  }
  return path;
}

/** Resolves an allowlisted clean target inside the repository root; refuses anything else. */
export function resolveCleanTarget(root: string, target: string): string {
  if (!(CLEAN_TARGETS as readonly string[]).includes(target))
    throw new CleanRefusedError(`Refusing "${target}": not an allowlisted clean target.`);
  return assertSafeTarget(root, target);
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : "UNKNOWN";
}

/**
 * Walks from the root to the target without following links. Refuses when any component is a
 * symbolic link or junction (it could lead out of the repository) or when the target is not a
 * directory, and confirms the real path is still inside the real repository root.
 */
export function inspectTarget(root: string, path: string): "missing" | "directory" {
  const base = resolve(root);
  const inside = relative(base, resolve(path));
  let current = base;
  for (const segment of inside.split(sep)) {
    current = join(current, segment);
    let stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return "missing";
      throw error;
    }
    if (stats.isSymbolicLink())
      throw new CleanRefusedError(
        `Refusing "${inside}": "${relative(base, current)}" is a symbolic link or junction.`
      );
    if (!stats.isDirectory())
      throw new CleanRefusedError(
        `Refusing "${inside}": "${relative(base, current)}" is not a directory.`
      );
  }
  const realInside = relative(realpathSync(base), realpathSync(current));
  if (!realInside || realInside.startsWith("..") || isAbsolute(realInside))
    throw new CleanRefusedError(`Refusing "${inside}": it resolves outside the repository root.`);
  return "directory";
}

export interface RemovalFailure {
  code: string;
  path: string;
}

export interface RemovalResult {
  /** Total size of the regular files that were removed. */
  bytes: number;
  failures: RemovalFailure[];
}

/** Removes a link itself, never what it points to (directory links need rmdir on Windows). */
function removeLink(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!["EISDIR", "EPERM"].includes(errorCode(error))) throw error;
    rmdirSync(path);
  }
}

/**
 * Deletes a directory tree without following links: links (including Windows junctions, such as
 * those Turbopack creates under `.next/node_modules`) are removed as links. Entries that cannot
 * be removed (for example files locked by a running server on Windows) are reported and skipped.
 */
export function removeTree(path: string): RemovalResult {
  const result: RemovalResult = { bytes: 0, failures: [] };
  const visit = (current: string): boolean => {
    let stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return true;
      result.failures.push({ code: errorCode(error), path: current });
      return false;
    }
    try {
      if (stats.isSymbolicLink()) {
        removeLink(current);
        return true;
      }
      if (stats.isDirectory()) {
        let complete = true;
        for (const entry of readdirSync(current))
          complete = visit(join(current, entry)) && complete;
        // A directory whose contents could not all be removed stays; its entries are reported.
        if (!complete) return false;
        rmdirSync(current);
        return true;
      }
      unlinkSync(current);
      result.bytes += stats.size;
      return true;
    } catch (error) {
      result.failures.push({ code: errorCode(error), path: current });
      return false;
    }
  };
  visit(path);
  return result;
}

/** Formats a byte count for the summary, e.g. "1.62 GB". */
export function formatBytes(bytes: number): string {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${bytes} bytes` : `${value.toFixed(2)} ${units[unit]}`;
}
