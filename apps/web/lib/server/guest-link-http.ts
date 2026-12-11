import "server-only";

import {
  GUEST_LINK_EXPIRY_DAYS,
  guestLinkIncludes,
  type GuestLinkErrorCode,
  type GuestLinkListItem
} from "@mboard/domain";
import { z } from "zod";

import { apiError } from "./api";
import { getServerEnvironment } from "./env";

const GUEST_LINK_ERRORS: Record<GuestLinkErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Not found." },
  invalid_name: {
    status: 400,
    message: "Give the link a name of up to 60 characters on one line."
  },
  invalid_album: {
    status: 400,
    message: "One or more albums are not available for this vehicle."
  },
  guest_link_active: {
    status: 409,
    message: "This link still works. Revoke it before you remove it."
  }
};

export function guestLinkErrorResponse(code: GuestLinkErrorCode): Response {
  const { status, message } = GUEST_LINK_ERRORS[code];
  return apiError(status, code, message);
}

/** Every choice is explicit; nothing is included by leaving it out. */
export const guestLinkCreateSchema = z
  .object({
    name: z.string().max(500),
    vehicleId: z.uuid(),
    expiresInDays: z.literal([...GUEST_LINK_EXPIRY_DAYS]),
    include: z
      .object({
        vin: z.boolean(),
        history: z.boolean(),
        maintenance: z.boolean(),
        modifications: z.boolean(),
        wheelsTires: z.boolean(),
        factory: z.boolean(),
        costs: z.boolean(),
        documents: z.boolean(),
        photoPlaces: z.boolean()
      })
      .strict(),
    albumIds: z.array(z.uuid()).max(200)
  })
  .strict();

/** The only time the secret leaves the server. */
export function guestLinkUrl(secret: string): string {
  return new URL(`/share/${secret}`, getServerEnvironment().APP_BASE_URL).toString();
}

export function guestLinkView(link: GuestLinkListItem) {
  return {
    id: link.id,
    vehicleId: link.vehicleId,
    vehicleModel: link.vehicleModel,
    name: link.name,
    status: link.status,
    include: link.scope,
    albumCount: link.albumCount,
    includes: guestLinkIncludes(link.scope, link.albumCount),
    expiresAt: link.expiresAt.toISOString(),
    revokedAt: link.revokedAt?.toISOString() ?? null,
    viewCount: link.viewCount,
    lastViewedAt: link.lastViewedAt?.toISOString() ?? null,
    createdAt: link.createdAt.toISOString()
  };
}
