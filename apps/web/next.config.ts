import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    const secretPageHeaders = [
      { key: "Cache-Control", value: "private, no-store, max-age=0" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Robots-Tag", value: "noindex, nofollow" }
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
      }
    ];
  },
  poweredByHeader: false,
  reactStrictMode: true
};

export default nextConfig;
