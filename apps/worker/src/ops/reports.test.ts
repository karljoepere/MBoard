import { describe, expect, it } from "vitest";

import { compareReports, formatCounts, formatTelemetryReport, snapshotSummary } from "./reports";

const base = {
  latestMigration: "0021_m12a_operations_status",
  expectedMigration: "0021_m12a_operations_status",
  tables: { users: 2, vehicles: 2, attachments: 6 },
  checksums: { users: "a", vehicles: "b", attachments: "c" }
};

describe("restore report comparison (M12a)", () => {
  it("finds no difference between identical reports", () => {
    expect(compareReports(base, structuredClone(base))).toEqual([]);
  });

  it("reports changed counts, missing tables, changed checksums and migrations", () => {
    const restored = {
      ...base,
      latestMigration: "0020_m11b_guest_links",
      tables: { users: 2, vehicles: 1 },
      checksums: { users: "a", vehicles: "x", attachments: "c" }
    };
    expect(compareReports(base, restored)).toEqual([
      { table: "attachments", expected: "6", actual: "missing" },
      { table: "vehicles", expected: "2", actual: "1" },
      { table: "vehicles (checksum)", expected: "b", actual: "x" },
      {
        table: "latest migration",
        expected: "0021_m12a_operations_status",
        actual: "0020_m11b_guest_links"
      }
    ]);
  });

  it("prints per-table counts and whether the migration matches this version", () => {
    expect(formatCounts(base)).toContain("0021_m12a_operations_status (matches this version)");
    expect(formatCounts(base)).toMatch(/users\s+2/);
    expect(formatCounts({ ...base, latestMigration: null })).toContain(
      "none (this version ships 0021_m12a_operations_status)"
    );
  });
});

describe("the telemetry report (M12f)", () => {
  it("prints rows per day and the table's size", () => {
    expect(
      formatTelemetryReport({
        days: [
          { day: "2026-12-26", rows: 12_345 },
          { day: "2026-12-27", rows: 7 }
        ],
        rows: 20_000,
        bytes: 5_250_000
      })
    ).toBe(
      [
        "Telemetry rows received per day, last 30 days (Europe/Tallinn):",
        "  2026-12-26  12345",
        "  2026-12-27      7",
        "telemetry_samples: 20000 rows, 5.3 MB with its indexes",
        ""
      ].join("\n")
    );
    expect(formatTelemetryReport({ days: [], rows: 0, bytes: 0 })).toContain("  none\n");
  });
});

describe("the summary a restore shows before it asks (M12e)", () => {
  // Half an hour after midnight UTC: the previous day's date would be wrong in Tallinn.
  const snapshots = [
    { short_id: "1a2b3c4d", time: "2026-12-26T22:30:00.123456789Z", tags: ["daily", "deploy"] }
  ];

  it("shows Tallinn time, size, tags, counts and the version", () => {
    const summary = snapshotSummary(snapshots, { ...base, appVersion: "v0.16.0" }, 41_400_000);
    expect(summary).toMatchObject({ accounts: 2, fromNewerVersion: false });
    expect(summary.text).toMatch(/Snapshot\s+1a2b3c4d/);
    expect(summary.text).toMatch(/Taken\s+Sun,? 27 Dec 2026,? 00:30 \(Europe\/Tallinn\)/);
    expect(summary.text).toMatch(/Size\s+41 MB/);
    expect(summary.text).toMatch(/Tags\s+daily, deploy/);
    expect(summary.text).toMatch(/Users\s+2\n/);
    expect(summary.text).toMatch(/Vehicles\s+2\n/);
    expect(summary.text).toMatch(/Version\s+v0\.16\.0/);
  });

  it("reports a snapshot without accounts and one of a newer version", () => {
    const empty = { ...base, tables: { users: 0, vehicles: 0 } };
    expect(snapshotSummary(snapshots, empty, 1).accounts).toBe(0);
    expect(snapshotSummary(snapshots, { ...base, tables: {} }, 1).accounts).toBe(0);
    const newer = { ...base, latestMigration: "9999_future" };
    expect(snapshotSummary(snapshots, newer, 1).fromNewerVersion).toBe(true);
    // Backups made before M12e don't name their version.
    expect(snapshotSummary(snapshots, base, 1).text).toMatch(/Version\s+not recorded/);
  });
});
