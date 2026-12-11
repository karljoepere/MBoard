import { NextResponse, type NextRequest } from "next/server";

import { guestPagePolicy } from "@/lib/guest-page-rules";

/**
 * The guest page's content security policy with a nonce per request (Next.js adds the nonce it
 * finds in the request's policy to its own scripts). It only sets headers: the page itself decides
 * who may see it.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = guestPagePolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}

export const config = { matcher: "/share" };
