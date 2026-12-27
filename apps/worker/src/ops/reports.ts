import { shipsMigration, type DatabaseReport } from "@mboard/db";

/** Pure helpers of the operations commands (`cli.ts`), kept apart so they can be unit-tested. */

export type ReportDifference = { table: string; expected: string; actual: string };

/** Every table count and checksum that differs between two reports (both directions). */
export function compareReports(expected: DatabaseReport, actual: DatabaseReport) {
  const differences: ReportDifference[] = [];
  const tables = new Set([...Object.keys(expected.tables), ...Object.keys(actual.tables)]);
  for (const table of [...tables].sort()) {
    const a = expected.tables[table];
    const b = actual.tables[table];
    if (a !== b)
      differences.push({ table, expected: String(a ?? "missing"), actual: String(b ?? "missing") });
  }
  const checksums = new Set([...Object.keys(expected.checksums), ...Object.keys(actual.checksums)]);
  for (const table of [...checksums].sort()) {
    const a = expected.checksums[table];
    const b = actual.checksums[table];
    if (a !== b)
      differences.push({
        table: `${table} (checksum)`,
        expected: a ?? "missing",
        actual: b ?? "missing"
      });
  }
  if (expected.latestMigration !== actual.latestMigration)
    differences.push({
      table: "latest migration",
      expected: expected.latestMigration ?? "none",
      actual: actual.latestMigration ?? "none"
    });
  return differences;
}

/** A backup's report: the database report plus the version that made it (since M12e). */
export type BackupReport = DatabaseReport & { appVersion?: string };

const tallinnTime = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Europe/Tallinn"
});

function megabytes(bytes: number): string {
  return Number.isFinite(bytes) ? `${Math.max(1, Math.round(bytes / 1_000_000))} MB` : "unknown";
}

/**
 * What a restore shows before it asks for the confirmation: when the snapshot was taken, its size
 * and tags, and how many accounts and vehicles it holds. Counts only, never content.
 */
export function snapshotSummary(
  snapshots: unknown,
  report: BackupReport,
  restoredBytes: number
): { text: string; accounts: number; fromNewerVersion: boolean } {
  const [snapshot] = snapshots as Array<{ short_id: string; time: string; tags?: string[] }>;
  if (!snapshot) throw new Error("snapshot_missing");
  const accounts = report.tables.users ?? 0;
  const migration = report.latestMigration;
  const fromNewerVersion = migration !== null && !shipsMigration(migration);
  const rows: Array<[string, string]> = [
    ["Snapshot", snapshot.short_id],
    ["Taken", `${tallinnTime.format(new Date(snapshot.time))} (Europe/Tallinn)`],
    ["Size", megabytes(restoredBytes)],
    ["Tags", snapshot.tags?.join(", ") || "none"],
    ["Users", String(accounts)],
    ["Vehicles", String(report.tables.vehicles ?? 0)],
    ["Version", report.appVersion ?? "not recorded"],
    ["Migration", migration ?? "none"]
  ];
  return {
    text: rows.map(([label, value]) => `  ${label.padEnd(10)}${value}\n`).join(""),
    accounts,
    fromNewerVersion
  };
}

/** The per-table summary a restore prints. */
export function formatCounts(report: DatabaseReport): string {
  const names = Object.keys(report.tables).sort();
  const width = Math.max(5, ...names.map((name) => name.length));
  const lines = names.map((name) => `  ${name.padEnd(width)}  ${report.tables[name]}`);
  const migration =
    report.latestMigration === report.expectedMigration
      ? `${report.latestMigration} (matches this version)`
      : `${report.latestMigration ?? "none"} (this version ships ${report.expectedMigration})`;
  return [`Latest applied migration: ${migration}`, "Rows per table:", ...lines, ""].join("\n");
}

/** BMW values stored per day and the size of their table (with its indexes): counts only (M12f). */
export function formatTelemetryReport(input: {
  days: ReadonlyArray<{ day: string; rows: number }>;
  rows: number;
  bytes: number;
}): string {
  const width = Math.max(4, ...input.days.map(({ rows }) => String(rows).length));
  return [
    "Telemetry rows received per day, last 30 days (Europe/Tallinn):",
    ...(input.days.length > 0
      ? input.days.map(({ day, rows }) => `  ${day}  ${String(rows).padStart(width)}`)
      : ["  none"]),
    `telemetry_samples: ${input.rows} rows, ${(input.bytes / 1_000_000).toFixed(1)} MB with its indexes`,
    ""
  ].join("\n");
}
