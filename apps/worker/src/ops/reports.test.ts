import { describe, expect, it } from "vitest";

import { compareReports, formatCounts } from "./reports";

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
