import { DATA_ALARM_CODES } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import { dataAlarmStatusLine } from "./data-alarm-presentation";

const now = new Date("2026-12-27T12:30:00Z");
const line = (lastCheckedAt: string | null, failureCodes: string[] = []) =>
  dataAlarmStatusLine({ lastCheckedAt, failureCodes }, now);

describe("Administration → Health: the data alarm (M12f)", () => {
  it("says when it was last fine, and when it wasn't checked", () => {
    expect(line(null)).toEqual({ text: "Not checked yet", tone: "normal", detail: null });
    expect(line("2026-12-27T12:05:00Z")).toEqual({
      text: "OK · checked 27 Dec 14:05",
      tone: "normal",
      detail: null
    });
    expect(line("2026-12-27T10:05:00Z")).toEqual({
      text: "Not checked since 27 Dec 12:05",
      tone: "danger",
      detail: null
    });
  });

  it("shows every failing condition as a sentence, in the warning colour", () => {
    expect(line("2026-12-27T12:05:00Z", ["reminders_failed", "bmw_no_data"])).toEqual({
      text: "No BMW data for more than a day. The last reminder emails weren't sent.",
      tone: "danger",
      detail: "Checked 27 Dec 14:05"
    });
    for (const code of [...DATA_ALARM_CODES, "something_new"]) {
      const { text, tone } = line("2026-12-27T12:05:00Z", [code]);
      expect(tone).toBe("danger");
      expect(text).toMatch(/^[A-Z][^_]*\.$/);
    }
  });
});
