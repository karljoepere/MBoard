import { guestLinkErrorResponse } from "@/lib/server/guest-link-http";
import { guardRoute, privateJson } from "@/lib/server/maintenance-routes";
import { guestLinkService } from "@/lib/server/services";

type Context = { params: Promise<{ linkId: string }> };

/** Removes an expired or revoked link from the list. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const guard = await guardRoute(request, context, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await guestLinkService.remove(guard.principal, guard.ids.linkId);
  if (!result.ok) return guestLinkErrorResponse(result.error);
  return privateJson({ data: { removed: true } });
}
