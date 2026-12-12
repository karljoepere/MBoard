import { guestLinkErrorResponse } from "@/lib/server/guest-link-http";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { guestLinkService } from "@/lib/server/services";

type Context = { params: Promise<{ linkId: string }> };

/** Revokes a link: it stops working with the next request. Revoking it again succeeds. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await guestLinkService.revoke(guard.principal, guard.ids.linkId);
  if (!result.ok) return guestLinkErrorResponse(result.error);
  return privateJson({ data: { revoked: true } });
}
