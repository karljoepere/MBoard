import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { findRepositoryRoot, resolveStorageDirectory } from "./storage-config";

const root = resolve(import.meta.dirname, "../../..");
const web = join(root, "apps", "web");

describe("resolveStorageDirectory", () => {
  it("finds the workspace root and defaults development to the ignored repository directory", () => {
    expect(findRepositoryRoot(web)).toBe(root);
    expect(resolveStorageDirectory({ APP_ENV: "development" }, { cwd: web })).toBe(
      join(root, ".mboard-storage")
    );
  });

  it("gives tests their own temporary directory by default", () => {
    expect(resolveStorageDirectory({ APP_ENV: "test" }, { cwd: web })).toBe(
      join(tmpdir(), "mboard-test-storage")
    );
  });

  it("resolves a relative configured directory against the repository root", () => {
    expect(
      resolveStorageDirectory(
        { APP_ENV: "development", MBOARD_STORAGE_DIR: "local-files" },
        { cwd: web }
      )
    ).toBe(join(root, "local-files"));
  });

  it("requires an explicit absolute directory in production", () => {
    expect(() =>
      resolveStorageDirectory({ APP_ENV: "production" }, { cwd: web, repositoryRoot: null })
    ).toThrow(/required in production/);
    expect(() =>
      resolveStorageDirectory(
        { APP_ENV: "production", MBOARD_STORAGE_DIR: "relative" },
        { cwd: web, repositoryRoot: null }
      )
    ).toThrow(/absolute/);
    const absolute = join(tmpdir(), "mboard-production-files");
    expect(
      resolveStorageDirectory(
        { APP_ENV: "production", MBOARD_STORAGE_DIR: absolute },
        { cwd: web, repositoryRoot: null }
      )
    ).toBe(absolute);
  });

  it("refuses statically served directories and directories containing the app", () => {
    for (const forbidden of [
      join(web, "public"),
      join(web, "public", "uploads"),
      join(web, ".next", "static", "files"),
      join(tmpdir(), "public", "files"),
      root,
      join(root, "apps"),
      web
    ])
      expect(() =>
        resolveStorageDirectory(
          { APP_ENV: "development", MBOARD_STORAGE_DIR: forbidden },
          { cwd: web }
        )
      ).toThrow(/MBOARD_STORAGE_DIR/);
  });
});
