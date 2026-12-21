import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * scripts/deploy.sh (M12a, corrected in M12b): the new images are pulled before `.env.version`
 * switches, a failed pull changes nothing, and the pre-deploy backup runs with the live version.
 * Runs the real script in a throwaway Git clone with a fake `docker` that only records its calls;
 * no container, registry or server is involved.
 */
const bash =
  process.platform === "win32"
    ? ["C:/Program Files/Git/bin/bash.exe", "C:/Program Files/Git/usr/bin/bash.exe"].find(
        (candidate) => existsSync(candidate)
      )
    : "bash";

const FAKE_DOCKER = `#!/usr/bin/env bash
version=""
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  if [[ \${args[i]} == --env-file && \${args[i + 1]} == *version* ]]; then
    version=$(sed -n 's/^MBOARD_VERSION=//p' "\${args[i + 1]}")
  fi
done
rest=$(printf '%s ' "$@" | sed 's/.*compose\\.production\\.yaml //; s/ $//')
printf '%s %s\\n' "$version" "$rest" >>"$FAKE_DOCKER_LOG"
if [[ $rest == pull* && -n \${FAKE_PULL_FAIL:-} ]]; then exit 1; fi
exit 0
`;

let work: string;

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0" }
  });
  return result;
}

function git(cwd: string, ...args: string[]) {
  const result = run(
    "git",
    ["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", ...args],
    cwd
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "mboard-deploy-test-"));
  const source = join(work, "source");
  await mkdir(join(source, "scripts"), { recursive: true });
  await copyFile(resolve(import.meta.dirname, "deploy.sh"), join(source, "scripts", "deploy.sh"));
  await chmod(join(source, "scripts", "deploy.sh"), 0o755);
  await writeFile(join(source, ".gitignore"), ".env*\n");
  git(source, "init", "--quiet", "--initial-branch=main");
  git(source, "add", ".");
  git(source, "commit", "--quiet", "-m", "synthetic");
  git(source, "tag", "v0.12.0");
  git(source, "tag", "v0.12.1");
  git(work, "clone", "--quiet", "source", "server");
  const server = join(work, "server");
  await writeFile(join(server, ".env.production"), "MBOARD_DOMAIN=example.invalid\n");
  await writeFile(join(server, ".env.version"), "MBOARD_VERSION=v0.12.0\n");
  await mkdir(join(work, "bin"));
  await writeFile(join(work, "bin", "docker"), FAKE_DOCKER);
  await chmod(join(work, "bin", "docker"), 0o755);
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

async function deploy(env: NodeJS.ProcessEnv = {}) {
  const server = join(work, "server");
  const result = run(bash!, ["scripts/deploy.sh", "v0.12.1"], server, {
    ...env,
    FAKE_DOCKER_LOG: join(work, "docker.log").replaceAll("\\", "/"),
    PATH: `${join(work, "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`
  });
  const log = existsSync(join(work, "docker.log"))
    ? (await readFile(join(work, "docker.log"), "utf8")).trim().split("\n")
    : [];
  return {
    status: result.status,
    stderr: result.stderr,
    log,
    version: await readFile(join(server, ".env.version"), "utf8"),
    leftover: existsSync(join(server, ".env.version.next"))
  };
}

describe.skipIf(!bash)("scripts/deploy.sh", () => {
  it("changes nothing when the new images can't be pulled, and can run again", async () => {
    const failed = await deploy({ FAKE_PULL_FAIL: "1" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("nothing was changed (live: v0.12.0)");
    expect(failed.version).toBe("MBOARD_VERSION=v0.12.0\n");
    expect(failed.leftover).toBe(false);
    // Only the pull ran, for the new version: no backup, no migration, no restart.
    expect(failed.log).toEqual(["v0.12.1 pull --quiet"]);

    const retried = await deploy();
    expect(retried.status).toBe(0);
    expect(retried.version).toBe("MBOARD_VERSION=v0.12.1\n");
  });

  it("pulls first, backs up with the live version, then switches, migrates and starts", async () => {
    const deployed = await deploy();
    expect(deployed.status).toBe(0);
    expect(deployed.version).toBe("MBOARD_VERSION=v0.12.1\n");
    expect(deployed.leftover).toBe(false);
    expect(deployed.log).toEqual([
      "v0.12.1 pull --quiet",
      "v0.12.0 up -d --wait postgres",
      "v0.12.0 run --rm tools backup",
      "v0.12.1 up -d --wait postgres",
      "v0.12.1 run --rm migrate",
      "v0.12.1 up -d --wait --remove-orphans",
      expect.stringMatching(/^v0\.12\.1 ps --format/)
    ]);
  });
});
