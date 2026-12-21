import { describe, expect, it } from "vitest";

import {
  backupStatusLine,
  formatShortTime,
  workerStatusLine,
  WORKER_STALE_AFTER_MS
} from "./settings-presentation";

describe("Administration → Health status lines (M12a)", () => {
  it("formats a short Europe/Tallinn time in winter and summer", () => {
    expect(formatShortTime("2026-12-14T01:10:00Z")).toBe("14 Dec 03:10");
    expect(formatShortTime("2026-07-01T21:05:00Z")).toBe("2 Jul 00:05");
  });

  it("shows the last backup with its size, a newer failure, or none", () => {
    expect(
      backupStatusLine({ lastSuccessAt: null, lastFailureAt: null, backupBytes: null })
    ).toEqual({ text: "No backup yet", tone: "normal" });
    expect(
      backupStatusLine({
        lastSuccessAt: "2026-12-14T01:10:00Z",
        lastFailureAt: null,
        backupBytes: 41 * 1024 * 1024
      })
    ).toEqual({ text: "Last backup 14 Dec 03:10 · 41 MB", tone: "normal" });
    expect(
      backupStatusLine({
        lastSuccessAt: "2026-12-13T01:10:00Z",
        lastFailureAt: "2026-12-14T01:10:00Z",
        backupBytes: 41 * 1024 * 1024
      })
    ).toEqual({ text: "Last backup failed 14 Dec 03:10", tone: "danger" });
    expect(
      backupStatusLine({
        lastSuccessAt: "2026-12-14T01:10:00Z",
        lastFailureAt: "2026-12-13T01:10:00Z",
        backupBytes: 3 * 1024 * 1024 * 1024
      })
    ).toEqual({ text: "Last backup 14 Dec 03:10 · 3 GB", tone: "normal" });
    expect(
      backupStatusLine({
        lastSuccessAt: null,
        lastFailureAt: "2026-12-14T01:10:00Z",
        backupBytes: null
      })
    ).toEqual({ text: "Last backup failed 14 Dec 03:10", tone: "danger" });
  });

  it("shows the worker running, stale after five minutes, or never seen", () => {
    const now = new Date("2026-12-14T01:10:20Z");
    expect(workerStatusLine(null, now)).toEqual({ text: "Not seen yet", tone: "normal" });
    expect(workerStatusLine("2026-12-14T01:10:00Z", now)).toEqual({
      text: "Running · seen 20 s ago",
      tone: "normal"
    });
    expect(workerStatusLine("2026-12-14T01:07:20Z", now)).toEqual({
      text: "Running · seen 3 min ago",
      tone: "normal"
    });
    const stale = new Date(now.getTime() - WORKER_STALE_AFTER_MS - 1000).toISOString();
    expect(workerStatusLine(stale, now)).toEqual({
      text: "Not seen since 14 Dec 03:05",
      tone: "danger"
    });
    // A clock slightly ahead never shows a negative age.
    expect(workerStatusLine("2026-12-14T01:10:25Z", now).text).toBe("Running · seen 0 s ago");
  });
});
