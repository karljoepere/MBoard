import { describe, expect, it } from "vitest";

import {
  BACKUP_CODES_FILE_NAME,
  LOW_BACKUP_CODES,
  backupCodesLine,
  backupCodesText,
  backupCodesWarning,
  cleanAuthenticatorCode,
  cleanBackupCode,
  codeStepFailure,
  groupSetupKey,
  setupKeyFromUri,
  twoFactorSettingsFailure
} from "./two-factor-presentation";

describe("two-factor code clean-up (M12b)", () => {
  it("accepts six digits typed or pasted with spaces, thin spaces or a dash", () => {
    expect(cleanAuthenticatorCode("123456")).toBe("123456");
    expect(cleanAuthenticatorCode(" 123 456 ")).toBe("123456");
    expect(cleanAuthenticatorCode("123\u00a0456")).toBe("123456");
    expect(cleanAuthenticatorCode("123\u2009456")).toBe("123456");
    expect(cleanAuthenticatorCode("123-456")).toBe("123456");
  });

  it("refuses anything that is not exactly six digits", () => {
    for (const input of ["", "12345", "1234567", "12345a", "١٢٣٤٥٦", "123 45"])
      expect(cleanAuthenticatorCode(input)).toBeNull();
  });

  it("keeps backup codes as issued and puts a missing dash back", () => {
    expect(cleanBackupCode("AbCdE-12345")).toBe("AbCdE-12345");
    expect(cleanBackupCode(" AbCdE 12345 ")).toBe("AbCdE-12345");
    expect(cleanBackupCode("AbCdE12345")).toBe("AbCdE-12345");
    expect(cleanBackupCode("AbCdE - 12345")).toBe("AbCdE-12345");
    for (const input of ["", "ABCDE-1234", "ABCDE-123456", "ABC!E-12345", "ABCDE--2345"])
      expect(cleanBackupCode(input)).toBeNull();
  });
});

describe("code step messages (M12b)", () => {
  it("lets the person retry a wrong code without restarting", () => {
    expect(codeStepFailure({ status: 401, code: "INVALID_CODE" }, "app")).toEqual({
      message: expect.stringMatching(/isn't right/),
      restart: false
    });
    expect(codeStepFailure({ status: 401, code: "INVALID_BACKUP_CODE" }, "backup").restart).toBe(
      false
    );
  });

  it("sends the person back to sign in again after too many attempts or an expired step", () => {
    const tooMany = codeStepFailure(
      { status: 400, code: "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" },
      "app"
    );
    expect(tooMany.restart).toBe(true);
    expect(tooMany.message).toMatch(/sign in again/i);
    const expired = codeStepFailure({ status: 401, code: "INVALID_TWO_FACTOR_COOKIE" }, "app");
    expect(expired.restart).toBe(true);
    expect(expired.message).toMatch(/sign in again/i);
  });

  it("says the code step is locked for 15 minutes", () => {
    const locked = codeStepFailure({ status: 429, code: "ACCOUNT_TEMPORARILY_LOCKED" }, "app");
    expect(locked.message).toMatch(/15 minutes/);
    expect(locked.restart).toBe(true);
  });

  it("restarts when access was withdrawn and explains rate limits and concurrent use", () => {
    expect(codeStepFailure({ status: 401, code: "SIGN_IN_NOT_ALLOWED" }, "app").restart).toBe(true);
    expect(codeStepFailure({ status: 429 }, "app").restart).toBe(false);
    expect(codeStepFailure({ status: 409, code: "CONFLICT" }, "backup").message).toMatch(
      /just used/
    );
    expect(codeStepFailure(null, "app").restart).toBe(false);
  });

  it("never echoes a code or password", () => {
    const messages = [
      "INVALID_CODE",
      "INVALID_BACKUP_CODE",
      "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE",
      "ACCOUNT_TEMPORARILY_LOCKED",
      "INVALID_TWO_FACTOR_COOKIE",
      "SIGN_IN_NOT_ALLOWED"
    ].map((code) => codeStepFailure({ status: 400, code }, "app").message);
    for (const message of messages) expect(message).not.toMatch(/\d{6}/);
  });
});

describe("Settings › Account two-factor wording (M12b)", () => {
  it("maps the settings errors to plain messages", () => {
    expect(twoFactorSettingsFailure({ status: 400, code: "INVALID_PASSWORD" })).toBe(
      "That password isn't right."
    );
    expect(twoFactorSettingsFailure({ status: 401, code: "INVALID_CODE" })).toMatch(/code/);
    expect(twoFactorSettingsFailure({ status: 429 })).toMatch(/Too many attempts/);
    expect(twoFactorSettingsFailure({ status: 401 })).toMatch(/Sign in again/);
    expect(twoFactorSettingsFailure(null)).toBe("That didn't work. Try again.");
  });

  it("reads the setup key from the otpauth URI and groups it in fours", () => {
    const uri =
      "otpauth://totp/MBoard%20(local):owner%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=MBoard%20(local)&digits=6&period=30";
    expect(setupKeyFromUri(uri)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(groupSetupKey("GEZDGNBVGY3TQOJQGE")).toBe("GEZD GNBV GY3T QOJQ GE");
    expect(setupKeyFromUri("https://example.test/?secret=GEZDGNBV")).toBeNull();
    expect(setupKeyFromUri("otpauth://totp/x?secret=not-base32")).toBeNull();
    expect(setupKeyFromUri("not a uri")).toBeNull();
  });

  it("counts backup codes and warns at three or fewer", () => {
    expect(LOW_BACKUP_CODES).toBe(3);
    expect(backupCodesLine(10)).toBe("10 unused backup codes");
    expect(backupCodesLine(1)).toBe("1 unused backup code");
    expect(backupCodesLine(0)).toBe("No unused backup codes left.");
    expect(backupCodesLine(null)).toMatch(/isn't available/);
    expect(backupCodesWarning(4)).toBeNull();
    expect(backupCodesWarning(3)).toMatch(/Only a few/);
    expect(backupCodesWarning(0)).toMatch(/Create new backup codes now/);
    expect(backupCodesWarning(null)).toBeNull();
  });

  it("writes the backup-code file with the date in Tallinn and one code per line", () => {
    const text = backupCodesText(["AAAAA-11111", "BBBBB-22222"], new Date("2026-12-21T22:30:00Z"));
    expect(text.split("\n")).toEqual([
      "MBoard backup codes",
      "Created 22 Dec 2026. Each code works once.",
      "Keep them somewhere other than your phone.",
      "",
      "AAAAA-11111",
      "BBBBB-22222",
      ""
    ]);
    expect(BACKUP_CODES_FILE_NAME).toBe("mboard-backup-codes.txt");
  });
});
