/** Guest link constants and headers shared by the share routes, the page and proxy.ts (pure). */

export const GUEST_NEUTRAL_MESSAGE = "This link has expired or isn't valid.";

/** Scripts only with the request's nonce, everything else only from MBoard itself. */
export function guestPagePolicy(nonce: string, development: boolean): string {
  return [
    "default-src 'none'",
    // React's development build needs eval; `next dev` reloads over a web socket.
    `script-src 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src 'self'${development ? " ws:" : ""}`,
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'"
  ].join("; ");
}

/** For the neutral page and the redirect, which load nothing. */
export const GUEST_STATIC_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
