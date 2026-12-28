import { describe, expect, it } from "vitest";

import { cappedSessionEnd, SESSION_MAX_DAYS } from "./session-lifetime";
import { signInRules } from "./sign-in-limits";
import { optionalNotes, optionalText, requiredText } from "./text-validation";

describe("sign-in limits (M12g)", () => {
  const rules = (environment: Parameters<typeof signInRules>[2]) =>
    signInRules("a@example.invalid", "198.51.100.7", environment).map(
      ({ bucket, max, windowSeconds }) => [bucket, max, windowSeconds]
    );
  const real = [
    ["sign-in-client", 5, 60],
    ["sign-in-client-long", 20, 900],
    ["sign-in-email", 50, 900]
  ];

  it("are strict per client and address, and looser per address", () => {
    expect(rules({ APP_ENV: "production" })).toEqual(real);
    const [client, long, email] = signInRules("a@example.invalid", "198.51.100.7", {
      APP_ENV: "production"
    });
    expect(client?.key).toBe(long?.key);
    expect(client?.key).toContain("198.51.100.7");
    expect(email?.key).toBe("a@example.invalid");
  });

  it("can be raised for the longer windows in tests only; five a minute stay", () => {
    const raised = { MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX: "1000" };
    expect(rules({ APP_ENV: "production", ...raised })).toEqual(real);
    expect(rules({ APP_ENV: "development", ...raised })).toEqual(real);
    expect(rules({ APP_ENV: "test", ...raised }).map(([, max]) => max)).toEqual([5, 1000, 1000]);
  });
});

describe("the longest session (M12g)", () => {
  it("ends 90 days after the sign-in at the latest", () => {
    const day = (number: number) => new Date(Date.UTC(2027, 0, 1 + number));
    expect(cappedSessionEnd(day(30), day(0))).toEqual(day(30));
    expect(cappedSessionEnd(day(105), day(0))).toEqual(day(SESSION_MAX_DAYS));
  });
});

describe("free text (M12g)", () => {
  it("has no control characters on one line", () => {
    for (const text of ["a\u0000b", "a\u001bb", "a\tb", "a\nb", "a\u007fb", "a\u0085b"]) {
      expect(requiredText(20).safeParse(text).success, JSON.stringify(text)).toBe(false);
      expect(optionalText(20).safeParse(text).success, JSON.stringify(text)).toBe(false);
    }
    expect(requiredText(20).parse("  õ 🚗 é \n")).toBe("õ 🚗 é");
    expect(requiredText(3).safeParse("   ").success).toBe(false);
    expect(optionalText(3).parse("   ")).toBeNull();
    expect(optionalText(3).parse(null)).toBeNull();
    expect(optionalText(3).safeParse("abcd").success).toBe(false);
  });

  it("may have tabs and line breaks in notes, and nothing else", () => {
    expect(optionalNotes(50).parse("one\r\n\ttwo")).toBe("one\r\n\ttwo");
    for (const text of ["a\u0000b", "a\u0007b", "a\u001b[31m", "a\u009bb"])
      expect(optionalNotes(50).safeParse(text).success, JSON.stringify(text)).toBe(false);
    expect(optionalNotes(50).parse("")).toBeNull();
  });
});
