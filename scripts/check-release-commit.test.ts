import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bash, git, PROCESS_TEST_TIMEOUT_MS } from "./deploy-harness";

/** The gate of the "Images" workflow (M12e): the commit is on main and CI succeeded for it. */
describe.skipIf(!bash)(
  "scripts/check-release-commit.sh",
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  () => {
    let work: string;

    beforeAll(async () => {
      work = await mkdtemp(join(tmpdir(), "mboard-release-test-"));
      const repository = join(work, "repository");
      await mkdir(repository);
      git(repository, "init", "--quiet", "--initial-branch=main");
      git(repository, "commit", "--quiet", "--allow-empty", "-m", "on main");
      git(repository, "tag", "on-main");
      git(repository, "update-ref", "refs/remotes/origin/main", "HEAD");
      git(repository, "commit", "--quiet", "--allow-empty", "-m", "not on main");
      git(repository, "tag", "elsewhere");
      await mkdir(join(work, "bin"));
      await writeFile(join(work, "bin", "gh"), '#!/usr/bin/env bash\necho "$FAKE_RUN"\n');
      await chmod(join(work, "bin", "gh"), 0o755);
    }, PROCESS_TEST_TIMEOUT_MS);
    afterAll(() => rm(work, { recursive: true, force: true }));

    const check = (commit: string, run: string) =>
      spawnSync(bash!, [resolve(import.meta.dirname, "check-release-commit.sh"), commit], {
        cwd: join(work, "repository"),
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_REPOSITORY: "example/example",
          FAKE_RUN: run,
          PATH: `${join(work, "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`
        }
      });

    it("accepts a commit of main with a successful CI run", () => {
      expect(check("on-main", "completed success").status).toBe(0);
    });

    it("refuses a commit that is not on main", () => {
      const refused = check("elsewhere", "completed success");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("not on main");
    });

    it("refuses a failed, cancelled, unfinished or missing CI run", () => {
      for (const run of [
        "completed failure",
        "completed cancelled",
        "in_progress null",
        "null null"
      ]) {
        const refused = check("on-main", run);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain("CI has not succeeded");
      }
    });
  }
);
