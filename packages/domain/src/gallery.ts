/**
 * Milestone 10b — the vehicle's private photo gallery (ADR-023). Pure rules only: limits, the
 * EXIF capture-time plausibility check, ordering and its keyset cursor, album cover resolution,
 * caption and album-name validation, bulk identifier limits, the gallery quota and the download
 * name. Persistence, processing and storage are ports in `gallery-service.ts`.
 */
import { MEGABYTE, quotaDecision, type QuotaDecision } from "./attachments";
import { MAINTENANCE_TIME_ZONE } from "./maintenance";

/** Stored bytes per owner for the gallery (full image + thumbnail), across every vehicle. */
export const GALLERY_QUOTA_BYTES = 500 * MEGABYTE;
/** Photos per page in the grid and the photos API (48 until M12c, owner's site sweep). */
export const GALLERY_PAGE_SIZE = 30;
/** Albums shown before "Show all albums (n)" (M12c). */
export const GALLERY_ALBUMS_SHOWN = 6;
/** At most this many photo IDs in one bulk request (add, remove, delete). */
export const GALLERY_BULK_MAX = 100;
/** At most this many files in one upload batch (a client-side rule; one photo per request). */
export const GALLERY_UPLOAD_BATCH_MAX = 20;
/** Thumbnails are WebP with this long edge (never upscaled). */
export const GALLERY_THUMBNAIL_LONG_EDGE = 480;
export const GALLERY_THUMBNAIL_QUALITY = 75;
export const GALLERY_ALBUM_NAME_MAX = 60;
export const GALLERY_CAPTION_MAX = 200;
/** Created times are ordered and shown as Europe/Tallinn wall time. */
export const GALLERY_TIME_ZONE = MAINTENANCE_TIME_ZONE;
/** Capture times before this wall time are implausible (camera clock never set). */
export const CAPTURE_TIME_EARLIEST = "1990-01-01T00:00:00";
/** A capture time more than this far past "now" is implausible (allows any time zone). */
export const CAPTURE_TIME_FUTURE_ALLOWANCE_MS = 86_400_000;

// ---------------------------------------------------------------------------------------------
// Capture time (EXIF DateTimeOriginal, fallback DateTimeDigitized)

const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/**
 * The wall-clock fields of an EXIF date as `YYYY-MM-DDTHH:mm:ss`. The EXIF parser builds the
 * Date from the camera's wall-clock fields with `Date.UTC`, so the UTC getters return them
 * unchanged; no time zone is applied or assumed. `null` for anything that is not a valid Date.
 */
export function exifWallTime(value: unknown): string | null {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  const year = value.getUTCFullYear();
  if (year < 0 || year > 9999) return null;
  return `${pad(year, 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}T${pad(
    value.getUTCHours()
  )}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`;
}

/** Whether a wall time is a real calendar time in the plausible range for `now`. */
export function plausibleCaptureTime(wallTime: string, now: Date): boolean {
  const match = WALL_TIME.exec(wallTime);
  if (!match) return false;
  const [, y, mo, d, h, mi, s] = match.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number
  ];
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return false;
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  if (new Date(asUtc).getUTCDate() !== d) return false;
  if (wallTime < CAPTURE_TIME_EARLIEST) return false;
  return asUtc <= now.getTime() + CAPTURE_TIME_FUTURE_ALLOWANCE_MS;
}

/** The two EXIF date fields the gallery may use; every other EXIF field is ignored. */
export type ExifCaptureCandidates = { dateTimeOriginal?: unknown; dateTimeDigitized?: unknown };

/**
 * The photo's capture time: `DateTimeOriginal`, else `DateTimeDigitized`, whichever is the first
 * plausible one (never the file's `DateTime`, which is a modification time). Implausible,
 * malformed or missing values give `null`; nothing here can fail an upload.
 */
export function captureTimeFromExif(candidates: ExifCaptureCandidates, now: Date): string | null {
  for (const value of [candidates.dateTimeOriginal, candidates.dateTimeDigitized]) {
    const wall = exifWallTime(value);
    if (wall && plausibleCaptureTime(wall, now)) return wall;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Ordering: coalesce(capture time, created time as Tallinn wall time) newest first, then created
// time newest first, then id (descending). The repository's SQL is authoritative; this mirrors it.

/** `YYYY-MM-DDTHH:mm:ss` of an instant in `timeZone`. */
export function zonedWallTime(instant: Date, timeZone = GALLERY_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`;
}

export type GalleryOrderFields = { takenLocal: string | null; createdAt: Date; id: string };

/** The wall time a photo sorts by: its capture time, else when it was added (Tallinn). */
export function gallerySortTime(photo: GalleryOrderFields): string {
  return photo.takenLocal ?? zonedWallTime(photo.createdAt);
}

/** Newest first; ties by newer created time, then by descending id. */
export function compareGalleryPhotos(a: GalleryOrderFields, b: GalleryOrderFields): number {
  const sortA = gallerySortTime(a);
  const sortB = gallerySortTime(b);
  if (sortA !== sortB) return sortA < sortB ? 1 : -1;
  const created = b.createdAt.getTime() - a.createdAt.getTime();
  if (created !== 0) return created;
  return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
}

// ---------------------------------------------------------------------------------------------
// Keyset cursor (opaque to the browser): the last row's sort time and created time with
// microseconds, exactly as PostgreSQL stores them, plus its id.

export type GalleryCursor = {
  /** Sort wall time, `YYYY-MM-DDTHH:mm:ss.ffffff`. */
  sortTime: string;
  /** Created instant in UTC, `YYYY-MM-DDTHH:mm:ss.ffffffZ`. */
  createdAt: string;
  id: string;
};

const CURSOR_PATTERN =
  /^g1_(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6})_(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Whether `YYYY-MM-DDTHH:mm:ss…` names a real calendar time. */
function realTime(text: string): boolean {
  const [y, mo, d, h, mi, s] = [
    text.slice(0, 4),
    text.slice(5, 7),
    text.slice(8, 10),
    text.slice(11, 13),
    text.slice(14, 16),
    text.slice(17, 19)
  ].map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return false;
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDate() === d;
}

/**
 * An opaque, URL-safe keyset cursor: the sort key of the last photo already shown. It carries no
 * owner, vehicle or album; the server always applies it to the caller's own list, so a forged
 * cursor can only move the position inside the caller's own photos.
 */
export function encodeGalleryCursor(cursor: GalleryCursor): string {
  return `g1_${cursor.sortTime}_${cursor.createdAt}_${cursor.id}`;
}

/** The sort key inside a cursor, or `null` when it is malformed (the API answers 400). */
export function decodeGalleryCursor(text: string): GalleryCursor | null {
  const match = CURSOR_PATTERN.exec(text);
  if (!match) return null;
  const [, sortTime, createdAt, id] = match;
  if (!sortTime || !createdAt || !id || !realTime(sortTime) || !realTime(createdAt)) return null;
  return { sortTime, createdAt, id };
}

// ---------------------------------------------------------------------------------------------
// Albums

/**
 * The cover an album shows: the chosen photo while it is in the album, else the newest photo of
 * the album (`memberIds` in gallery order, newest first), else none (a placeholder).
 */
export function resolveAlbumCover(
  chosenCoverId: string | null,
  memberIds: readonly string[]
): string | null {
  if (chosenCoverId !== null && memberIds.includes(chosenCoverId)) return chosenCoverId;
  return memberIds[0] ?? null;
}

/** C0/C1 controls and the line/paragraph separators. */
function hasControlCharacter(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029)
      return true;
  }
  return false;
}

function boundedText(input: string, maximum: number): string | null {
  const value = input.trim();
  const length = [...value].length;
  if (length < 1 || length > maximum || hasControlCharacter(value)) return null;
  return value;
}

/** A trimmed album name of 1–60 characters without control characters, or `null`. */
export function normalizeAlbumName(input: string): string | null {
  return boundedText(input, GALLERY_ALBUM_NAME_MAX);
}

/** Album names are unique per vehicle ignoring case (the database compares `lower(name)`). */
export function albumNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function albumNameTaken(
  name: string,
  existing: ReadonlyArray<{ id: string; name: string }>,
  exceptAlbumId: string | null = null
): boolean {
  const key = albumNameKey(name);
  return existing.some((album) => album.id !== exceptAlbumId && albumNameKey(album.name) === key);
}

/**
 * A caption: empty or blank clears it (`null`); otherwise trimmed, 1–200 characters, no control
 * characters. `undefined` marks an invalid caption.
 */
export function normalizeCaption(input: string | null): string | null | undefined {
  if (input === null || input.trim() === "") return null;
  return boundedText(input, GALLERY_CAPTION_MAX) ?? undefined;
}

// ---------------------------------------------------------------------------------------------
// Bulk identifiers

export type PhotoIdsResult =
  { ok: true; ids: string[] } | { ok: false; error: "no_photos" | "too_many_photos" };

/** 1–100 photo IDs; duplicates collapse (a repeated ID is the same photo). */
export function normalizePhotoIds(ids: readonly string[]): PhotoIdsResult {
  if (ids.length === 0) return { ok: false, error: "no_photos" };
  if (ids.length > GALLERY_BULK_MAX) return { ok: false, error: "too_many_photos" };
  return { ok: true, ids: [...new Set(ids)] };
}

// ---------------------------------------------------------------------------------------------
// Quota and naming

/** The gallery quota counts the full image and its thumbnail. */
export function galleryQuotaDecision(
  usedBytes: number,
  fullBytes: number,
  thumbnailBytes: number,
  quotaBytes: number
): QuotaDecision {
  return quotaDecision(usedBytes, fullBytes + thumbnailBytes, quotaBytes);
}

/** The calendar date a photo is shown with: taken (capture time) or added (Tallinn date). */
export function galleryPhotoDate(photo: { takenLocal: string | null; createdAt: Date }): {
  kind: "taken" | "added";
  date: string;
} {
  if (photo.takenLocal) return { kind: "taken", date: photo.takenLocal.slice(0, 10) };
  return { kind: "added", date: zonedWallTime(photo.createdAt).slice(0, 10) };
}

/** "MBoard photo 2025-07-12.webp" (the capture date, else the date it was added). */
export function galleryDownloadName(photo: { takenLocal: string | null; createdAt: Date }): string {
  return `MBoard photo ${galleryPhotoDate(photo).date}.webp`;
}
