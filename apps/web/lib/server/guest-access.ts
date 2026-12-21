import "server-only";

import { hashGuestSecret } from "@mboard/db";
import type { ResolvedGuestLink } from "@mboard/domain";
import { getIP } from "better-auth/api";

import { auth } from "../auth";
import { GUEST_NEUTRAL_MESSAGE, GUEST_STATIC_POLICY } from "../guest-page-rules";
import { getServerEnvironment } from "./env";
import { guestViews } from "./services";

/**
 * Milestone 11b — guest access (ADR-025). The secret in `/share/<secret>` moves to an HttpOnly
 * cookie, and every request resolves it again, so revoking a link or its expiry works at once.
 */
export const GUEST_COOKIE = "mboard_share";

const MAX_COOKIE_SECONDS = 30 * 24 * 60 * 60;

// ---------------------------------------------------------------------------------------------
// Failed lookups

export const GUEST_FAILED_LOOKUP_MAX = 20;
export const GUEST_FAILED_LOOKUP_WINDOW_MS = 60_000;

/** Failed lookups per client in a fixed window, in this process's memory. */
export class FailedLookupLimiter {
  private readonly windows = new Map<string, { startedAt: number; failures: number }>();

  constructor(
    private readonly max = GUEST_FAILED_LOOKUP_MAX,
    private readonly windowMs = GUEST_FAILED_LOOKUP_WINDOW_MS
  ) {}

  blocked(client: string, now: number): boolean {
    const window = this.windows.get(client);
    return (
      window !== undefined && now - window.startedAt < this.windowMs && window.failures >= this.max
    );
  }

  failed(client: string, now: number): void {
    const window = this.windows.get(client);
    if (window && now - window.startedAt < this.windowMs) {
      window.failures += 1;
      return;
    }
    // Old windows go whenever a new one starts, so the map stays as small as the last minute.
    for (const [key, { startedAt }] of this.windows)
      if (now - startedAt >= this.windowMs) this.windows.delete(key);
    this.windows.set(client, { startedAt: now, failures: 1 });
  }

  clear(): void {
    this.windows.clear();
  }
}

// On `globalThis`, because pages and route handlers can be separate bundles of one process.
const shared = globalThis as { mboardGuestLookups?: FailedLookupLimiter };
export const guestLookupLimiter = (shared.mboardGuestLookups ??= new FailedLookupLimiter());

/**
 * The sign-in limiter's client IP. In production it is the address Caddy put in
 * X-Forwarded-For, trusted only from Caddy's fixed address (TRUSTED_PROXY_CIDRS, M12a); without a
 * trusted proxy there is none, and all clients share one bucket.
 */
function clientOf(headers: Headers): string {
  return getIP(headers, auth.options) ?? "no-trusted-ip";
}

// ---------------------------------------------------------------------------------------------
// Lookup

export type GuestLookup =
  | { kind: "valid"; link: ResolvedGuestLink }
  /** Unknown, expired, revoked, its vehicle archived, or no secret at all: never which. */
  | { kind: "invalid" }
  | { kind: "blocked" };

export async function lookupGuestLink(
  secret: string | null,
  headers: Headers
): Promise<GuestLookup> {
  if (secret === null) return { kind: "invalid" };
  const client = clientOf(headers);
  if (guestLookupLimiter.blocked(client, Date.now())) return { kind: "blocked" };
  // Any text is hashed and looked up, so a malformed secret takes as long as a wrong one.
  const link = await guestViews.resolve(hashGuestSecret(secret));
  if (link) return { kind: "valid", link };
  guestLookupLimiter.failed(client, Date.now());
  return { kind: "invalid" };
}

/** The secret in the request's guest cookie. */
export function guestCookieSecret(headers: Headers): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=", 2);
    if (name === GUEST_COOKIE && value) return value;
  }
  return null;
}

export function guestCookie(secret: string, expiresAt: Date, now: Date): string {
  const seconds = Math.floor((expiresAt.getTime() - now.getTime()) / 1000);
  return [
    `${GUEST_COOKIE}=${secret}`,
    "Path=/share",
    `Max-Age=${Math.min(MAX_COOKIE_SECONDS, Math.max(0, seconds))}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(getServerEnvironment().APP_BASE_URL.startsWith("https://") ? ["Secure"] : [])
  ].join("; ");
}

// ---------------------------------------------------------------------------------------------
// Responses

export function guestHeaders(): Headers {
  return new Headers({
    "cache-control": "private, no-store",
    "content-security-policy": GUEST_STATIC_POLICY,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow"
  });
}

const NEUTRAL_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="robots" content="noindex, nofollow">
<title>MBoard</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0d0f13;color:#f4f4f5;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{padding:1rem;text-align:center}
div{display:inline-flex;align-items:center;gap:.75rem;font-size:1.25rem;font-weight:800}
i{display:inline-block;width:.625rem;height:1.5rem;margin-right:.25rem;border-radius:.125rem;transform:skewX(-18deg)}
h1{margin:2rem 0 0;font-size:1.125rem;font-weight:600}
</style>
</head>
<body>
<main>
<div><span aria-hidden="true"><i style="background:#67b9ec"></i><i style="background:#2855a9"></i><i style="background:#de303b"></i></span>MBoard</div>
<h1>${GUEST_NEUTRAL_MESSAGE.replace("'", "&#39;")}</h1>
</main>
</body>
</html>
`;

/** The same page for every reason a link doesn't open. */
export function neutralResponse(lookup: Exclude<GuestLookup, { kind: "valid" }>): Response {
  const headers = guestHeaders();
  headers.set("content-type", "text/html; charset=utf-8");
  return new Response(NEUTRAL_PAGE, { status: lookup.kind === "blocked" ? 429 : 404, headers });
}
