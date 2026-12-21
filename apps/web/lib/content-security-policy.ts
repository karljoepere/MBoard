/**
 * Milestone 12a: the content security policy of every MBoard page (pure). `/share` keeps its
 * stricter guest policy (`guest-page-rules.ts`); API routes and file downloads set their own
 * headers. Scripts run only with the request's nonce (Next.js adds it to its own scripts);
 * everything else loads only from MBoard itself — the app uses no third-party resource.
 */
export function appPagePolicy(nonce: string, development: boolean): string {
  return [
    "default-src 'self'",
    // React's development build needs eval; `next dev` reloads over a web socket.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    // Style attributes (React `style`, Recharts) cannot carry a nonce.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src 'self'${development ? " ws:" : ""}`,
    "manifest-src 'self'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join("; ");
}

/** Every response (next.config.ts); route-specific headers stay as they were. */
export const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "bluetooth=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "serial=()",
  "usb=()"
].join(", ");
