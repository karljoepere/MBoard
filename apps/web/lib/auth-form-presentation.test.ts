import { afterEach, describe, expect, it, vi } from "vitest";

import {
  emailRequestFailure,
  PASSWORD_RESET_SENT,
  passwordResetFailure,
  REGISTERED_WITHOUT_EMAIL,
  registrationFailure,
  signInFailure,
  VERIFICATION_SENT
} from "./auth-form-presentation";
import { requestPasswordReset, requestVerificationEmail } from "./client/auth-request";
import { changeUserAccess } from "./client/user-access";

describe("what the sign-in, reset and registration forms say (M12g)", () => {
  it("states how long the links work", () => {
    expect(PASSWORD_RESET_SENT).toContain("Check your inbox. The link works for one hour.");
    expect(VERIFICATION_SENT).toContain("Check your inbox. The link works for 24 hours.");
    expect(REGISTERED_WITHOUT_EMAIL).toContain(
      "We couldn't send the email; try again from the sign-in page."
    );
  });

  it("offers a new verification email only for an unverified address", () => {
    expect(signInFailure({ status: 403, code: "EMAIL_NOT_VERIFIED" }).unverified).toBe(true);
    for (const failure of [
      { status: 401, code: "INVALID_EMAIL_OR_PASSWORD" },
      { status: 429, code: undefined },
      null
    ])
      expect(signInFailure(failure).unverified).toBe(false);
    expect(signInFailure({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" }).message).toBe(
      "Sign-in failed. Check your email and password."
    );
  });

  it("has words for a limit, a fault and no connection in every form", () => {
    for (const say of [
      (failure: Parameters<typeof signInFailure>[0]) => signInFailure(failure).message,
      emailRequestFailure,
      passwordResetFailure,
      registrationFailure
    ]) {
      expect(say({ status: 429, code: undefined })).toMatch(/too many attempts/i);
      expect(say({ status: 500, code: undefined })).toMatch(/can't be reached right now/i);
      expect(say(null)).toMatch(/couldn't be reached/i);
    }
  });

  it("shows the server's own words at registration only for what the person can act on", () => {
    const own = "You already have an account. Sign in instead.";
    expect(registrationFailure({ status: 409, code: "account_exists" }, own)).toBe(own);
    expect(registrationFailure({ status: 400, code: "other" }, own)).not.toBe(own);
    expect(passwordResetFailure({ status: 400, code: "PASSWORD_TOO_SHORT" })).toMatch(/12 to 128/);
    expect(passwordResetFailure({ status: 400, code: "INVALID_TOKEN" })).toMatch(/expired/);
  });
});

describe("the requests behind them", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (result: () => Response | Promise<Response>) => {
    const fetcher = vi.fn((_url: string, _init?: RequestInit) => {
      void _url;
      void _init;
      return Promise.resolve().then(result);
    });
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  };

  it("sends the address in the body, never in the URL", async () => {
    const fetcher = answer(() => Response.json({ status: true }));
    expect((await requestPasswordReset("a@example.invalid")).ok).toBe(true);
    expect((await requestVerificationEmail("a@example.invalid")).ok).toBe(true);
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).not.toContain("example");
      expect(init?.method).toBe("POST");
      expect(String(init?.body)).toContain("a@example.invalid");
    }
  });

  it("tells a refusal, an answer that isn't JSON and no answer apart", async () => {
    answer(() => Response.json({ code: "INVALID_ORIGIN" }, { status: 403 }));
    expect(await requestPasswordReset("a")).toEqual({
      ok: false,
      failure: { status: 403, code: "INVALID_ORIGIN" }
    });
    answer(() => new Response("<html>", { status: 502 }));
    expect(await requestPasswordReset("a")).toEqual({
      ok: false,
      failure: { status: 502, code: undefined }
    });
    answer(() => Promise.reject(new TypeError("offline")));
    expect(await requestPasswordReset("a")).toEqual({ ok: false, failure: null });
  });

  it("changes a person's access with the server's own message on a refusal", async () => {
    const fetcher = answer(() =>
      Response.json({ error: { code: "own_access", message: "Not yourself." } }, { status: 409 })
    );
    expect(await changeUserAccess("id", "withdraw")).toEqual({
      ok: false,
      message: "Not yourself."
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/admin/users/id/withdraw-access");
    answer(() => Response.json({ data: { restored: true } }));
    expect(await changeUserAccess("id", "restore")).toEqual({ ok: true });
    answer(() => Promise.reject(new TypeError("offline")));
    expect((await changeUserAccess("id", "restore")).ok).toBe(false);
  });
});
