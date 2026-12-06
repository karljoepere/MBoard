import { describe, expect, it } from "vitest";

import {
  isNavigationItemActive,
  moreMobileItems,
  navigationItems,
  persistentMobileItems
} from "./navigation";

describe("approved navigation contract", () => {
  it("contains exactly the eleven approved routes and no Diagnostics route", () => {
    expect(navigationItems).toHaveLength(11);
    expect(new Set(navigationItems.map(({ href }) => href)).size).toBe(11);
    expect(navigationItems.map(({ label }) => label)).not.toContain("Diagnostics");
  });

  it("labels the fuel route Fuel (M7) without changing its path", () => {
    expect(navigationItems.find(({ href }) => href === "/fuel-consumption")?.label).toBe("Fuel");
  });

  it("labels the statistics route Expenses (M8) without changing its path", () => {
    expect(navigationItems.find(({ href }) => href === "/statistics-expenses")?.label).toBe(
      "Expenses"
    );
  });

  it("keeps Overview, Maintenance and History persistent on mobile", () => {
    expect(persistentMobileItems.map(({ label }) => label)).toEqual([
      "Overview",
      "Maintenance",
      "History"
    ]);
    expect(moreMobileItems).toHaveLength(8);
  });

  it.each([
    ["/", "/", true],
    ["/maintenance", "/maintenance", true],
    ["/maintenance/records/example", "/maintenance", true],
    ["/maintenance/", "/maintenance", true],
    ["/maintenance-plan", "/maintenance", false],
    ["/history-archive", "/history", false],
    ["/gallery/album/example", "/gallery", true],
    ["/settings", "/", false]
  ])("matches pathname %s against route %s as %s", (pathname, href, expected) => {
    expect(isNavigationItemActive(pathname, href)).toBe(expected);
  });
});
