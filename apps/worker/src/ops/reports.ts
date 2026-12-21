import type { DatabaseReport } from "@mboard/db";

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
