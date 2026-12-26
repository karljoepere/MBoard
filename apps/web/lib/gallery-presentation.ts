/** Presentation helpers for the Gallery (M10b; pure, shared by the server page and the client). */
import {
  GALLERY_ALBUMS_SHOWN,
  GALLERY_BULK_MAX,
  MEGABYTE,
  formatGalleryPlace
} from "@mboard/domain";

export { GALLERY_ALBUMS_SHOWN };

/** The browser-facing photo (the shape of `galleryPhotoView` in `server/gallery-http.ts`). */
export type GalleryPhotoItem = {
  id: string;
  vehicleId: string;
  caption: string | null;
  takenLocal: string | null;
  /** The town the photo was taken in (from EXIF GPS at upload), or `null`. */
  place: { name: string; countryCode: string } | null;
  createdAt: string;
  date: { kind: "taken" | "added"; date: string };
  width: number;
  height: number;
  thumbnailWidth: number;
  thumbnailHeight: number;
  albumIds: string[];
  thumbnailUrl: string;
  fullUrl: string;
  downloadUrl: string;
};

/** The browser-facing album (the shape of `galleryAlbumView`). */
export type GalleryAlbumItem = {
  id: string;
  name: string;
  photoCount: number;
  coverPhotoId: string | null;
  cover: { photoId: string; thumbnailUrl: string; width: number; height: number } | null;
};

export type GalleryUsageItem = { usedBytes: number; quotaBytes: number };

/** "118 MB of 500 MB used"; below one megabyte "Less than 1 MB used". */
export function galleryUsageLine(usage: GalleryUsageItem): string {
  if (usage.usedBytes < MEGABYTE) return "Less than 1 MB used";
  const quota = Math.round(usage.quotaBytes / MEGABYTE);
  const used = Math.min(Math.floor(usage.usedBytes / MEGABYTE), quota);
  return `${used} MB of ${quota} MB used`;
}

/** The share of the quota used, 0–1, for the usage bar. */
export function galleryUsageFraction(usage: GalleryUsageItem): number {
  if (usage.quotaBytes <= 0) return 1;
  return Math.min(1, Math.max(0, usage.usedBytes / usage.quotaBytes));
}

const dayFormatter = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

/** "12 Jul 2025" for a `YYYY-MM-DD` calendar date (no time zone is applied). */
export function formatGalleryDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : dayFormatter.format(parsed);
}

/** "Taken 12 Jul 2025" (capture date) or "Added 7 Dec 2026" (when it was uploaded). */
export function photoDateLabel(photo: Pick<GalleryPhotoItem, "date">): string {
  return `${photo.date.kind === "taken" ? "Taken" : "Added"} ${formatGalleryDay(photo.date.date)}`;
}

/** "Tartu, Estonia" for a photo with a place, else `null` (the viewer omits the line). */
export function photoPlaceLabel(photo: Pick<GalleryPhotoItem, "place">): string | null {
  return photo.place ? formatGalleryPlace(photo.place) : null;
}

export function photoCountLabel(count: number): string {
  return count === 1 ? "1 photo" : `${count} photos`;
}

/** An accessible name for a tile: the caption if any, then the date. */
export function photoAccessibleName(photo: Pick<GalleryPhotoItem, "caption" | "date">): string {
  const date = `${photo.date.kind === "taken" ? "taken" : "added"} ${formatGalleryDay(photo.date.date)}`;
  return `${photo.caption ?? "Photo"}, ${date}`;
}

export function deletePhotosQuestion(count: number): string {
  return count === 1
    ? "Delete this photo? It's removed from all albums."
    : `Delete ${count} photos? They're removed from all albums.`;
}

export function deleteAlbumQuestion(name: string): string {
  return `Delete the album "${name}"? The photos stay in your gallery.`;
}

/** At most this many photos can be selected (one bulk request). */
export const GALLERY_SELECTION_MAX = GALLERY_BULK_MAX;

/** Adds or removes an ID, never past the selection limit. */
export function toggleSelection(
  selected: readonly string[],
  id: string
): { selected: string[]; limited: boolean } {
  if (selected.includes(id))
    return { selected: selected.filter((entry) => entry !== id), limited: false };
  if (selected.length >= GALLERY_SELECTION_MAX) return { selected: [...selected], limited: true };
  return { selected: [...selected, id], limited: false };
}

/** Selects every loaded photo up to the limit (keeping the current selection first). */
export function selectAll(
  selected: readonly string[],
  loaded: readonly string[]
): { selected: string[]; limited: boolean } {
  const next = [...selected];
  for (const id of loaded) {
    if (next.includes(id)) continue;
    if (next.length >= GALLERY_SELECTION_MAX) return { selected: next, limited: true };
    next.push(id);
  }
  return { selected: next, limited: false };
}

/** The neighbouring photo IDs in the loaded list (for Prev/Next in the viewer). */
export function viewerNeighbours(
  ids: readonly string[],
  id: string
): { index: number; previous: string | null; next: string | null } {
  const index = ids.indexOf(id);
  if (index < 0) return { index, previous: null, next: null };
  return {
    index,
    previous: index > 0 ? (ids[index - 1] ?? null) : null,
    next: index < ids.length - 1 ? (ids[index + 1] ?? null) : null
  };
}

/** A `/gallery` URL with the given album, photo and upload state. */
export function galleryHref(state: {
  album?: string | null;
  photo?: string | null;
  upload?: boolean;
}): string {
  const params = new URLSearchParams();
  if (state.album) params.set("album", state.album);
  if (state.photo) params.set("photo", state.photo);
  if (state.upload) params.set("upload", "1");
  const query = params.toString();
  return query ? `/gallery?${query}` : "/gallery";
}

/** Messages for one upload row (server message for gallery codes, else a plain fallback). */
export function galleryUploadErrorMessage(code: string, serverMessage?: string): string {
  switch (code) {
    case "file_too_large":
      return "This photo is too large. Photos can be at most 20 MB.";
    case "heic_unsupported":
      return "HEIC photos aren't supported. Upload from your iPhone through the browser (it converts to JPEG), or export as JPEG.";
    case "unsupported_type":
      return "Only JPEG, PNG and WebP photos can be uploaded.";
    case "gallery_quota_exceeded":
      return "Your gallery is full (500 MB). Delete photos to make room.";
    case "empty_file":
      return "The file is empty.";
    case "network":
      return "The photo could not be sent. Check your connection and try again.";
    case "unauthorized":
      return "Sign in again to continue.";
    default:
      return serverMessage ?? "The photo could not be uploaded. Try again.";
  }
}
