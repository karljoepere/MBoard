import { resolve } from "node:path";

import type { NextConfig } from "next";

import { PERMISSIONS_POLICY } from "./lib/content-security-policy";

// The production image (M12a) builds a standalone server; `next start` (CI E2E, local) does not.
const standalone = process.env.MBOARD_STANDALONE_BUILD === "1";
// The workspace root, so standalone tracing includes the shared packages (`pnpm` runs the build
// in apps/web).
const workspaceRoot = resolve(process.cwd(), "../..");

const nextConfig: NextConfig = {
  async headers() {
    // Every response (M12a). Listed first: a later rule for the same path and key wins, so the
    // stricter `no-referrer` of the routes below stays as it was.
    const everyResponse = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" }
    ];
    const secretPageHeaders = [
      { key: "Cache-Control", value: "private, no-store, max-age=0" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Robots-Tag", value: "noindex, nofollow" }
    ];
    // Guest links (M11b). The content security policy is set by proxy.ts and the share routes.
    const shareHeaders = [
      ...secretPageHeaders,
      { key: "X-Content-Type-Options", value: "nosniff" }
    ];
    return [
      { headers: everyResponse, source: "/:path*" },
      ...[
        "/login",
        "/forgot-password",
        "/reset-password",
        "/accept-invitation",
        "/dev/mailbox"
      ].map((source) => ({ headers: secretPageHeaders, source })),
      {
        headers: secretPageHeaders,
        source: "/api/auth/:path*"
      },
      {
        headers: secretPageHeaders,
        source: "/api/v1/:path*"
      },
      { headers: shareHeaders, source: "/share" },
      { headers: shareHeaders, source: "/share/:path*" }
    ];
  },
  // `next dev` prints request URLs; a guest link's URL is its secret.
  logging: { incomingRequests: { ignore: [/^\/share\//] } },
  ...(standalone ? { output: "standalone" as const } : {}),
  outputFileTracingRoot: workspaceRoot,
  turbopack: { root: workspaceRoot },
  poweredByHeader: false,
  reactStrictMode: true
};

export default nextConfig;
