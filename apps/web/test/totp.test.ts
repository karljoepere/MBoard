import { describe, expect, it } from "vitest";

import { base32Decode, totpCode } from "./totp";

describe("test TOTP generator (RFC 6238)", () => {
  // RFC 6238 appendix B, SHA-1 seed "12345678901234567890", last six digits of the 8-digit codes.
  const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

  it("decodes base32", () => {
    expect(base32Decode(seed).toString("utf8")).toBe("12345678901234567890");
  });

  it.each([
    [59, "287082"],
    [1_111_111_109, "081804"],
    [1_111_111_111, "050471"],
    [1_234_567_890, "005924"],
    [2_000_000_000, "279037"],
    [20_000_000_000, "353130"]
  ])("matches the RFC vector at %i s", (seconds, code) => {
    expect(totpCode(seed, seconds * 1000)).toBe(code);
  });
});
