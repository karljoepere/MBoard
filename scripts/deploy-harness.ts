import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Runs the real scripts/deploy.sh and scripts/rollback.sh for their tests, in a throwaway Git
 * clone with a fake `docker` that records its calls. No container, registry or server is involved;
 * infra/smoke/rollback-smoke.sh runs the same scripts against real containers.
 */
export const bash =
  process.platform === "win32"
    ? ["C:/Program Files/Git/bin/bash.exe", "C:/Program Files/Git/usr/bin/bash.exe"].find(
        (candidate) => existsSync(candidate)
      )
    : "bash";

/** Each test starts several Git and Bash processes, which are slow on Windows under load. */
export const PROCESS_TEST_TIMEOUT_MS = 60_000;

/**
 * Logs "<version> <arguments after the compose file>" per call. FAKE_* variables choose failures:
 * FAKE_FAIL is a pattern for a failing call, FAKE_BACKUP_EXIT the backup's exit code,
 * FAKE_CRASHING a service that restarts between two looks, FAKE_IMAGES the local images.
 */
const FAKE_DOCKER = `#!/usr/bin/env bash
version=""
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  if [[ \${args[i]} == --env-file && \${args[i + 1]} == *version* ]]; then
    version=$(sed -n 's/^MBOARD_VERSION=//p' "\${args[i + 1]}")
  fi
done
rest=$(printf '%s ' "$@" | sed 's/.*compose\\.production\\.yaml //; s/ $//')
case $rest in
  "ps --all --quiet "*) echo "id-\${rest##* }"; exit 0 ;;
  "inspect "*)
    id=\${rest##* }
    if [[ $id == "id-\${FAKE_CRASHING:-}" ]]; then
      echo x >>"$FAKE_LOG.restarts"
      echo "restarting $(wc -l <"$FAKE_LOG.restarts") t"
    else echo "running 0 t"; fi
    exit 0 ;;
  "image ls"*) printf '%s\\n' \${FAKE_IMAGES:-}; exit 0 ;;
esac
printf '%s %s\\n' "$version" "$rest" >>"$FAKE_LOG"
if [[ -n \${FAKE_FAIL:-} && $rest == $FAKE_FAIL ]]; then exit 1; fi
if [[ $rest == *"tools backup"* ]]; then
  if [[ \${FAKE_BACKUP_EXIT:-0} != 0 ]]; then exit "$FAKE_BACKUP_EXIT"; fi
  echo "2026-12-27 12:00:00 EET Backup finished: snapshot \${FAKE_SNAPSHOT:-abcdef12}, 5 bytes processed."
fi
exit 0
`;

export class DeployHarness {
  private constructor(
    private readonly work: string,
    readonly server: string
  ) {}

  /** Tags v0.12.0 and v0.12.1 on two commits; v0.12.0 is live. */
  static async create(): Promise<DeployHarness> {
    const work = await mkdtemp(join(tmpdir(), "mboard-deploy-test-"));
    const source = join(work, "source");
    await mkdir(join(source, "scripts", "lib"), { recursive: true });
    for (const file of ["deploy.sh", "rollback.sh", "lib/production.sh"]) {
      await cp(resolve(import.meta.dirname, file), join(source, "scripts", file));
      await chmod(join(source, "scripts", file), 0o755);
    }
    await writeFile(join(source, ".gitignore"), ".env*\n");
    await writeFile(join(source, "marker"), "v0.12.0\n");
    git(source, "init", "--quiet", "--initial-branch=main");
    git(source, "add", ".");
    git(source, "commit", "--quiet", "-m", "synthetic");
    git(source, "tag", "v0.12.0");
    await writeFile(join(source, "marker"), "v0.12.1\n");
    git(source, "commit", "--quiet", "-am", "synthetic");
    git(source, "tag", "v0.12.1");
    git(work, "clone", "--quiet", "source", "server");
    const server = join(work, "server");
    git(server, "-c", "advice.detachedHead=false", "checkout", "--quiet", "v0.12.0");
    await writeFile(join(server, ".env.production"), "MBOARD_DOMAIN=example.invalid\n");
    await writeFile(join(server, ".env.version"), "MBOARD_VERSION=v0.12.0\n");
    await mkdir(join(work, "bin"));
    await writeFile(join(work, "bin", "docker"), FAKE_DOCKER);
    await chmod(join(work, "bin", "docker"), 0o755);
    return new DeployHarness(work, server);
  }

  async remove(): Promise<void> {
    await rm(this.work, { recursive: true, force: true });
  }

  /** Runs a script and returns its output, the calls of this run and the state it left. */
  async run(script: string, args: string[], env: NodeJS.ProcessEnv = {}) {
    const logFile = join(this.work, "docker.log");
    await rm(logFile, { force: true });
    const result = execute(bash!, [`scripts/${script}`, ...args], this.server, {
      MBOARD_STEADY_SECONDS: "0",
      ...env,
      FAKE_LOG: logFile.replaceAll("\\", "/"),
      PATH: `${join(this.work, "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`
    });
    const read = async (name: string) =>
      existsSync(join(this.server, name)) ? readFile(join(this.server, name), "utf8") : null;
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      log: existsSync(logFile) ? (await readFile(logFile, "utf8")).trim().split("\n") : [],
      version: await read(".env.version"),
      rollback: await read(".env.rollback"),
      /** Which tag's files the clone holds. */
      files: (await read("marker"))?.trim(),
      leftover: existsSync(join(this.server, ".env.version.next"))
    };
  }
}

function execute(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0" }
  });
}

export function git(cwd: string, ...args: string[]): void {
  const result = execute(
    "git",
    [
      "-c",
      "user.name=Synthetic",
      "-c",
      "user.email=synthetic@example.invalid",
      "-c",
      "core.autocrlf=false",
      ...args
    ],
    cwd
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}
