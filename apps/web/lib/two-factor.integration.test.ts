import { randomUUID } from "node:crypto";

import { createDatabase, resetTwoFactor, TwoFactorRepository } from "@mboard/db";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { base32Decode, setupKeyOf, totpCode } from "@/test/totp";

/*
 * Milestone 12b (ADR-027) through Better Auth's real handler on the guarded mboard_test: turning
 * two-factor sign-in on and off, the code step, backup codes, remembered devices, the closed gaps,
 * rate limits and lockout, grants, the export and the server recovery command. The clock is
 * faked (Date only) so that windows, expiry and lockout can be crossed without waiting. Every
 * account is synthetic.
 */

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));

if (process.env.APP_ENV !== "test")
  throw new Error("Two-factor integration requires APP_ENV=test.");
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Two-factor integration requires the guarded mboard_test database.");
const workerUrl = process.env.DATABASE_WORKER_URL;
if (!workerUrl || new URL(workerUrl).username !== "mboard_test_worker")
  throw new Error("Two-factor integration requires the dedicated test worker role.");

const { auth, DISABLED_AUTH_PATHS } = await import("@/lib/auth");
const { backgroundTasksSettled } = await import("@/lib/server/background-tasks");
const { database } = await import("@/lib/server/database");
const { getServerEnvironment } = await import("@/lib/server/env");
const { dataExportService } = await import("@/lib/server/services");
const vehiclesRoute = await import("@/app/api/v1/vehicles/route");
const { DevelopmentEmailRepository } = await import("@mboard/db");

const environment = getServerEnvironment();
const administrative = createDatabase(migrationUrl);
const emails = new DevelopmentEmailRepository(database.db);
const twoFactorRecords = new TwoFactorRepository(administrative.db);
const PASSWORD = "Synthetic-two-factor-123";

afterAll(async () => {
  await Promise.all([administrative.pool.end(), database.pool.end()]);
});

// Each test starts in fresh rate-limit windows (Better Auth's limiter is in memory and rolling).
let clock = Date.now();
beforeEach(() => {
  clock += 30 * 60_000;
  vi.useFakeTimers({ now: clock, toFake: ["Date"] });
});
afterEach(() => {
  clock = Date.now();
  vi.useRealTimers();
});
const tick = (milliseconds: number) => vi.setSystemTime(Date.now() + milliseconds);

/** A browser: a cookie jar in front of Better Auth's handler. */
class Browser {
  readonly jar = new Map<string, string>();

  cookieHeader(): string {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  has(suffix: string): boolean {
    return [...this.jar.keys()].some((name) => name.endsWith(suffix));
  }

  cookie(suffix: string): string | undefined {
    return [...this.jar].find(([name]) => name.endsWith(suffix))?.[1];
  }

  /** A second browser with only some of this one's cookies. */
  copy(...suffixes: string[]): Browser {
    const other = new Browser();
    for (const [name, value] of this.jar)
      if (suffixes.some((suffix) => name.endsWith(suffix))) other.jar.set(name, value);
    return other;
  }

  take(response: Response): Response {
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (!value || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute)))
        this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return response;
  }

  async send(path: string, body?: unknown): Promise<Response> {
    const headers = new Headers();
    if (body !== undefined) {
      headers.set("content-type", "application/json");
      headers.set("origin", environment.APP_BASE_URL);
    }
    const cookie = this.cookieHeader();
    if (cookie) headers.set("cookie", cookie);
    return this.take(
      await auth.handler(
        new Request(`${environment.APP_BASE_URL}/api/auth${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
      )
    );
  }

  signIn(email: string, password = PASSWORD) {
    return this.send("/sign-in/email", { email, password, rememberMe: true });
  }

  async session(): Promise<{ user: { id: string } } | null> {
    return (await this.send("/get-session")).json();
  }

  /** `GET /api/v1/vehicles` with this browser's cookies (the app's own session check). */
  async vehicles(): Promise<number> {
    request.headers = new Headers({ cookie: this.cookieHeader() });
    return (await vehiclesRoute.GET(new Request(`${environment.APP_BASE_URL}/api/v1/vehicles`)))
      .status;
  }
}

async function failure(response: Response) {
  return { status: response.status, code: ((await response.json()) as { code?: string }).code };
}

/** A verified, admitted account made the way registration makes it. */
async function account(): Promise<{ id: string; email: string }> {
  const email = `two-factor-${randomUUID()}@example.invalid`;
  const created = await auth.api.signUpEmail({
    body: { email, name: "Synthetic Two-Factor Owner", password: PASSWORD },
    headers: new Headers({ "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET })
  });
  await administrative.pool.query(
    "update users set email_verified = true, application_access_enabled = true where id = $1",
    [created.user.id]
  );
  return { id: created.user.id, email };
}

async function signedIn(email: string): Promise<Browser> {
  const browser = new Browser();
  const response = await browser.signIn(email);
  expect(response.status).toBe(200);
  expect(browser.has("session_token")).toBe(true);
  return browser;
}

/** Turns two-factor on from a signed-in browser, like the Settings dialog. */
async function turnOn(browser: Browser): Promise<{ key: string; codes: string[] }> {
  const enabled = await browser.send("/two-factor/enable", { password: PASSWORD });
  expect(enabled.status).toBe(200);
  const { totpURI, backupCodes } = (await enabled.json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  const key = setupKeyOf(totpURI);
  const confirmed = await browser.send("/two-factor/verify-totp", { code: totpCode(key) });
  expect(confirmed.status).toBe(200);
  return { key, codes: backupCodes };
}

/** A browser at the code step (password accepted, no session). */
async function atCodeStep(email: string, browser = new Browser()): Promise<Browser> {
  const response = await browser.signIn(email);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ twoFactorRedirect: true });
  expect(browser.has("session_token")).toBe(false);
  expect(browser.has("two_factor")).toBe(true);
  return browser;
}

async function row(userId: string) {
  return (
    await administrative.pool.query<{
      two_factor_enabled: boolean;
      secret: string | null;
      backup_codes: string | null;
      verified: boolean | null;
      failed_verification_count: number | null;
      locked_until: Date | null;
    }>(
      `select u.two_factor_enabled, t.secret, t.backup_codes, t.verified,
              t.failed_verification_count, t.locked_until
         from users u left join two_factors t on t.user_id = u.id where u.id = $1`,
      [userId]
    )
  ).rows[0]!;
}

async function sessionCount(userId: string): Promise<number> {
  return (await administrative.pool.query("select 1 from sessions where user_id = $1", [userId]))
    .rowCount!;
}

async function audits(userId: string) {
  return (
    await administrative.pool.query<{ action: string; safe_summary: string }>(
      "select action, safe_summary from audit_records where owner_id = $1 and action like 'account.two_factor%' order by created_at",
      [userId]
    )
  ).rows;
}

async function backupCodesLeft(userId: string): Promise<number> {
  return (await auth.api.viewBackupCodes({ body: { userId } })).backupCodes.length;
}

describe("turning two-factor sign-in on (M12b)", () => {
  it("is active only after the first code, then signs every other session and device out", async () => {
    const { id, email } = await account();
    const owner = await signedIn(email);
    const other = await signedIn(email);
    await administrative.pool.query(
      "insert into verifications (identifier, value, expires_at) values ($1, $2, now() + interval '30 days')",
      [`trust-device-${randomUUID()}`, id]
    );

    const wrong = await owner.send("/two-factor/enable", { password: "Synthetic-wrong-000" });
    expect(await failure(wrong)).toEqual({ status: 400, code: "INVALID_PASSWORD" });

    // The caller can't choose the email method or another issuer.
    const started = await owner.send("/two-factor/enable", {
      password: PASSWORD,
      method: "otp",
      issuer: "Someone else"
    });
    expect(started.status).toBe(200);
    const { totpURI, backupCodes } = (await started.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    expect(totpURI).toMatch(/^otpauth:\/\/totp\/MBoard%20\(local\):/);
    const uri = new URL(totpURI);
    expect(uri.searchParams.get("issuer")).toBe("MBoard (local)");
    expect(uri.searchParams.get("digits")).toBe("6");
    expect(uri.searchParams.get("period")).toBe("30");
    expect(backupCodes).toHaveLength(10);
    for (const code of backupCodes) expect(code).toMatch(/^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/);
    const key = setupKeyOf(totpURI);

    // Stored encrypted; nothing on yet.
    const pending = await row(id);
    expect(pending.two_factor_enabled).toBe(false);
    expect(pending.verified).toBe(false);
    expect(pending.secret).not.toContain(key);
    expect(pending.secret).not.toContain(base32Decode(key).toString("utf8"));
    for (const code of backupCodes) expect(pending.backup_codes).not.toContain(code);

    // An unconfirmed setup changes nothing about signing in.
    const meanwhile = new Browser();
    const plain = await meanwhile.signIn(email);
    expect(plain.status).toBe(200);
    expect(await plain.json()).not.toHaveProperty("twoFactorRedirect");
    expect(meanwhile.has("session_token")).toBe(true);

    const badCode = await owner.send("/two-factor/verify-totp", {
      code: totpCode(key, Date.now() + 5 * 60_000)
    });
    expect(await failure(badCode)).toEqual({ status: 401, code: "INVALID_CODE" });
    expect((await row(id)).two_factor_enabled).toBe(false);

    const confirmed = await owner.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(confirmed.status).toBe(200);
    const active = await row(id);
    expect(active.two_factor_enabled).toBe(true);
    expect(active.verified).toBe(true);

    // Gap 1: every other session is gone; the owner keeps a (new) session.
    expect(await other.session()).toBeNull();
    expect(await meanwhile.session()).toBeNull();
    expect((await owner.session())?.user.id).toBe(id);
    expect(await sessionCount(id)).toBe(1);
    // Gap 2: remembered devices are forgotten.
    expect(await twoFactorRecords.rememberedDeviceCount(id)).toBe(0);

    const again = await owner.send("/two-factor/enable", { password: PASSWORD });
    expect(await failure(again)).toEqual({ status: 400, code: "TOTP_ALREADY_ENABLED" });

    const recorded = await audits(id);
    expect(recorded.map(({ action }) => action)).toEqual(["account.two_factor_enabled"]);
    const text = JSON.stringify(recorded);
    expect(text).not.toContain(key);
    for (const code of backupCodes) expect(text).not.toContain(code);
  });

  it("answers 404 for reading the secret again and for the email-code routes (gap 3)", async () => {
    const { email } = await account();
    const owner = await signedIn(email);
    await turnOn(owner);
    expect(DISABLED_AUTH_PATHS).toEqual([
      "/update-user",
      "/two-factor/get-totp-uri",
      "/two-factor/send-otp",
      "/two-factor/verify-otp"
    ]);
    for (const path of DISABLED_AUTH_PATHS) {
      const response = await owner.send(path, { password: PASSWORD, code: "123456" });
      expect(response.status, path).toBe(404);
      expect(await response.text()).not.toMatch(/otpauth|secret/i);
    }
  });
});

describe("the code step at sign-in (M12b)", () => {
  it("keeps no usable session until the right code, and a challenge works once", async () => {
    const { id, email } = await account();
    const { key } = await turnOn(await signedIn(email));

    const browser = await atCodeStep(email);
    expect(await browser.session()).toBeNull();
    expect(await browser.vehicles()).toBe(401);
    const challenge = browser.copy("two_factor");

    const wrong = await browser.send("/two-factor/verify-totp", { code: "000000" });
    expect(await failure(wrong)).toEqual({ status: 401, code: "INVALID_CODE" });
    expect(await browser.vehicles()).toBe(401);

    const right = await browser.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(right.status).toBe(200);
    expect(browser.has("two_factor")).toBe(false);
    expect((await browser.session())?.user.id).toBe(id);
    expect(await browser.vehicles()).toBe(200);

    // The same challenge can't be used twice.
    const reused = await challenge.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(await failure(reused)).toEqual({ status: 401, code: "INVALID_TWO_FACTOR_COOKIE" });
    expect(challenge.has("session_token")).toBe(false);
  });

  it("expires the code step after ten minutes", async () => {
    const { email } = await account();
    const { key } = await turnOn(await signedIn(email));
    const browser = await atCodeStep(email);
    tick(10 * 60_000 + 1_000);
    const late = await browser.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(await failure(late)).toEqual({ status: 401, code: "INVALID_TWO_FACTOR_COOKIE" });
    expect(await browser.session()).toBeNull();
  });

  it("refuses the code when access was withdrawn during the code step", async () => {
    const { id, email } = await account();
    const { key } = await turnOn(await signedIn(email));
    const browser = await atCodeStep(email);
    // The setup's own session is the only one.
    const sessionsBefore = await sessionCount(id);
    await administrative.pool.query(
      "update users set application_access_enabled = false where id = $1",
      [id]
    );
    const refused = await browser.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(await failure(refused)).toEqual({ status: 401, code: "SIGN_IN_NOT_ALLOWED" });
    expect(browser.has("session_token")).toBe(false);
    expect(await sessionCount(id)).toBe(sessionsBefore);
    // The challenge is gone too: restoring access does not revive it.
    await administrative.pool.query(
      "update users set application_access_enabled = true where id = $1",
      [id]
    );
    const revived = await browser.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(await failure(revived)).toEqual({ status: 401, code: "INVALID_TWO_FACTOR_COOKIE" });
    const backup = await atCodeStep(email);
    await administrative.pool.query(
      "update users set application_access_enabled = false where id = $1",
      [id]
    );
    const viaBackup = await backup.send("/two-factor/verify-backup-code", { code: "AAAAA-11111" });
    expect(await failure(viaBackup)).toEqual({ status: 401, code: "SIGN_IN_NOT_ALLOWED" });
  });

  it("makes another account's challenge and remembered device useless", async () => {
    const first = await account();
    const second = await account();
    const firstKeys = await turnOn(await signedIn(first.email));
    const secondKeys = await turnOn(await signedIn(second.email));

    // The first account's challenge with the second account's code.
    const firstStep = await atCodeStep(first.email);
    const crossed = await firstStep.send("/two-factor/verify-totp", {
      code: totpCode(secondKeys.key)
    });
    // Unless both codes happen to be equal (one in a million), the code is wrong.
    if (totpCode(secondKeys.key) !== totpCode(firstKeys.key))
      expect(await failure(crossed)).toEqual({ status: 401, code: "INVALID_CODE" });

    // The first account's remembered device does not skip the second account's code.
    const device = await atCodeStep(first.email);
    const remembered = await device.send("/two-factor/verify-totp", {
      code: totpCode(firstKeys.key),
      trustDevice: true
    });
    expect(remembered.status).toBe(200);
    expect(device.has("trust_device")).toBe(true);
    const shared = device.copy("trust_device");
    const secondSignIn = await shared.signIn(second.email);
    expect(await secondSignIn.json()).toMatchObject({ twoFactorRedirect: true });
    expect(shared.has("session_token")).toBe(false);
  });

  it("allows two typos without a limit, then 10 code checks a minute per client", async () => {
    const { id, email } = await account();
    const { key } = await turnOn(await signedIn(email));
    // The setup's own code check counts in the same window; start a new one.
    tick(61_000);
    const typo = await atCodeStep(email);
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect((await typo.send("/two-factor/verify-totp", { code: "000000" })).status).toBe(401);
    expect((await typo.send("/two-factor/verify-totp", { code: totpCode(key) })).status).toBe(200);

    // Seven more wrong codes in the same minute: still answered, then the rate limit.
    const next = await atCodeStep(email);
    for (let attempt = 0; attempt < 4; attempt += 1)
      expect((await next.send("/two-factor/verify-totp", { code: "000000" })).status).toBe(401);
    const last = await atCodeStep(email);
    for (let attempt = 0; attempt < 3; attempt += 1)
      expect((await last.send("/two-factor/verify-totp", { code: "000000" })).status).toBe(401);
    const limited = await last.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(limited.status).toBe(429);
    // A request the limiter stopped is not a failed code.
    expect((await row(id)).failed_verification_count).toBe(7);
    tick(61_000);
    expect((await last.send("/two-factor/verify-totp", { code: totpCode(key) })).status).toBe(200);
    expect((await row(id)).failed_verification_count).toBe(0);
  });

  it("ends a code step after five wrong codes and locks for 15 minutes after ten", async () => {
    const { id, email } = await account();
    const { key } = await turnOn(await signedIn(email));

    const first = await atCodeStep(email);
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect(
        await failure(await first.send("/two-factor/verify-totp", { code: "000000" }))
      ).toEqual({ status: 401, code: "INVALID_CODE" });
    const sixth = await first.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(await failure(sixth)).toEqual({
      status: 400,
      code: "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE"
    });
    expect(first.has("two_factor")).toBe(false);

    tick(61_000);
    const second = await atCodeStep(email);
    for (let attempt = 0; attempt < 5; attempt += 1)
      await second.send("/two-factor/verify-totp", { code: "000000" });
    expect((await row(id)).locked_until).not.toBeNull();

    tick(61_000);
    const locked = await atCodeStep(email);
    const refused = await locked.send("/two-factor/verify-totp", { code: totpCode(key) });
    expect(await failure(refused)).toEqual({ status: 429, code: "ACCOUNT_TEMPORARILY_LOCKED" });
    const backup = await locked.send("/two-factor/verify-backup-code", { code: "AAAAA-11111" });
    expect(await failure(backup)).toEqual({ status: 429, code: "ACCOUNT_TEMPORARILY_LOCKED" });
    expect(locked.has("session_token")).toBe(false);

    tick(15 * 60_000);
    const later = await atCodeStep(email);
    expect((await later.send("/two-factor/verify-totp", { code: totpCode(key) })).status).toBe(200);
    const cleared = await row(id);
    expect(cleared.failed_verification_count).toBe(0);
    expect(cleared.locked_until).toBeNull();
  });
});

describe("backup codes (M12b)", () => {
  it("signs in once per code, also when the same code is sent twice at the same time", async () => {
    const { id, email } = await account();
    const { codes } = await turnOn(await signedIn(email));

    const browser = await atCodeStep(email);
    const used = await browser.send("/two-factor/verify-backup-code", { code: codes[0] });
    expect(used.status).toBe(200);
    expect((await browser.session())?.user.id).toBe(id);
    expect(await backupCodesLeft(id)).toBe(9);

    const again = await atCodeStep(email);
    const reused = await again.send("/two-factor/verify-backup-code", { code: codes[0] });
    expect(await failure(reused)).toEqual({ status: 401, code: "INVALID_BACKUP_CODE" });

    const left = await atCodeStep(email);
    const right = await atCodeStep(email);
    const both = await Promise.all([
      left.send("/two-factor/verify-backup-code", { code: codes[1] }),
      right.send("/two-factor/verify-backup-code", { code: codes[1] })
    ]);
    expect(both.map(({ status }) => status).filter((status) => status === 200)).toHaveLength(1);
    expect([left.has("session_token"), right.has("session_token")].filter(Boolean)).toHaveLength(1);
    expect(await backupCodesLeft(id)).toBe(8);

    const recorded = (await audits(id)).map(({ action }) => action);
    expect(
      recorded.filter((action) => action === "account.two_factor_backup_code_used")
    ).toHaveLength(2);
    expect(JSON.stringify(await audits(id))).not.toContain(codes[0]!);
  });

  it("replaces every code only with the password", async () => {
    const { id, email } = await account();
    const owner = await signedIn(email);
    const { codes } = await turnOn(owner);

    const wrong = await owner.send("/two-factor/generate-backup-codes", {
      password: "Synthetic-wrong-000"
    });
    expect(await failure(wrong)).toEqual({ status: 400, code: "INVALID_PASSWORD" });
    const renewed = await owner.send("/two-factor/generate-backup-codes", { password: PASSWORD });
    expect(renewed.status).toBe(200);
    const fresh = ((await renewed.json()) as { backupCodes: string[] }).backupCodes;
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(codes[0]);

    const old = await atCodeStep(email);
    expect(
      await failure(await old.send("/two-factor/verify-backup-code", { code: codes[0] }))
    ).toEqual({ status: 401, code: "INVALID_BACKUP_CODE" });
    expect((await old.send("/two-factor/verify-backup-code", { code: fresh[0] })).status).toBe(200);
    expect((await audits(id)).map(({ action }) => action)).toContain(
      "account.two_factor_backup_codes_created"
    );
  });
});

describe("remembered devices (M12b)", () => {
  async function rememberedDevice(email: string, key: string): Promise<Browser> {
    const browser = await atCodeStep(email);
    const response = await browser.send("/two-factor/verify-totp", {
      code: totpCode(key),
      trustDevice: true
    });
    expect(response.status).toBe(200);
    expect(browser.has("trust_device")).toBe(true);
    return browser.copy("trust_device");
  }

  it("skips the code for 30 days on that device only", async () => {
    const { id, email } = await account();
    const { key } = await turnOn(await signedIn(email));
    const device = await rememberedDevice(email, key);

    const skipped = await device.signIn(email);
    expect(skipped.status).toBe(200);
    expect(await skipped.json()).not.toHaveProperty("twoFactorRedirect");
    expect((await device.session())?.user.id).toBe(id);
    await atCodeStep(email);

    tick(31 * 24 * 60 * 60_000);
    const expired = device.copy("trust_device");
    expect(await (await expired.signIn(email)).json()).toMatchObject({ twoFactorRedirect: true });
  });

  it("stops after a password change", async () => {
    const { id, email } = await account();
    const owner = await signedIn(email);
    const { key } = await turnOn(owner);
    const device = await rememberedDevice(email, key);
    const newPassword = "Synthetic-two-factor-456";
    const changed = await owner.send("/change-password", {
      currentPassword: PASSWORD,
      newPassword
    });
    expect(changed.status).toBe(200);
    expect(await twoFactorRecords.rememberedDeviceCount(id)).toBe(0);
    const after = await device.signIn(email, newPassword);
    expect(await after.json()).toMatchObject({ twoFactorRedirect: true });
  });

  it("stops after a password reset, which creates no session itself", async () => {
    const { id, email } = await account();
    const { key } = await turnOn(await signedIn(email));
    const device = await rememberedDevice(email, key);
    const anonymous = new Browser();
    expect(
      (
        await anonymous.send("/request-password-reset", {
          email,
          redirectTo: `${environment.APP_BASE_URL}/reset-password`
        })
      ).status
    ).toBe(200);
    await backgroundTasksSettled();
    const message = (await emails.list(email)).find(({ purpose }) => purpose === "password-reset");
    const link = await auth.handler(new Request(message!.actionUrl, { redirect: "manual" }));
    const token = new URL(link.headers.get("location")!, environment.APP_BASE_URL).searchParams.get(
      "token"
    );
    const newPassword = "Synthetic-two-factor-789";
    const reset = await anonymous.send("/reset-password", { newPassword, token });
    expect(reset.status).toBe(200);
    expect(anonymous.has("session_token")).toBe(false);
    expect(await twoFactorRecords.rememberedDeviceCount(id)).toBe(0);
    const after = await device.signIn(email, newPassword);
    expect(await after.json()).toMatchObject({ twoFactorRedirect: true });
  });

  it("stops after turning off and on again", async () => {
    const { id, email } = await account();
    const owner = await signedIn(email);
    const { key } = await turnOn(owner);
    const device = await rememberedDevice(email, key);

    const off = await owner.send("/two-factor/disable", { password: PASSWORD });
    expect(off.status).toBe(200);
    expect(await twoFactorRecords.rememberedDeviceCount(id)).toBe(0);
    tick(61_000);
    await turnOn(owner);
    const after = await device.signIn(email);
    expect(await after.json()).toMatchObject({ twoFactorRedirect: true });
  });
});

describe("turning two-factor sign-in off (M12b)", () => {
  it("needs the password, removes the secret and audits", async () => {
    const { id, email } = await account();
    const owner = await signedIn(email);
    const { key, codes } = await turnOn(owner);

    const wrong = await owner.send("/two-factor/disable", { password: "Synthetic-wrong-000" });
    expect(await failure(wrong)).toEqual({ status: 400, code: "INVALID_PASSWORD" });
    expect((await row(id)).two_factor_enabled).toBe(true);

    const off = await owner.send("/two-factor/disable", { password: PASSWORD });
    expect(off.status).toBe(200);
    const cleared = await row(id);
    expect(cleared.two_factor_enabled).toBe(false);
    expect(cleared.secret).toBeNull();
    expect((await owner.session())?.user.id).toBe(id);

    const plain = new Browser();
    expect(await (await plain.signIn(email)).json()).not.toHaveProperty("twoFactorRedirect");
    expect(plain.has("session_token")).toBe(true);

    const recorded = await audits(id);
    expect(recorded.map(({ action }) => action)).toEqual([
      "account.two_factor_enabled",
      "account.two_factor_disabled"
    ]);
    const text = JSON.stringify(recorded);
    expect(text).not.toContain(key);
    for (const code of codes) expect(text).not.toContain(code);
  });
});

describe("grants and export (migration 0022)", () => {
  it("lets only the web role use two_factors", async () => {
    const privileges = await administrative.pool.query<{
      role: string;
      select: boolean;
      insert: boolean;
      update: boolean;
      delete: boolean;
    }>(
      `select role,
              has_table_privilege(role, 'public.two_factors', 'select') as select,
              has_table_privilege(role, 'public.two_factors', 'insert') as insert,
              has_table_privilege(role, 'public.two_factors', 'update') as update,
              has_table_privilege(role, 'public.two_factors', 'delete') as delete
         from unnest(array['mboard_test_app', 'mboard_test_worker', 'public']) as role`
    );
    expect(privileges.rows).toEqual([
      { role: "mboard_test_app", select: true, insert: true, update: true, delete: true },
      { role: "mboard_test_worker", select: false, insert: false, update: false, delete: false },
      { role: "public", select: false, insert: false, update: false, delete: false }
    ]);
    const rls = await administrative.pool.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where oid = 'public.two_factors'::regclass"
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(false);

    const worker = createDatabase(workerUrl!);
    try {
      await expect(
        worker.pool.query("select secret from public.two_factors limit 1")
      ).rejects.toThrow(/permission denied/);
    } finally {
      await worker.pool.end();
    }
  });

  it("keeps the secret and the codes out of the data export", async () => {
    const { id, email } = await account();
    const { key, codes } = await turnOn(await signedIn(email));
    const stored = await row(id);
    const plan = await dataExportService.prepare({ userId: id, email, role: "member" });
    const text = JSON.stringify(plan.textEntries);
    expect(text).not.toContain(key);
    expect(text).not.toContain(stored.secret!);
    expect(text).not.toContain(stored.backup_codes!);
    for (const code of codes) expect(text).not.toContain(code);
    expect(text).not.toMatch(/backup_?codes|"secret"/i);
  });
});

describe("mboard-ops reset-two-factor (M12b)", () => {
  async function reset(email: string) {
    const client = await administrative.pool.connect();
    try {
      return await resetTwoFactor(client, email);
    } finally {
      client.release();
    }
  }

  it("turns two-factor off and signs everything out, keeping the password and data", async () => {
    const { id, email } = await account();
    const owner = await signedIn(email);
    const { key } = await turnOn(owner);
    const device = await atCodeStep(email);
    await device.send("/two-factor/verify-totp", { code: totpCode(key), trustDevice: true });
    await atCodeStep(email);
    const challenges = (
      await administrative.pool.query<{ identifier: string }>(
        "select identifier from verifications where value = $1 and identifier like '2fa-%'",
        [id]
      )
    ).rows.map(({ identifier }) => identifier);
    expect(challenges).toHaveLength(1);
    const password = await administrative.pool.query<{ password: string }>(
      "select password from accounts where user_id = $1",
      [id]
    );

    const result = await reset(`  ${email.toUpperCase()} `);
    expect(result).toEqual({
      kind: "reset",
      secrets: 1,
      sessions: 2,
      rememberedDevices: 1,
      pendingCodeSteps: 1
    });
    expect(await owner.session()).toBeNull();
    expect(await sessionCount(id)).toBe(0);
    const cleared = await row(id);
    expect(cleared.two_factor_enabled).toBe(false);
    expect(cleared.secret).toBeNull();
    const leftovers = await administrative.pool.query(
      "select 1 from verifications where value = $1 or identifier = any($2::text[])",
      [id, challenges.map((identifier) => `2fa-attempts-${identifier}`)]
    );
    expect(leftovers.rowCount).toBe(0);
    const unchanged = await administrative.pool.query<{ password: string }>(
      "select password from accounts where user_id = $1",
      [id]
    );
    expect(unchanged.rows).toEqual(password.rows);

    const plain = new Browser();
    expect(await (await plain.signIn(email)).json()).not.toHaveProperty("twoFactorRedirect");
    expect((await audits(id)).map(({ action }) => action)).toContain("account.two_factor_reset");
  });

  it("changes nothing for an unknown address or an account without two-factor", async () => {
    expect(await reset("nobody-here@example.invalid")).toEqual({ kind: "not_found" });
    const { id, email } = await account();
    await signedIn(email);
    expect(await reset(email)).toEqual({ kind: "not_enabled" });
    expect(await sessionCount(id)).toBe(1);
    expect((await audits(id)).map(({ action }) => action)).not.toContain(
      "account.two_factor_reset"
    );
  });

  it("repairs a half-finished turn-on (flag set, secret not confirmed)", async () => {
    const { id, email } = await account();
    const owner = await signedIn(email);
    expect((await owner.send("/two-factor/enable", { password: PASSWORD })).status).toBe(200);
    await administrative.pool.query("update users set two_factor_enabled = true where id = $1", [
      id
    ]);
    // Better Auth then refuses the app code: the account needs the recovery command.
    const stuck = await atCodeStep(email);
    expect(
      (await stuck.send("/two-factor/verify-totp", { code: "000000" })).status
    ).toBeGreaterThanOrEqual(400);
    const result = await reset(email);
    expect(result).toMatchObject({ kind: "reset", secrets: 1, pendingCodeSteps: 1 });
    expect(await (await new Browser().signIn(email)).json()).not.toHaveProperty(
      "twoFactorRedirect"
    );
  });
});

describe("no other route creates a session past the code step (M12b)", () => {
  it("keeps auto sign-in off after email verification", () => {
    expect(auth.options.emailVerification?.autoSignInAfterVerification).toBe(false);
    expect(auth.options.emailAndPassword?.requireEmailVerification).toBe(true);
  });
});
