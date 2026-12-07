/**
 * Browser calls for the Gallery (M10b). The server stays authoritative for the type (magic bytes),
 * size, processing, quota and ownership; the client refuses only an obviously empty or over-size
 * file and more than 20 files per batch before sending anything.
 */
import { ATTACHMENT_MAX_BYTES, GALLERY_UPLOAD_BATCH_MAX } from "@mboard/domain";

import type {
  GalleryAlbumItem,
  GalleryPhotoItem,
  GalleryUsageItem
} from "@/lib/gallery-presentation";

import { sendJson, vehicleApiPath, type SendResult } from "./maintenance-forms";

/** The picker's accept list (iPhone Safari converts HEIC to JPEG for it). */
export const GALLERY_ACCEPT = "image/jpeg,image/png,image/webp";

export const GALLERY_BATCH_MESSAGE = `Choose up to ${GALLERY_UPLOAD_BATCH_MAX} photos at a time.`;

export function checkUploadBatch(count: number): { ok: true } | { ok: false; message: string } {
  if (count === 0) return { ok: false, message: "Choose at least one photo." };
  if (count > GALLERY_UPLOAD_BATCH_MAX) return { ok: false, message: GALLERY_BATCH_MESSAGE };
  return { ok: true };
}

export function precheckPhoto(file: { size: number }): { ok: true } | { ok: false; code: string } {
  if (file.size === 0) return { ok: false, code: "empty_file" };
  if (file.size > ATTACHMENT_MAX_BYTES) return { ok: false, code: "file_too_large" };
  return { ok: true };
}

export type GalleryUploadOutcome =
  | { ok: true; photo: GalleryPhotoItem; usage: GalleryUsageItem | null }
  | { ok: false; code: string; message?: string };

/** Interprets the documented `{ data, meta } | { error }` upload response. */
export function galleryUploadOutcome(status: number, body: unknown): GalleryUploadOutcome {
  const payload = (body ?? {}) as {
    data?: GalleryPhotoItem;
    meta?: GalleryUsageItem;
    error?: { code?: string; message?: string };
  };
  if (status === 201 && payload.data?.id)
    return {
      ok: true,
      photo: payload.data,
      usage:
        payload.meta &&
        typeof payload.meta.usedBytes === "number" &&
        typeof payload.meta.quotaBytes === "number"
          ? { usedBytes: payload.meta.usedBytes, quotaBytes: payload.meta.quotaBytes }
          : null
    };
  if (status === 401) return { ok: false, code: "unauthorized" };
  const code = payload.error?.code ?? (status === 413 ? "file_too_large" : "error");
  return { ok: false, code, ...(payload.error?.message ? { message: payload.error.message } : {}) };
}

/** Uploads one photo (multipart `file`, optional `albumId`) with progress. */
export function uploadGalleryPhoto(
  input: { vehicleId: string; file: File; albumId: string | null },
  onProgress: (fraction: number) => void
): Promise<GalleryUploadOutcome> {
  const form = new FormData();
  form.set("file", input.file);
  if (input.albumId) form.set("albumId", input.albumId);
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open("POST", vehicleApiPath(input.vehicleId, "gallery", "photos"));
    request.responseType = "json";
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onload = () => resolve(galleryUploadOutcome(request.status, request.response));
    request.onerror = () => resolve({ ok: false, code: "network" });
    request.onabort = () => resolve({ ok: false, code: "network" });
    request.send(form);
  });
}

export type PhotoPage = { photos: GalleryPhotoItem[]; nextCursor: string | null };

/** The next page of all photos or of one album. */
export async function loadPhotoPage(
  vehicleId: string,
  options: { cursor: string | null; albumId: string | null }
): Promise<{ ok: true; page: PhotoPage } | { ok: false; message: string }> {
  const params = new URLSearchParams();
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.albumId) params.set("album", options.albumId);
  const query = params.toString();
  try {
    const response = await fetch(
      `${vehicleApiPath(vehicleId, "gallery", "photos")}${query ? `?${query}` : ""}`,
      { cache: "no-store" }
    );
    const payload = (await response.json().catch(() => null)) as { data?: PhotoPage } | null;
    if (!response.ok || !payload?.data)
      return { ok: false, message: "More photos could not be loaded. Try again." };
    return { ok: true, page: payload.data };
  } catch {
    return { ok: false, message: "More photos could not be loaded. Check your connection." };
  }
}

const gallery = (vehicleId: string, ...segments: string[]) =>
  vehicleApiPath(vehicleId, "gallery", ...segments);

export function updateCaption(
  vehicleId: string,
  photoId: string,
  caption: string | null
): Promise<SendResult<GalleryPhotoItem>> {
  return sendJson(gallery(vehicleId, "photos", photoId), "PATCH", { caption });
}

export function deletePhotos(
  vehicleId: string,
  photoIds: string[]
): Promise<SendResult<{ deleted: number }>> {
  return sendJson(gallery(vehicleId, "photos", "delete"), "POST", { photoIds });
}

export function createAlbum(
  vehicleId: string,
  name: string
): Promise<SendResult<GalleryAlbumItem>> {
  return sendJson(gallery(vehicleId, "albums"), "POST", { name });
}

export function updateAlbum(
  vehicleId: string,
  albumId: string,
  update: { name?: string; coverPhotoId?: string | null }
): Promise<SendResult<GalleryAlbumItem>> {
  return sendJson(gallery(vehicleId, "albums", albumId), "PATCH", update);
}

export function deleteAlbum(
  vehicleId: string,
  albumId: string
): Promise<SendResult<{ deleted: true }>> {
  return sendJson(gallery(vehicleId, "albums", albumId), "DELETE");
}

export function addToAlbum(
  vehicleId: string,
  albumId: string,
  photoIds: string[]
): Promise<SendResult<{ added: number }>> {
  return sendJson(gallery(vehicleId, "albums", albumId, "photos"), "POST", { photoIds });
}

export function removeFromAlbum(
  vehicleId: string,
  albumId: string,
  photoIds: string[]
): Promise<SendResult<{ removed: number }>> {
  return sendJson(gallery(vehicleId, "albums", albumId, "photos"), "DELETE", { photoIds });
}
