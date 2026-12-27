import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bash, DeployHarness, PROCESS_TEST_TIMEOUT_MS } from "./deploy-harness";

/**
 * scripts/deploy.sh (M12a, M12b, M12e): the new images are pulled before `.env.version` switches,
 * a failure before the switch leaves everything as it was, the pre-deploy backup runs with the live
 * version, and a deploy succeeds only if Caddy, the worker and the backup service are fine.
 */
let harness: DeployHarness;
beforeEach(async () => {
  harness = await DeployHarness.create();
});
afterEach(() => harness.remove());

const deploy = (env: NodeJS.ProcessEnv = {}, tag = "v0.12.1") =>
  harness.run("deploy.sh", [tag], env);
const ROLLBACK_COMMAND = "scripts/rollback.sh v0.12.0 abcdef12";

describe.skipIf(!bash)("scripts/deploy.sh", { timeout: PROCESS_TEST_TIMEOUT_MS }, () => {
  it("changes nothing when the new images can't be pulled, and can run again", async () => {
    const failed = await deploy({ FAKE_FAIL: "pull*" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("nothing was changed (live: v0.12.0)");
    expect(failed.version).toBe("MBOARD_VERSION=v0.12.0\n");
    // The clone holds the files of the version that runs, not those of the failed one.
    expect(failed.files).toBe("v0.12.0");
    expect(failed.leftover).toBe(false);
    // Only the pull ran, for the new version: no backup, no migration, no restart.
    expect(failed.log).toEqual(["v0.12.1 pull --quiet"]);

    const retried = await deploy();
    expect(retried.status).toBe(0);
    expect(retried.version).toBe("MBOARD_VERSION=v0.12.1\n");
  });

  it("changes nothing when the backup fails", async () => {
    const failed = await deploy({ FAKE_BACKUP_EXIT: "1" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("The backup failed.");
    expect(failed.stderr).toContain("nothing was changed (live: v0.12.0)");
    expect(failed.version).toBe("MBOARD_VERSION=v0.12.0\n");
    expect(failed.files).toBe("v0.12.0");
    expect(failed.rollback).toBeNull();
    expect(failed.log.at(-1)).toBe("v0.12.0 run --rm -T tools backup --deploy");
  });

  it("pulls first, backs up with the live version, then switches, migrates and starts", async () => {
    // A version in the shell would win over the version files in Compose; the script drops it.
    const deployed = await deploy({ MBOARD_VERSION: "v9.9.9" });
    expect(deployed.stderr).toBe("");
    expect(deployed.status).toBe(0);
    expect(deployed.version).toBe("MBOARD_VERSION=v0.12.1\n");
    expect(deployed.files).toBe("v0.12.1");
    expect(deployed.leftover).toBe(false);
    expect(deployed.log).toEqual([
      "v0.12.1 pull --quiet",
      "v0.12.0 up -d --wait postgres",
      "v0.12.0 run --rm -T tools backup --deploy",
      "v0.12.1 up -d --wait postgres",
      "v0.12.1 run --rm migrate",
      "v0.12.1 up -d --wait --remove-orphans",
      "v0.12.1 exec -T caddy caddy validate --config /etc/caddy/Caddyfile",
      "v0.12.1 exec -T caddy caddy reload --config /etc/caddy/Caddyfile",
      expect.stringMatching(/^v0\.12\.1 ps --format/)
    ]);
    expect(deployed.stdout).toContain("snapshot abcdef12");
    expect(deployed.stdout).toContain(ROLLBACK_COMMAND);
  });

  it("prints the rollback command after a failed migration, and keeps it for a second try", async () => {
    const failed = await deploy({ FAKE_FAIL: "run --rm migrate" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("FAILED after the switch");
    expect(failed.stderr).toContain(ROLLBACK_COMMAND);
    expect(failed.version).toBe("MBOARD_VERSION=v0.12.1\n");
    expect(failed.files).toBe("v0.12.1");

    // The second try's own backup already has the new schema: the first one stays the way back.
    const retried = await deploy({ FAKE_SNAPSHOT: "99999999" });
    expect(retried.status).toBe(0);
    expect(retried.stdout).toContain(ROLLBACK_COMMAND);
    expect(retried.stdout).toContain("(previously v0.12.0)");
  });

  it("fails when Caddy refuses its configuration", async () => {
    for (const step of ["validate", "reload"]) {
      const failed = await deploy({ FAKE_FAIL: `exec -T caddy caddy ${step}*` });
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("Caddy refused its configuration");
      expect(failed.stderr).toContain(ROLLBACK_COMMAND);
    }
  });

  it("refuses a mistyped Caddy switch before anything changes", async () => {
    await writeFile(join(harness.server, ".env.production"), "MBOARD_HSTS=onn\n");
    const failed = await deploy();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("MBOARD_HSTS in .env.production must be on or off");
    expect(failed.log).toEqual([]);
    expect(failed.files).toBe("v0.12.0");
  });

  it("fails when the worker or the backup service keeps restarting", async () => {
    for (const service of ["worker", "backup"]) {
      const failed = await deploy({ FAKE_CRASHING: service });
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain(`The ${service} service does not keep running`);
      expect(failed.log).toContain(`v0.12.1 logs --no-color --tail 15 ${service}`);
    }
  });

  it("goes on without a backup when no account exists yet", async () => {
    const deployed = await deploy({ FAKE_BACKUP_EXIT: "4" });
    expect(deployed.status).toBe(0);
    expect(deployed.stdout).toContain("nothing to back up");
    expect(deployed.stdout).not.toContain("scripts/rollback.sh");
  });

  it("removes only MBoard release images older than the previous version", async () => {
    const image = (name: string, tag: string) => `ghcr.io/karljoepere/mboard-${name}:${tag}`;
    const images = [
      image("web", "v0.12.1"),
      image("web", "v0.12.0"),
      image("web", "v0.9.0"),
      image("worker", "v0.11.0"),
      image("tools", "v0.2.10"),
      image("tools", "v0.13.0"),
      image("tools", "local-smoke"),
      image("other", "v0.1.0"),
      "postgres:v0.1.0"
    ].join(" ");
    const removed = (log: string[]) =>
      log.filter((line) => line.includes("image rm")).map((line) => line.split(" ").at(-1));
    const failed = await deploy({
      FAKE_IMAGES: images,
      FAKE_FAIL: "up -d --wait --remove-orphans"
    });
    expect(removed(failed.log)).toEqual([]);
    const deployed = await deploy({ FAKE_IMAGES: images });
    expect(removed(deployed.log)).toEqual([
      image("web", "v0.9.0"),
      image("worker", "v0.11.0"),
      image("tools", "v0.2.10")
    ]);
  });
});
