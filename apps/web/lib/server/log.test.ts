import { DatabaseQueryError } from "@mboard/db";
import { afterEach, describe, expect, it, vi } from "vitest";

import { onRequestError } from "../../instrumentation";
import { errorCode, logAuthMessage, logEvent, reduceConsoleErrors } from "./log";

const TOKEN = "synthetic-reset-token-4711";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function capture() {
  const lines: string[] = [];
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...values: unknown[]) => {
      lines.push(values.join(" "));
    });
  return lines;
}

describe("what the web server logs (M12g)", () => {
  it("names an error by a bounded code, never by its message", () => {
    expect(errorCode(new Error(TOKEN))).toBe("Error");
    expect(errorCode(new TypeError(TOKEN))).toBe("TypeError");
    expect(errorCode(Object.assign(new Error(TOKEN), { code: "ENOSPC" }))).toBe("ENOSPC");
    expect(
      errorCode(new DatabaseQueryError({ code: "23505", constraint: "users_email_unique" }))
    ).toBe("database:23505:users_email_unique");
    expect(errorCode(Object.assign(new Error("x"), { code: `not a code ${TOKEN}` }))).toBe("Error");
    for (const thrown of [TOKEN, null, undefined, { message: TOKEN }])
      expect(errorCode(thrown)).toBe("unknown");
  });

  it("writes one line per event", () => {
    const lines = capture();
    logEvent("warn", "email.password_reset_limited");
    logEvent("error", "request.failed", new Error(TOKEN));
    expect(lines).toEqual([
      "[mboard] email.password_reset_limited",
      "[mboard] request.failed code=Error"
    ]);
  });

  it("turns Better Auth's messages into codes, without the value at their end", () => {
    const lines = capture();
    logAuthMessage("error", `Invalid origin: https://${TOKEN}.invalid`);
    logAuthMessage("warn", `Something new about ${TOKEN}`, new Error(TOKEN));
    logAuthMessage("info", TOKEN);
    expect(lines).toEqual(["[mboard] auth.invalid_origin", "[mboard] auth.notice code=Error"]);
  });

  it("reduces a printed error to its code and code locations", () => {
    const printed: string[] = [];
    const target = {
      error: (...values: unknown[]) => void printed.push(values.map(String).join(" ")),
      warn: () => undefined
    };
    reduceConsoleErrors(target);
    reduceConsoleErrors(target);
    target.error("⨯", new Error(`first line ${TOKEN}\nsecond line ${TOKEN}`));
    target.error("plain text");
    expect(printed[0]).toMatch(/^⨯ \[error Error\]\n\s+at .*log\.test\.ts/);
    expect(printed[0]).not.toContain(TOKEN);
    expect(printed[1]).toBe("plain text");
  });

  it("logs an unhandled route error as a code with the route's pattern", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const lines = capture();
    await onRequestError(
      Object.assign(new Error(TOKEN), { digest: "1234567" }),
      { path: `/share/${TOKEN}`, method: "GET", headers: { cookie: TOKEN } },
      {
        routerKind: "App Router",
        routePath: "/share/[secret]",
        routeType: "route",
        revalidateReason: undefined
      }
    );
    expect(lines).toEqual([
      "[mboard] request.unhandled code=Error route=/share/[secret] type=route digest=1234567"
    ]);
  });
});
