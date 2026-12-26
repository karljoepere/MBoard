import { evaluateDueStatus, maintenanceReminderText } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import { formatCalendarDate, formatKm } from "./maintenance-presentation";
import { remindersStatusLine } from "./reminders-presentation";

describe("Administration → Health: reminder emails (M12d)", () => {
  const run = (at: string, emailsSent = 1) => ({
    lastRunAt: at,
    lastSuccessAt: at,
    lastFailureAt: null,
    emailsSent
  });
  const eight = "2026-12-26T06:00:00Z";

  it("shows today's and an earlier run", () => {
    expect(remindersStatusLine(run(eight), new Date("2026-12-26T12:00:00Z"))).toEqual({
      text: "Sent 1 today 08:00",
      tone: "normal"
    });
    // Before today's run is due, yesterday's is the newest there can be.
    expect(remindersStatusLine(run(eight, 0), new Date("2026-12-27T06:30:00Z"))).toEqual({
      text: "Sent 0 on 26 Dec 08:00",
      tone: "normal"
    });
  });

  it("shows a failure until a later run succeeds, and a run that didn't happen", () => {
    const now = new Date("2026-12-26T12:00:00Z");
    const failed = { ...run(eight), lastSuccessAt: null, lastFailureAt: eight };
    expect(remindersStatusLine(failed, now)).toEqual({
      text: "Last run failed 26 Dec 08:00",
      tone: "danger"
    });
    expect(
      remindersStatusLine({ ...failed, lastSuccessAt: "2026-12-26T06:15:00Z" }, now).text
    ).toBe("Sent 1 today 08:15");
    expect(remindersStatusLine(run("2026-12-25T06:00:00Z"), now)).toEqual({
      text: "Not run since 25 Dec 08:00",
      tone: "danger"
    });
    expect(
      remindersStatusLine(
        { lastRunAt: null, lastSuccessAt: null, lastFailureAt: null, emailsSent: null },
        now
      ).text
    ).toBe("Not run yet");
  });

  it("writes distances and dates in the email exactly as the app does", () => {
    const evaluation = evaluateDueStatus({
      schedule: {
        intervalKm: 10_000,
        intervalMonths: 12,
        baselineOn: "2025-09-23",
        baselineKm: 50_000
      },
      performed: [],
      currentKm: 61_234,
      today: "2026-12-26"
    });
    expect(maintenanceReminderText(evaluation)).toBe(
      `overdue since ${formatCalendarDate("2026-09-23")} and by ${formatKm(1_234)}`
    );
  });
});
