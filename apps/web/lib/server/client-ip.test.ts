import { getIP } from "better-auth/api";
import { describe, expect, it } from "vitest";

import { clientIpOptions } from "./env";

/**
 * Better Auth's own client IP resolution with MBoard's options (M12a trusted proxy). When no
 * header is trusted, Better Auth answers `null` in production (one shared bucket) and the fixed
 * `127.0.0.1` under NODE_ENV=test, so these tests assert that the header value is not used.
 */
function clientIp(
  headers: Record<string, string>,
  environment: { TRUST_PROXY_HEADERS: boolean; TRUSTED_PROXY_CIDRS?: string }
): string | null {
  return getIP(new Headers(headers), {
    advanced: { ipAddress: clientIpOptions(environment) }
  } as Parameters<typeof getIP>[1]);
}

const proxied = { TRUST_PROXY_HEADERS: true, TRUSTED_PROXY_CIDRS: "10.240.12.10/32" };

describe("client IP behind the trusted proxy", () => {
  it("reads no header at all without a trusted proxy (one shared bucket)", () => {
    expect(
      clientIp(
        { "x-forwarded-for": "198.51.100.7", "x-real-ip": "198.51.100.8" },
        { TRUST_PROXY_HEADERS: false }
      )
    ).not.toMatch(/^198\.51\.100\./);
  });

  it("uses the address Caddy set, so two clients get two buckets", () => {
    expect(clientIp({ "x-forwarded-for": "198.51.100.7" }, proxied)).toBe("198.51.100.7");
    expect(clientIp({ "x-forwarded-for": "203.0.113.9" }, proxied)).toBe("203.0.113.9");
  });

  it("ignores addresses a client prepended in front of the proxy's entry", () => {
    // If a proxy ever appended instead of replacing, the right-most untrusted entry still wins.
    expect(clientIp({ "x-forwarded-for": "192.0.2.66, 198.51.100.7" }, proxied)).toBe(
      "198.51.100.7"
    );
    expect(clientIp({ "x-forwarded-for": "198.51.100.7, 10.240.12.10" }, proxied)).toBe(
      "198.51.100.7"
    );
  });

  it("never trusts x-real-ip", () => {
    expect(clientIp({ "x-real-ip": "198.51.100.8" }, proxied)).not.toBe("198.51.100.8");
  });
});
