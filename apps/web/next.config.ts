import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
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
  poweredByHeader: false,
  reactStrictMode: true
};

export default nextConfig;
