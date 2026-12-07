import "server-only";

import {
  ATTACHMENT_MAX_BYTES,
  galleryDownloadName,
  galleryPhotoDate,
  type GalleryAlbumRecord,
  type GalleryErrorCode,
  type GalleryPhotoRecord,
  type StorageUsage
} from "@mboard/domain";
import { z } from "zod";

import { apiError } from "./api";
import {
  contentDisposition,
  privateFileHeaders,
  readBoundedBody,
  UPLOAD_BODY_OVERHEAD_BYTES
} from "./attachment-http";

const GALLERY_ERRORS: Record<GalleryErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Not found." },
  invalid_album: { status: 400, message: "The album is not available for this vehicle." },
  invalid_photos: {
    status: 400,
    message: "One or more photos are not available for this vehicle."
  },
  invalid_cover: { status: 400, message: "The cover must be a photo in this album." },
  invalid_caption: {
    status: 400,
    message: "A caption can have up to 200 characters on one line."
  },
  invalid_album_name: {
    status: 400,
    message: "Give the album a name of up to 60 characters on one line."
  },
  duplicate_album_name: { status: 409, message: "You already have an album with that name." },
  no_photos: { status: 400, message: "Choose at least one photo." },
  too_many_photos: { status: 400, message: "Choose up to 100 photos at a time." },
  invalid_cursor: { status: 400, message: "The page position is not valid." },
  gallery_quota_exceeded: {
    status: 413,
    message: "Your gallery is full (500 MB). Delete photos to make room."
  },
  empty_file: { status: 400, message: "The file is empty." },
  file_too_large: { status: 413, message: "Photos can be at most 20 MB." },
  heic_unsupported: {
    status: 415,
    message:
      "HEIC photos aren't supported. Upload from your iPhone through the browser (it converts to JPEG), or export as JPEG."
  },
  unsupported_type: {
    status: 415,
    message: "Only JPEG, PNG and WebP photos can be uploaded."
  },
  invalid_image: { status: 415, message: "The photo could not be read." },
  image_dimensions_too_large: {
    status: 413,
    message: "The photo has too many pixels (at most 80 megapixels)."
  }
};

export function galleryErrorResponse(code: GalleryErrorCode): Response {
  const { status, message } = GALLERY_ERRORS[code];
  return apiError(status, code, message);
}

function photoBase(vehicleId: string, photoId: string): string {
  return `/api/v1/vehicles/${vehicleId}/gallery/photos/${photoId}`;
}

export function galleryThumbnailUrl(vehicleId: string, photoId: string): string {
  return `${photoBase(vehicleId, photoId)}/content?size=thumb`;
}

/**
 * The browser-facing photo: never storage keys, owners or checksums; of the EXIF block only the
 * capture date and the town (name and country code, never coordinates).
 */
export function galleryPhotoView(record: GalleryPhotoRecord) {
  const base = photoBase(record.vehicleId, record.id);
  return {
    id: record.id,
    vehicleId: record.vehicleId,
    caption: record.caption,
    takenLocal: record.takenLocal,
    place: record.place ? { name: record.place.name, countryCode: record.place.countryCode } : null,
    createdAt: record.createdAt.toISOString(),
    date: galleryPhotoDate(record),
    width: record.width,
    height: record.height,
    thumbnailWidth: record.thumbnailWidth,
    thumbnailHeight: record.thumbnailHeight,
    albumIds: record.albumIds,
    thumbnailUrl: `${base}/content?size=thumb`,
    fullUrl: `${base}/content?size=full`,
    downloadUrl: `${base}/content?size=full&download=1`
  };
}

export type GalleryPhotoView = ReturnType<typeof galleryPhotoView>;

export function galleryAlbumView(record: GalleryAlbumRecord) {
  return {
    id: record.id,
    name: record.name,
    photoCount: record.photoCount,
    coverPhotoId: record.coverPhotoId,
    cover: record.cover
      ? {
          photoId: record.cover.photoId,
          thumbnailUrl: galleryThumbnailUrl(record.vehicleId, record.cover.photoId),
          width: record.cover.thumbnailWidth,
          height: record.cover.thumbnailHeight
        }
      : null
  };
}

export type GalleryAlbumView = ReturnType<typeof galleryAlbumView>;

export function galleryUsageView(usage: StorageUsage) {
  return { usedBytes: usage.usedBytes, quotaBytes: usage.quotaBytes };
}

/** Hardened headers for a gallery image: inline unless downloaded, then a dated filename. */
export function galleryContentHeaders(record: GalleryPhotoRecord, download: boolean): Headers {
  return privateFileHeaders(
    "image/webp",
    contentDisposition(download ? "attachment" : "inline", galleryDownloadName(record))
  );
}

// Bodies stay bounded; the service applies the 1–100 rule with its own message.
const photoIds = z.array(z.uuid()).max(1000);

export const photoIdsSchema = z.object({ photoIds }).strict();
export const captionSchema = z.object({ caption: z.string().max(2000).nullable() }).strict();
export const albumCreateSchema = z.object({ name: z.string().max(500) }).strict();
export const albumUpdateSchema = z
  .object({ name: z.string().max(500).optional(), coverPhotoId: z.uuid().nullable().optional() })
  .strict()
  .refine((value) => value.name !== undefined || value.coverPhotoId !== undefined, {
    message: "Send a name or a cover."
  });

export type ParsedGalleryUpload =
  { ok: true; bytes: Uint8Array; albumId: string | null } | { ok: false; response: Response };

/** Reads a bounded multipart upload with one `file` and an optional `albumId`. */
export async function parseGalleryUpload(request: Request): Promise<ParsedGalleryUpload> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType))
    return {
      ok: false,
      response: apiError(400, "invalid_request", "Send the photo as multipart form data.")
    };
  const body = await readBoundedBody(
    request.body,
    request.headers.get("content-length"),
    ATTACHMENT_MAX_BYTES + UPLOAD_BODY_OVERHEAD_BYTES
  );
  if (!body.ok)
    return {
      ok: false,
      response:
        body.reason === "too_large"
          ? galleryErrorResponse("file_too_large")
          : apiError(400, "invalid_request", "A photo is required.")
    };
  let form: FormData;
  try {
    form = await new Response(body.bytes, { headers: { "content-type": contentType } }).formData();
  } catch {
    return { ok: false, response: apiError(400, "invalid_request", "The upload was malformed.") };
  }
  const files = form.getAll("file");
  const file = files[0];
  if (files.length !== 1 || !(file instanceof File))
    return { ok: false, response: apiError(400, "invalid_request", "Send one photo.") };
  const albumField = form.get("albumId");
  let albumId: string | null = null;
  if (typeof albumField === "string" && albumField !== "") {
    if (!z.uuid().safeParse(albumField).success)
      return { ok: false, response: galleryErrorResponse("invalid_album") };
    albumId = albumField;
  } else if (albumField !== null && typeof albumField !== "string")
    return { ok: false, response: apiError(400, "invalid_request", "Invalid album.") };
  if (file.size > ATTACHMENT_MAX_BYTES)
    return { ok: false, response: galleryErrorResponse("file_too_large") };
  return { ok: true, bytes: new Uint8Array(await file.arrayBuffer()), albumId };
}
