import type { GuestFile } from "@mboard/db";
import { z } from "zod";

import { downloadHeaders, streamFrom } from "@/lib/server/attachment-http";
import { galleryContentHeaders } from "@/lib/server/gallery-http";
import { guestCookieSecret, lookupGuestLink, neutralResponse } from "@/lib/server/guest-access";
import { fileStorage, guestViews } from "@/lib/server/services";

type Context = { params: Promise<{ kind: string; id: string }> };

const paramsSchema = z.object({ kind: z.enum(["image", "photo", "document"]), id: z.uuid() });

function storageKey(file: GuestFile, size: string | null): string {
  if (file.kind !== "photo") return file.record.storageKey;
  return size === "thumb" ? file.record.thumbnailStorageKey : file.record.storageKey;
}

/**
 * A file the guest's link includes: the BMW image, a photo in one of its albums (`?size=thumb` or
 * `full`) or a document of a record it shows. Everything else is the same neutral 404.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const lookup = await lookupGuestLink(guestCookieSecret(request.headers), request.headers);
  if (lookup.kind !== "valid") return neutralResponse(lookup);
  const notFound = () => neutralResponse({ kind: "invalid" });
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const file = await guestViews.file(lookup.link, params.data.kind, params.data.id);
  if (!file) return notFound();
  const size = new URL(request.url).searchParams.get("size");
  const content = await fileStorage.readStream(storageKey(file, size));
  if (!content) return notFound();
  return new Response(streamFrom(content), {
    status: 200,
    headers:
      file.kind === "photo"
        ? galleryContentHeaders(file.record, false)
        : downloadHeaders(file.record, false)
  });
}
