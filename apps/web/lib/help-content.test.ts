import { describe, expect, it } from "vitest";

import { HELP_GUIDES, helpGuideWordCount } from "./help-content";

describe("Settings › Help guides (M12c)", () => {
  it("has the ten guides in the agreed order", () => {
    expect(HELP_GUIDES.map(({ title }) => title)).toEqual([
      "Logging a service",
      "Schedules versus issues and tasks",
      "Expenses",
      "Refuels",
      "Wheels and tires",
      "Modifications",
      "Factory specification",
      "Gallery and sharing",
      "BMW connection",
      "Sign-in and two-factor"
    ]);
    expect(new Set(HELP_GUIDES.map(({ id }) => id)).size).toBe(HELP_GUIDES.length);
  });

  it("keeps every guide short", () => {
    for (const guide of HELP_GUIDES)
      expect(helpGuideWordCount(guide), guide.title).toBeLessThanOrEqual(125);
  });

  it("uses no developer wording and no server commands", () => {
    const text = JSON.stringify(HELP_GUIDES);
    expect(text).not.toMatch(
      /honest|deterministic|explicit|canonical|provenance|REST|MQTT|mboard-ops|reset-two-factor|docker|ssh/i
    );
  });

  it("covers the points the owner asked for", () => {
    const text = (id: string) => JSON.stringify(HELP_GUIDES.find((guide) => guide.id === id));
    expect(text("expenses")).toMatch(/Cost per km/);
    expect(text("expenses")).toMatch(/insurance, tax and fees/);
    expect(text("factory-specification")).toMatch(/MyBMW web portal/);
    expect(text("bmw-connection")).toMatch(/50 requests a day/);
    expect(text("bmw-connection")).toMatch(/Last data received/);
    expect(text("bmw-connection")).toMatch(/Last full sync/);
    expect(text("sign-in-and-two-factor")).toMatch(/the administrator can reset two-factor\."/);
    expect(text("logging-a-service")).toMatch(/Resolved by service event/);
  });
});
