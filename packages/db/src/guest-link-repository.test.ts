import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createGuestSecret, hashGuestSecret } from "./guest-link-repository";

describe("the secret of a guest link", () => {
  it("is 32 random bytes as base64url", () => {
    const secrets = Array.from({ length: 200 }, createGuestSecret);
    for (const secret of secrets) {
      expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(secret, "base64url")).toHaveLength(32);
    }
    expect(new Set(secrets).size).toBe(secrets.length);
  });

  it("is stored only as its SHA-256", () => {
    const hash = hashGuestSecret("secret");
    expect(hash).toBe(createHash("sha256").update("secret").digest("hex"));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashGuestSecret("secreT")).not.toBe(hash);
  });
});
