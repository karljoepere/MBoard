import {
  guestCookie,
  guestHeaders,
  lookupGuestLink,
  neutralResponse
} from "@/lib/server/guest-access";
import { guestViews } from "@/lib/server/services";

type Context = { params: Promise<{ secret: string }> };

/**
 * A guest link. A valid one counts a view and moves its secret into an HttpOnly cookie, then
 * redirects to `/share`, so the secret leaves the address bar.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const { secret } = await context.params;
  const lookup = await lookupGuestLink(secret, request.headers);
  if (lookup.kind !== "valid") return neutralResponse(lookup);
  await guestViews.recordView(lookup.link, { opened: true });
  const headers = guestHeaders();
  headers.set("location", "/share");
  headers.set("set-cookie", guestCookie(secret, lookup.link.expiresAt, new Date()));
  return new Response(null, { status: 303, headers });
}

/** Without this, Next.js would answer HEAD with GET and count a view. */
export async function HEAD(request: Request, context: Context): Promise<Response> {
  const { secret } = await context.params;
  const lookup = await lookupGuestLink(secret, request.headers);
  if (lookup.kind === "valid") return new Response(null, { status: 204, headers: guestHeaders() });
  const { status, headers } = neutralResponse(lookup);
  return new Response(null, { status, headers });
}
