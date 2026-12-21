import { NextResponse, type NextRequest } from "next/server";

import { appPagePolicy } from "@/lib/content-security-policy";
import { guestPagePolicy } from "@/lib/guest-page-rules";

/**
 * A content security policy with a fresh nonce per request for every page (Next.js adds the
 * nonce it finds in the request's policy to its own scripts, so every page renders dynamically).
 * `/share` keeps its stricter guest policy. It only sets headers: each page decides who may see
 * it.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const development = process.env.NODE_ENV === "development";
  const policy =
    request.nextUrl.pathname === "/share"
      ? guestPagePolicy(nonce, development)
      : appPagePolicy(nonce, development);
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}

export const config = {
  // Pages only: API routes, the guest link and file routes under /share/ set their own policies,
  // and static files need none.
  matcher: [
    "/((?!api/|_next/static/|_next/image|share/|favicon\\.ico$|icon\\.svg$|icon-|apple-touch-icon|manifest\\.webmanifest$).*)"
  ]
};
