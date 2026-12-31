import { describe, expect, it } from "vitest";

import { HELP_GUIDES, helpGuideWordCount } from "./help-content";

describe("Settings › Help guides (M12c)", () => {
  it("has the twelve guides in the agreed order", () => {
    expect(HELP_GUIDES.map(({ title }) => title)).toEqual([
      "Your car and its odometer",
      "Logging a service",
      "Schedules versus issues and tasks",
      "Expenses",
      "Refuels",
      "Wheels and tires",
      "Modifications",
      "Factory specification",
      "Gallery and sharing",
      "BMW connection",
      "Sign-in and two-factor",
      "Email reminders"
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
      /honest|deterministic|explicit|canonical|provenance|\bREST\b|MQTT|mboard-ops|reset-two-factor|docker|ssh/i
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
    // M12g: the two things a person can't find out from the pages themselves.
    expect(text("sign-in-and-two-factor")).toMatch(/Send the verification email again/);
    expect(text("sign-in-and-two-factor")).toMatch(/withdraws a person's access and gives it back/);
    expect(text("logging-a-service")).toMatch(/Resolved by service event/);
    // M12h: correcting a reading, and what archiving does.
    expect(text("car-and-odometer")).toMatch(/three-dot menu and choose “Mark as wrong”/);
    expect(text("car-and-odometer")).toMatch(/“Restore vehicle”/);
    // M12i: a car without BMW data, and one wheel set with two tire sets.
    expect(text("refuels")).toMatch(/deleting a refuel keeps the reading/);
    expect(text("factory-specification")).toMatch(/pasted list/);
    expect(text("factory-specification")).toMatch(/transparent background/);
    expect(text("wheels-and-tires")).toMatch(/fits them onto the wheels on the car/);
    expect(text("email-reminders")).toMatch(/once you have connected BMW/);
    // M12d: the reminder rules, as the domain constants define them.
    expect(text("email-reminders")).toMatch(/within 1,000 km or 30 days/);
    expect(text("email-reminders")).toMatch(/7 days before the deadline/);
    expect(text("email-reminders")).toMatch(/up to three times a day/);
  });
});
