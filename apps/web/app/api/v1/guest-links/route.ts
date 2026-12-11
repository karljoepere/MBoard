import {
  guestLinkCreateSchema,
  guestLinkErrorResponse,
  guestLinkUrl,
  guestLinkView
} from "@/lib/server/guest-link-http";
import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { guestLinkService } from "@/lib/server/services";

const noParams = { params: Promise.resolve({}) };

/** The owner's guest links, newest first; never a secret or its hash. */
export async function GET(request: Request): Promise<Response> {
  const guard = await guardRoute(request, noParams, { mutation: false });
  if (!guard.ok) return guard.response;
  const links = await guestLinkService.list(guard.principal);
  return privateJson({ data: links.map(guestLinkView) });
}

/** Creates a link; `data.url` holds the secret and is returned only here. */
export async function POST(request: Request): Promise<Response> {
  const guard = await guardRoute(request, noParams, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, guestLinkCreateSchema);
  if (!body.ok) return body.response;
  const { include, ...input } = body.data;
  const result = await guestLinkService.create(guard.principal, { ...input, scope: include });
  if (!result.ok) return guestLinkErrorResponse(result.error);
  const { id, secret, expiresAt } = result.value;
  return privateJson(
    { data: { id, url: guestLinkUrl(secret), expiresAt: expiresAt.toISOString() } },
    { status: 201 }
  );
}
