import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bash, DeployHarness, PROCESS_TEST_TIMEOUT_MS } from "./deploy-harness";

/** scripts/rollback.sh (M12e, ADR-029): everything runs with the previous version's images. */
let harness: DeployHarness;
beforeEach(async () => {
  harness = await DeployHarness.create();
  const deployed = await harness.run("deploy.sh", ["v0.12.1"]);
  if (deployed.status !== 0) throw new Error(deployed.stderr);
}, PROCESS_TEST_TIMEOUT_MS);
afterEach(() => harness.remove());

describe.skipIf(!bash)("scripts/rollback.sh", { timeout: PROCESS_TEST_TIMEOUT_MS }, () => {
  it("restores and starts with the previous images only, and never the newer ones", async () => {
    const result = await harness.run("rollback.sh", ["v0.12.0", "abcdef12"], {
      MBOARD_VERSION: "v0.12.1"
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.log).toEqual([
      "v0.12.0 pull --quiet",
      "v0.12.1 stop web worker backup",
      "v0.12.0 up -d --wait postgres",
      "v0.12.0 run --rm -T tools disaster-restore --snapshot abcdef12",
      expect.stringMatching(/^v0\.12\.0 exec -T postgres psql .*delete from sessions/),
      "v0.12.0 up -d --wait --remove-orphans",
      "v0.12.0 exec -T caddy caddy validate --config /etc/caddy/Caddyfile",
      "v0.12.0 exec -T caddy caddy reload --config /etc/caddy/Caddyfile",
      expect.stringMatching(/^v0\.12\.0 ps --format/)
    ]);
    expect(result.version).toBe("MBOARD_VERSION=v0.12.0\n");
    expect(result.files).toBe("v0.12.0");
    expect(result.rollback).toBeNull();
  });

  it("keeps the live version's settings and files when the restore fails, for another try", async () => {
    const failed = await harness.run("rollback.sh", ["v0.12.0", "abcdef12"], {
      FAKE_FAIL: "*disaster-restore*"
    });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("are STOPPED");
    expect(failed.version).toBe("MBOARD_VERSION=v0.12.1\n");
    expect(failed.files).toBe("v0.12.1");
    expect(failed.leftover).toBe(false);
    expect((await harness.run("rollback.sh", ["v0.12.0", "abcdef12"])).status).toBe(0);
  });

  it("changes nothing without a pull, a known tag or a valid snapshot ID", async () => {
    const unpulled = await harness.run("rollback.sh", ["v0.12.0", "abcdef12"], {
      FAKE_FAIL: "pull*"
    });
    expect(unpulled.status).not.toBe(0);
    expect(unpulled.stderr).toContain("nothing was changed (live: v0.12.1)");
    expect(unpulled.log).toEqual(["v0.12.0 pull --quiet"]);
    for (const args of [["v0.1.0", "abcdef12"], ["v0.12.0", "latest"], ["v0.12.0"]]) {
      const refused = await harness.run("rollback.sh", args);
      expect(refused.status).toBe(1);
      expect(refused.log).toEqual([]);
      expect(refused.version).toBe("MBOARD_VERSION=v0.12.1\n");
    }
  });
});
