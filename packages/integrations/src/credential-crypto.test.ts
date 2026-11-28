import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  decryptCredential,
  encryptCredential,
  parseCredentialKeyring,
  redactCredentialFields
} from "./credential-crypto";

const encodedKey = randomBytes(32).toString("base64");
const keyring = parseCredentialKeyring(`1:${encodedKey}`, 1);
const context = {
  ownerId: "00000000-0000-4000-8000-000000000001",
  connectionId: "00000000-0000-4000-8000-000000000002",
  kind: "access_token" as const
};

describe("BMW credential encryption", () => {
  it("round trips with a unique nonce", () => {
    const first = encryptCredential("secret-token", context, keyring);
    const second = encryptCredential("secret-token", context, keyring);
    expect(first).not.toBe(second);
    expect(decryptCredential(first, context, keyring)).toBe("secret-token");
  });

  it("fails closed for tampering, wrong keys, and context mismatch", () => {
    const encrypted = encryptCredential("secret-token", context, keyring);
    const tampered = `${encrypted.slice(0, -1)}${encrypted.endsWith("A") ? "B" : "A"}`;
    const wrongKeyring = parseCredentialKeyring(`1:${randomBytes(32).toString("base64")}`, 1);
    expect(() => decryptCredential(tampered, context, keyring)).toThrow(/authentication/i);
    expect(() => decryptCredential(encrypted, context, wrongKeyring)).toThrow(/authentication/i);
    expect(() =>
      decryptCredential(encrypted, { ...context, ownerId: "another-owner" }, keyring)
    ).toThrow(/authentication/i);
  });

  it("redacts credential-shaped fields recursively", () => {
    expect(
      redactCredentialFields({ access_token: "secret", nested: { password: "secret", ok: 1 } })
    ).toEqual({ access_token: "[REDACTED]", nested: { password: "[REDACTED]", ok: 1 } });
  });
});
