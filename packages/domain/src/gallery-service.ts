/**
 * Milestone 10b — gallery service (ADR-023). Resolves the owner's vehicle on every call, processes
 * one uploaded photo into a full image and a thumbnail, writes both files before the quota
 * transaction (deleting them if it refuses or fails) and deletes files only after the transaction
 * that removed their rows committed (the M5b pattern). The owner always comes from the principal.
 */
import {
  ATTACHMENT_MAX_BYTES,
  storedFileRemover,
  type AttachmentLogger,
  type FileStorage,
  type StorageUsage,
  type StoredFileRemover
} from "./attachments";
import {
  GALLERY_PAGE_SIZE,
  decodeGalleryCursor,
  normalizeAlbumName,
  normalizeCaption,
  normalizePhotoIds,
  type GalleryCursor
} from "./gallery";
import { galleryPlace, type GalleryPlace } from "./gallery-place";
import type { ApplicationPrincipal, GarageRepositoryPort, VehicleRecord } from "./vehicle-service";

/** Why a gallery upload is refused before anything is stored. */
export type GalleryRejectionCode =
  | "empty_file"
  | "file_too_large"
  | "heic_unsupported"
  | "unsupported_type"
  | "invalid_image"
  | "image_dimensions_too_large";

export type GalleryErrorCode =
  | GalleryRejectionCode
  | "not_found"
  | "invalid_album"
  | "invalid_photos"
  | "invalid_cover"
  | "invalid_caption"
  | "invalid_album_name"
  | "duplicate_album_name"
  | "no_photos"
  | "too_many_photos"
  | "invalid_cursor"
  | "gallery_quota_exceeded";

export type GalleryResult<T> = { ok: true; value: T } | { ok: false; error: GalleryErrorCode };

export type ProcessedImageFile = { bytes: Uint8Array; width: number; height: number };

/**
 * A decoded, re-encoded photo: never the original bytes, and of the EXIF block only the capture
 * date and the town derived from the GPS position (never the position itself).
 */
export type ProcessedGalleryPhoto = {
  full: ProcessedImageFile;
  thumbnail: ProcessedImageFile;
  /** SHA-256 of the stored full image. */
  sha256: string;
  /** Capture wall time `YYYY-MM-DDTHH:mm:ss` (no zone), or `null`. */
  takenLocal: string | null;
  /** The nearest town within 30 km of the EXIF GPS position, or `null`. No coordinates. */
  place: GalleryPlace | null;
};

export interface GalleryImageProcessorPort {
  process(
    bytes: Uint8Array
  ): Promise<
    { ok: true; value: ProcessedGalleryPhoto } | { ok: false; error: GalleryRejectionCode }
  >;
}

export type GalleryPhotoRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  /** Random storage keys; server-only, never returned to the browser. */
  storageKey: string;
  thumbnailStorageKey: string;
  byteSize: number;
  thumbnailByteSize: number;
  sha256: string;
  width: number;
  height: number;
  thumbnailWidth: number;
  thumbnailHeight: number;
  caption: string | null;
  takenLocal: string | null;
  /** The town the photo was taken in (from EXIF GPS at upload), or `null`. */
  place: GalleryPlace | null;
  createdAt: Date;
  updatedAt: Date;
  /** The albums of this vehicle the photo is in. */
  albumIds: string[];
};

export type GalleryAlbumRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  name: string;
  /** The chosen cover (always a photo in the album), or `null`. */
  coverPhotoId: string | null;
  photoCount: number;
  /** The cover shown: the chosen one, else the newest photo in the album, else `null`. */
  cover: { photoId: string; thumbnailWidth: number; thumbnailHeight: number } | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NewGalleryPhoto = {
  storageKey: string;
  thumbnailStorageKey: string;
  byteSize: number;
  thumbnailByteSize: number;
  sha256: string;
  width: number;
  height: number;
  thumbnailWidth: number;
  thumbnailHeight: number;
  takenLocal: string | null;
  /** Both set or both `null` (a database CHECK). */
  placeName: string | null;
  placeCountryCode: string | null;
};

export type GalleryPage = { photos: GalleryPhotoRecord[]; nextCursor: string | null };

export type AlbumUpdate = { name?: string; coverPhotoId?: string | null };

/**
 * Owner-scoped persistence. Every method sets the transaction-local RLS owner context, filters by
 * owner and vehicle explicitly and treats foreign or unknown IDs like nonexistent ones. Every
 * mutation takes the owner's gallery lock, which also serializes the quota.
 */
export interface GalleryRepositoryPort {
  usage(ownerId: string): Promise<number>;
  albums(ownerId: string, vehicleId: string): Promise<GalleryAlbumRecord[]>;
  photoCount(ownerId: string, vehicleId: string): Promise<number>;
  listPhotos(
    ownerId: string,
    vehicleId: string,
    options: { albumId: string | null; after: GalleryCursor | null; limit: number }
  ): Promise<GalleryPage>;
  /** How many photos come before it in the list (all photos or one album), or `null`. */
  positionOf(
    ownerId: string,
    vehicleId: string,
    albumId: string | null,
    photoId: string
  ): Promise<number | null>;
  findPhoto(
    ownerId: string,
    vehicleId: string,
    photoId: string
  ): Promise<GalleryPhotoRecord | null>;
  findAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string
  ): Promise<GalleryAlbumRecord | null>;
  /** Inserts the photo (and its album link) after the quota check under the owner's lock. */
  createPhoto(
    ownerId: string,
    vehicleId: string,
    input: NewGalleryPhoto,
    albumId: string | null,
    quotaBytes: number
  ): Promise<GalleryResult<GalleryPhotoRecord>>;
  updateCaption(
    ownerId: string,
    vehicleId: string,
    photoId: string,
    caption: string | null
  ): Promise<GalleryResult<GalleryPhotoRecord>>;
  /** Clears covers, removes links and rows in one transaction; returns the keys to delete. */
  deletePhotos(
    ownerId: string,
    vehicleId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ deleted: number; storageKeys: string[] }>>;
  createAlbum(
    ownerId: string,
    vehicleId: string,
    name: string
  ): Promise<GalleryResult<GalleryAlbumRecord>>;
  updateAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string,
    update: AlbumUpdate
  ): Promise<GalleryResult<GalleryAlbumRecord>>;
  deleteAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string
  ): Promise<GalleryResult<{ deleted: true }>>;
  addToAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ added: number }>>;
  /** Removes links (absent ones are ignored) and clears the cover if it leaves the album. */
  removeFromAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ removed: number }>>;
}

export type GalleryOverview = {
  usage: StorageUsage;
  albums: GalleryAlbumRecord[];
  photoCount: number;
  page: GalleryPage;
};

export type GalleryAlbumView = { album: GalleryAlbumRecord; page: GalleryPage };

const notFound = { ok: false, error: "not_found" } as const;

/** The stored place columns: both set from a valid place, else both `null`. */
function placeColumns(place: GalleryPlace | null): {
  placeName: string | null;
  placeCountryCode: string | null;
} {
  const valid = place ? galleryPlace(place.name, place.countryCode) : null;
  return { placeName: valid?.name ?? null, placeCountryCode: valid?.countryCode ?? null };
}

/** Owner-scoped gallery use cases. */
export class GalleryService {
  private readonly removeStoredFiles: StoredFileRemover;

  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly repository: GalleryRepositoryPort,
    private readonly storage: FileStorage,
    private readonly processor: GalleryImageProcessorPort,
    private readonly options: { quotaBytes: number; log: AttachmentLogger }
  ) {
    this.removeStoredFiles = storedFileRemover(storage, options.log);
  }

  get quotaBytes(): number {
    return this.options.quotaBytes;
  }

  private async ownedVehicle(
    principal: ApplicationPrincipal,
    vehicleId: string,
    forMutation: boolean
  ): Promise<VehicleRecord | null> {
    const vehicle = await this.garage.find(principal.userId, vehicleId);
    if (!vehicle || vehicle.ownerId !== principal.userId) return null;
    if (forMutation && vehicle.archivedAt !== null) return null;
    return vehicle;
  }

  async usage(principal: ApplicationPrincipal): Promise<StorageUsage> {
    return {
      usedBytes: await this.repository.usage(principal.userId),
      quotaBytes: this.options.quotaBytes
    };
  }

  /**
   * The first page of photos, enough pages to include `throughPhotoId` (a deep link), or the page
   * after `cursor`.
   */
  private async page(
    principal: ApplicationPrincipal,
    vehicleId: string,
    albumId: string | null,
    options: { cursor?: string | null; throughPhotoId?: string | null }
  ): Promise<GalleryResult<GalleryPage>> {
    let after: GalleryCursor | null = null;
    if (options.cursor) {
      after = decodeGalleryCursor(options.cursor);
      if (!after) return { ok: false, error: "invalid_cursor" };
    }
    let limit = GALLERY_PAGE_SIZE;
    if (!after && options.throughPhotoId) {
      const position = await this.repository.positionOf(
        principal.userId,
        vehicleId,
        albumId,
        options.throughPhotoId
      );
      if (position !== null)
        limit = Math.ceil((position + 1) / GALLERY_PAGE_SIZE) * GALLERY_PAGE_SIZE;
    }
    return {
      ok: true,
      value: await this.repository.listPhotos(principal.userId, vehicleId, {
        albumId,
        after,
        limit
      })
    };
  }

  /** Usage, albums, the photo count and the first page (or through a deep-linked photo). */
  async overview(
    principal: ApplicationPrincipal,
    vehicleId: string,
    throughPhotoId: string | null = null
  ): Promise<GalleryOverview | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const usage = await this.usage(principal);
    const albums = await this.repository.albums(principal.userId, vehicleId);
    const photoCount = await this.repository.photoCount(principal.userId, vehicleId);
    const page = await this.page(principal, vehicleId, null, { throughPhotoId });
    if (!page.ok) return null;
    return { usage, albums, photoCount, page: page.value };
  }

  /** The vehicle's albums (by name) with their counts and covers. */
  async albums(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<GalleryAlbumRecord[] | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    return this.repository.albums(principal.userId, vehicleId);
  }

  /** One album with its first page (or through a deep-linked photo). */
  async albumView(
    principal: ApplicationPrincipal,
    vehicleId: string,
    albumId: string,
    throughPhotoId: string | null = null
  ): Promise<GalleryAlbumView | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const album = await this.repository.findAlbum(principal.userId, vehicleId, albumId);
    if (!album) return null;
    const page = await this.page(principal, vehicleId, albumId, { throughPhotoId });
    if (!page.ok) return null;
    return { album, page: page.value };
  }

  /** A further page of all photos or of one album. */
  async photos(
    principal: ApplicationPrincipal,
    vehicleId: string,
    options: { cursor: string | null; albumId: string | null }
  ): Promise<GalleryResult<GalleryPage>> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return notFound;
    if (
      options.albumId &&
      !(await this.repository.findAlbum(principal.userId, vehicleId, options.albumId))
    )
      return notFound;
    return this.page(principal, vehicleId, options.albumId, { cursor: options.cursor });
  }

  async findPhoto(
    principal: ApplicationPrincipal,
    vehicleId: string,
    photoId: string
  ): Promise<GalleryPhotoRecord | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    return this.repository.findPhoto(principal.userId, vehicleId, photoId);
  }

  /** The stored full image or thumbnail of an owned photo, or `null` (also when missing). */
  async open(
    principal: ApplicationPrincipal,
    vehicleId: string,
    photoId: string,
    size: "thumb" | "full"
  ): Promise<{ record: GalleryPhotoRecord; content: AsyncIterable<Uint8Array> } | null> {
    const record = await this.findPhoto(principal, vehicleId, photoId);
    if (!record) return null;
    const key = size === "thumb" ? record.thumbnailStorageKey : record.storageKey;
    const content = await this.storage.readStream(key);
    if (!content) {
      this.options.log("gallery.file_missing");
      return null;
    }
    return { record, content };
  }

  /**
   * Processes one photo, writes the full image and the thumbnail, then inserts the row (and the
   * album link) under the owner's gallery lock and quota. Files written before a refused or
   * failed transaction are deleted, so a row never exists without its files.
   */
  async upload(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: { bytes: Uint8Array; albumId: string | null }
  ): Promise<GalleryResult<GalleryPhotoRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    if (input.bytes.length === 0) return { ok: false, error: "empty_file" };
    if (input.bytes.length > ATTACHMENT_MAX_BYTES) return { ok: false, error: "file_too_large" };
    if (
      input.albumId &&
      !(await this.repository.findAlbum(principal.userId, vehicleId, input.albumId))
    )
      return { ok: false, error: "invalid_album" };
    // Early refusal when the owner is already at the quota; the transaction re-checks exactly.
    const used = await this.repository.usage(principal.userId);
    if (used >= this.options.quotaBytes) return { ok: false, error: "gallery_quota_exceeded" };

    const processed = await this.processor.process(input.bytes);
    if (!processed.ok) return processed;
    const { full, thumbnail } = processed.value;

    const written: string[] = [];
    let result: GalleryResult<GalleryPhotoRecord>;
    try {
      const storageKey = await this.storage.put(full.bytes);
      written.push(storageKey);
      const thumbnailStorageKey = await this.storage.put(thumbnail.bytes);
      written.push(thumbnailStorageKey);
      result = await this.repository.createPhoto(
        principal.userId,
        vehicleId,
        {
          storageKey,
          thumbnailStorageKey,
          byteSize: full.bytes.length,
          thumbnailByteSize: thumbnail.bytes.length,
          sha256: processed.value.sha256,
          width: full.width,
          height: full.height,
          thumbnailWidth: thumbnail.width,
          thumbnailHeight: thumbnail.height,
          takenLocal: processed.value.takenLocal,
          ...placeColumns(processed.value.place)
        },
        input.albumId,
        this.options.quotaBytes
      );
    } catch (error) {
      await this.removeStoredFiles(written);
      throw error;
    }
    if (!result.ok) await this.removeStoredFiles(written);
    return result;
  }

  async updateCaption(
    principal: ApplicationPrincipal,
    vehicleId: string,
    photoId: string,
    caption: string | null
  ): Promise<GalleryResult<GalleryPhotoRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const normalized = normalizeCaption(caption);
    if (normalized === undefined) return { ok: false, error: "invalid_caption" };
    return this.repository.updateCaption(principal.userId, vehicleId, photoId, normalized);
  }

  /** Deletes photos (one or up to 100) and, after the commit, their files. */
  async deletePhotos(
    principal: ApplicationPrincipal,
    vehicleId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ deleted: number }>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const ids = normalizePhotoIds(photoIds);
    if (!ids.ok) return { ok: false, error: ids.error };
    const result = await this.repository.deletePhotos(principal.userId, vehicleId, ids.ids);
    if (!result.ok) return result;
    await this.removeStoredFiles(result.value.storageKeys);
    return { ok: true, value: { deleted: result.value.deleted } };
  }

  async createAlbum(
    principal: ApplicationPrincipal,
    vehicleId: string,
    name: string
  ): Promise<GalleryResult<GalleryAlbumRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const normalized = normalizeAlbumName(name);
    if (normalized === null) return { ok: false, error: "invalid_album_name" };
    return this.repository.createAlbum(principal.userId, vehicleId, normalized);
  }

  async updateAlbum(
    principal: ApplicationPrincipal,
    vehicleId: string,
    albumId: string,
    update: AlbumUpdate
  ): Promise<GalleryResult<GalleryAlbumRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const next: AlbumUpdate = {};
    if (update.name !== undefined) {
      const normalized = normalizeAlbumName(update.name);
      if (normalized === null) return { ok: false, error: "invalid_album_name" };
      next.name = normalized;
    }
    if (update.coverPhotoId !== undefined) next.coverPhotoId = update.coverPhotoId;
    return this.repository.updateAlbum(principal.userId, vehicleId, albumId, next);
  }

  /** Deletes the album and its links only; the photos stay in the gallery. */
  async deleteAlbum(
    principal: ApplicationPrincipal,
    vehicleId: string,
    albumId: string
  ): Promise<GalleryResult<{ deleted: true }>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.deleteAlbum(principal.userId, vehicleId, albumId);
  }

  async addToAlbum(
    principal: ApplicationPrincipal,
    vehicleId: string,
    albumId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ added: number }>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const ids = normalizePhotoIds(photoIds);
    if (!ids.ok) return { ok: false, error: ids.error };
    return this.repository.addToAlbum(principal.userId, vehicleId, albumId, ids.ids);
  }

  async removeFromAlbum(
    principal: ApplicationPrincipal,
    vehicleId: string,
    albumId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ removed: number }>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const ids = normalizePhotoIds(photoIds);
    if (!ids.ok) return { ok: false, error: ids.error };
    return this.repository.removeFromAlbum(principal.userId, vehicleId, albumId, ids.ids);
  }
}
