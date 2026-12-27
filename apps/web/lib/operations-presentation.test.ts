import { describe, expect, it } from "vitest";

import {
  backupStatusLine,
  diskStatusLine,
  formatShortTime,
  workerStatusLine,
  WORKER_STALE_AFTER_MS
} from "./settings-presentation";

describe("Administration → Health status lines (M12a)", () => {
  it("formats a short Europe/Tallinn time in winter and summer", () => {
    expect(formatShortTime("2026-12-14T01:10:00Z")).toBe("14 Dec 03:10");
    expect(formatShortTime("2026-07-01T21:05:00Z")).toBe("2 Jul 00:05");
  });

  describe("backups", () => {
    const now = new Date("2026-12-14T08:00:00Z");
    const line = (status: Partial<Parameters<typeof backupStatusLine>[0]>, at = now) =>
      backupStatusLine(
        {
          lastSuccessAt: null,
          lastFailureAt: null,
          diskLow: false,
          backupBytes: null,
          ...status
        },
        at
      );
    const success = { lastSuccessAt: "2026-12-14T00:10:00Z", backupBytes: 41 * 1024 * 1024 };

    it("shows the last backup with its size, a newer failure, or none", () => {
      expect(line({})).toEqual({ text: "No backup yet", tone: "normal" });
      expect(line(success)).toEqual({ text: "Last backup 14 Dec 02:10 · 41 MB", tone: "normal" });
      expect(line({ ...success, lastFailureAt: "2026-12-14T00:20:00Z" })).toEqual({
        text: "Last backup failed 14 Dec 02:20",
        tone: "danger"
      });
      // An older failure no longer matters.
      expect(
        line({
          ...success,
          lastFailureAt: "2026-12-13T00:10:00Z",
          backupBytes: 3 * 1024 * 1024 * 1024
        })
      ).toEqual({ text: "Last backup 14 Dec 02:10 · 3 GB", tone: "normal" });
      expect(line({ lastFailureAt: "2026-12-14T00:10:00Z" })).toEqual({
        text: "Last backup failed 14 Dec 02:10",
        tone: "danger"
      });
    });

    it("warns when the last successful backup is older than 26 hours", () => {
      const taken = new Date(success.lastSuccessAt).getTime();
      const after = (hours: number, extra = 0) => new Date(taken + hours * 3_600_000 + extra);
      expect(line(success, after(26)).tone).toBe("normal");
      expect(line(success, after(26, 1))).toEqual({
        text: "No backup since 14 Dec 02:10",
        tone: "danger"
      });
      expect(line({ ...success, lastFailureAt: "2026-12-16T00:10:00Z" }, after(72))).toEqual({
        text: "No backup since 14 Dec 02:10 · last try failed 16 Dec 02:10",
        tone: "danger"
      });
    });

    it("says that a backup was saved although the disk is almost full", () => {
      expect(line({ ...success, lastFailureAt: "2026-12-14T00:10:01Z", diskLow: true })).toEqual({
        text: "Last backup 14 Dec 02:10 · server disk almost full",
        tone: "danger"
      });
    });
  });

  it("warns below 15 % of free disk space", () => {
    const gigabyte = 1024 ** 3;
    expect(diskStatusLine(15 * gigabyte, 100 * gigabyte)).toEqual({
      text: "15 GB free",
      tone: "normal"
    });
    expect(diskStatusLine(15 * gigabyte - 1, 100 * gigabyte).tone).toBe("danger");
    expect(diskStatusLine(null, null)).toEqual({ text: "Free space unknown", tone: "normal" });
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
