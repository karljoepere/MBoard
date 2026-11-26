import { describe, expect, it } from "vitest";

import { moreMobileItems, navigationItems, persistentMobileItems } from "./navigation";

describe("approved navigation contract", () => {
  it("contains exactly the eleven approved routes and no Diagnostics route", () => {
    expect(navigationItems).toHaveLength(11);
    expect(new Set(navigationItems.map(({ href }) => href)).size).toBe(11);
    expect(navigationItems.map(({ label }) => label)).not.toContain("Diagnostics");
  });

  it("keeps Overview, Maintenance and History persistent on mobile", () => {
    expect(persistentMobileItems.map(({ label }) => label)).toEqual([
      "Overview",
      "Maintenance",
      "History"
    ]);
    expect(moreMobileItems).toHaveLength(8);
  });
});
