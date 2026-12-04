import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CLEAN_TARGETS,
  CleanRefusedError,
  assertSafeTarget,
  formatBytes,
  inspectTarget,
  removeTree,
  resolveCleanTarget
} from "./clean-paths";

const temporary: string[] = [];

/** A throwaway directory standing in for the repository root (never the real repository). */
function fakeRepository(): string {
  const root = mkdtempSync(join(tmpdir(), "mboard-clean-test-"));
  temporary.push(root);
  return root;
}

function write(path: string, content: string) {
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { force: true, recursive: true });
});

describe("pnpm clean allowlist", () => {
  it("lists only regenerable web build and test output", () => {
    expect([...CLEAN_TARGETS]).toEqual([
      "apps/web/.next",
      "apps/web/playwright-report",
      "apps/web/test-results"
    ]);
  });

  it("resolves allowlisted targets inside the repository root", () => {
    const root = resolve("/repo");
    expect(resolveCleanTarget(root, "apps/web/.next")).toBe(join(root, "apps", "web", ".next"));
  });

  it.each([
    "private",
    ".mboard-storage",
    ".env.local",
    "node_modules",
    "apps/web/node_modules",
    "apps/web",
    ".",
    "",
    "../outside",
    "apps/web/.next/../../../private",
    "apps/web/test-results/../.env.test.local",
    "apps/web/.next/",
    "APPS/WEB/.NEXT"
  ])("refuses anything not on the allowlist: %j", (target) => {
    expect(() => resolveCleanTarget(resolve("/repo"), target)).toThrow(CleanRefusedError);
  });

  it.each([
    ["private/history-import.json", "protected"],
    [".mboard-storage/files", "protected"],
    ["apps/web/.env.test.local", "protected"],
    [".ENV", "protected"],
    ["packages/db/node_modules/pg", "protected"],
    [".git/objects", "protected"],
    ["../elsewhere", "outside the repository root"],
    ["..", "outside the repository root"],
    [".", "outside the repository root"],
    ["", "not a path relative"],
    [resolve("/elsewhere/.next"), "not a path relative"]
  ])("the path guard refuses %j (%s) even if it were allowlisted", (target, reason) => {
    expect(() => assertSafeTarget(resolve("/repo"), target)).toThrow(reason);
  });
});

describe("pnpm clean filesystem checks", () => {
  it("reports a missing target and removes an existing one, counting the freed bytes", () => {
    const root = fakeRepository();
    const target = resolveCleanTarget(root, "apps/web/test-results");
    expect(inspectTarget(root, target)).toBe("missing");
    write(join(target, "run", "failure.png"), "12345");
    write(join(target, "review-x.png"), "123");
    expect(inspectTarget(root, target)).toBe("directory");
    expect(removeTree(target)).toEqual({ bytes: 8, failures: [] });
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(root, "apps", "web"))).toBe(true);
  });

  it("refuses a target that is itself a link out of the repository", () => {
    const root = fakeRepository();
    const outside = fakeRepository();
    write(join(outside, "keep.txt"), "owner data");
    mkdirSync(join(root, "apps", "web"), { recursive: true });
    // A junction needs no special privileges on Windows; elsewhere it is a directory symlink.
    symlinkSync(outside, join(root, "apps", "web", ".next"), "junction");
    const target = resolveCleanTarget(root, "apps/web/.next");
    expect(() => inspectTarget(root, target)).toThrow(/symbolic link or junction/);
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
  });

  it("refuses a target below a linked parent directory", () => {
    const root = fakeRepository();
    const outside = fakeRepository();
    mkdirSync(join(outside, "test-results"));
    write(join(outside, "test-results", "keep.txt"), "owner data");
    mkdirSync(join(root, "apps"));
    symlinkSync(outside, join(root, "apps", "web"), "junction");
    const target = resolveCleanTarget(root, "apps/web/test-results");
    expect(() => inspectTarget(root, target)).toThrow(/"apps[\\/]web" is a symbolic link/);
    expect(existsSync(join(outside, "test-results", "keep.txt"))).toBe(true);
  });

  it("refuses a target that is a file", () => {
    const root = fakeRepository();
    write(join(root, "apps", "web", "test-results"), "not a directory");
    const target = resolveCleanTarget(root, "apps/web/test-results");
    expect(() => inspectTarget(root, target)).toThrow(/is not a directory/);
  });

  it("removes links inside the tree without following them", () => {
    const root = fakeRepository();
    const outside = fakeRepository();
    write(join(outside, "package", "index.js"), "dependency");
    const target = resolveCleanTarget(root, "apps/web/.next");
    write(join(target, "server", "page.js"), "1234");
    mkdirSync(join(target, "node_modules"), { recursive: true });
    // Turbopack links external packages under .next/node_modules like this.
    symlinkSync(join(outside, "package"), join(target, "node_modules", "package"), "junction");
    const result = removeTree(target);
    expect(result).toEqual({ bytes: 4, failures: [] });
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(outside, "package", "index.js"))).toBe(true);
  });
});

describe("formatBytes", () => {
  it.each([
    [0, "0 bytes"],
    [1023, "1023 bytes"],
    [1536, "1.50 KB"],
    [5 * 1024 ** 2, "5.00 MB"],
    [1.62 * 1024 ** 3, "1.62 GB"]
  ])("formats %d as %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});
