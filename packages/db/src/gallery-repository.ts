import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  encodeGalleryCursor,
  galleryPlace,
  galleryQuotaDecision,
  GALLERY_TIME_ZONE,
  type AlbumUpdate,
  type GalleryAlbumRecord,
  type GalleryCursor,
  type GalleryErrorCode,
  type GalleryPage,
  type GalleryPhotoRecord,
  type GalleryRepositoryPort,
  type GalleryResult,
  type NewGalleryPhoto
} from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import { auditRecords, galleryAlbumPhotos, galleryAlbums, galleryPhotos, vehicles } from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];

class ResultAbort<T> extends Error {
  constructor(readonly result: GalleryResult<T>) {
    super("Gallery transaction aborted with a domain result.");
  }
}

function fail(error: GalleryErrorCode): { ok: false; error: GalleryErrorCode } {
  return { ok: false, error };
}

function databaseErrorDetails(error: unknown): { code?: string; constraint?: string } {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
    if (typeof current === "object" && "code" in current && typeof current.code === "string")
      return {
        code: current.code,
        ...("constraint" in current && typeof current.constraint === "string"
          ? { constraint: current.constraint }
          : {})
      };
    current = typeof current === "object" && "cause" in current ? current.cause : undefined;
  }
  return {};
}

async function ownerContext(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

/**
 * Serializes every gallery mutation of one owner: the quota reservation, caption, album and link
 * changes and deletes. Taken after the vehicle's share lock (the M5b order), so gallery writes
 * never deadlock with each other or with an archive of the vehicle.
 */
export async function lockOwnerGallery(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}:gallery`}, 0))`);
}

async function lockActiveVehicle(
  tx: Transaction,
  ownerId: string,
  vehicleId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ id: vehicles.id })
    .from(vehicles)
    .where(
      and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId), isNull(vehicles.archivedAt))
    )
    .for("share")
    .limit(1);
  return Boolean(row);
}

async function audit(
  tx: Transaction,
  input: {
    ownerId: string;
    vehicleId: string;
    action: string;
    entityType: "gallery_photo" | "gallery_album";
    entityId: string | null;
    summary: string;
  }
): Promise<void> {
  // Safe summaries only: counts, never captions, album names, storage keys or EXIF values.
  await tx.insert(auditRecords).values({
    ownerId: input.ownerId,
    actorUserId: input.ownerId,
    vehicleId: input.vehicleId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    safeSummary: input.summary
  });
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------------------------
// Ordering: coalesce(capture wall time, created time as Tallinn wall time) newest first, then the
// created time newest first, then id descending (domain `compareGalleryPhotos`).

const SORT_TIME = sql`coalesce(${galleryPhotos.takenLocal}, (${galleryPhotos.createdAt} at time zone ${GALLERY_TIME_ZONE}))`;
const ORDER = [desc(SORT_TIME), desc(galleryPhotos.createdAt), desc(galleryPhotos.id)] as const;

const photoColumns = {
  id: galleryPhotos.id,
  ownerId: galleryPhotos.ownerId,
  vehicleId: galleryPhotos.vehicleId,
  storageKey: galleryPhotos.storageKey,
  thumbnailStorageKey: galleryPhotos.thumbnailStorageKey,
  byteSize: galleryPhotos.byteSize,
  thumbnailByteSize: galleryPhotos.thumbnailByteSize,
  sha256: galleryPhotos.sha256,
  width: galleryPhotos.width,
  height: galleryPhotos.height,
  thumbnailWidth: galleryPhotos.thumbnailWidth,
  thumbnailHeight: galleryPhotos.thumbnailHeight,
  caption: galleryPhotos.caption,
  takenLocal: galleryPhotos.takenLocal,
  placeName: galleryPhotos.placeName,
  placeCountryCode: galleryPhotos.placeCountryCode,
  createdAt: galleryPhotos.createdAt,
  updatedAt: galleryPhotos.updatedAt,
  // Exact keyset values (microseconds), so the cursor never skips or repeats a photo.
  sortText: sql<string>`to_char(${SORT_TIME}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
  createdText: sql<string>`to_char(${galleryPhotos.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  albumIds: sql<
    string[]
  >`array(select ${galleryAlbumPhotos.albumId}::text from ${galleryAlbumPhotos} where ${galleryAlbumPhotos.ownerId} = ${galleryPhotos.ownerId} and ${galleryAlbumPhotos.vehicleId} = ${galleryPhotos.vehicleId} and ${galleryAlbumPhotos.photoId} = ${galleryPhotos.id} order by ${galleryAlbumPhotos.albumId})`
};

type PhotoRow = typeof galleryPhotos.$inferSelect & { albumIds: string[] };

/** `2025-07-12 14:03:22` (PostgreSQL text) → `2025-07-12T14:03:22`. */
function wallTime(value: string | null): string | null {
  if (value === null) return null;
  return value.replace(" ", "T").slice(0, 19);
}

function toPhotoRecord(row: PhotoRow): GalleryPhotoRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    storageKey: row.storageKey,
    thumbnailStorageKey: row.thumbnailStorageKey,
    byteSize: row.byteSize,
    thumbnailByteSize: row.thumbnailByteSize,
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    thumbnailWidth: row.thumbnailWidth,
    thumbnailHeight: row.thumbnailHeight,
    caption: row.caption,
    takenLocal: wallTime(row.takenLocal),
    place: galleryPlace(row.placeName, row.placeCountryCode),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    albumIds: Array.isArray(row.albumIds) ? [...row.albumIds] : []
  };
}

function inAlbum(albumId: string): SQL {
  return sql`exists (select 1 from ${galleryAlbumPhotos} where ${galleryAlbumPhotos.ownerId} = ${galleryPhotos.ownerId} and ${galleryAlbumPhotos.vehicleId} = ${galleryPhotos.vehicleId} and ${galleryAlbumPhotos.albumId} = ${albumId} and ${galleryAlbumPhotos.photoId} = ${galleryPhotos.id})`;
}

function scope(ownerId: string, vehicleId: string): SQL {
  return and(eq(galleryPhotos.ownerId, ownerId), eq(galleryPhotos.vehicleId, vehicleId)) as SQL;
}

type AlbumRow = {
  id: string;
  owner_id: string;
  vehicle_id: string;
  name: string;
  cover_photo_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  photo_count: number | string;
  effective_cover_id: string | null;
  cover_thumbnail_width: number | null;
  cover_thumbnail_height: number | null;
};

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toAlbumRecord(row: AlbumRow): GalleryAlbumRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    vehicleId: row.vehicle_id,
    name: row.name,
    coverPhotoId: row.cover_photo_id,
    photoCount: Number(row.photo_count),
    cover:
      row.effective_cover_id && row.cover_thumbnail_width && row.cover_thumbnail_height
        ? {
            photoId: row.effective_cover_id,
            thumbnailWidth: row.cover_thumbnail_width,
            thumbnailHeight: row.cover_thumbnail_height
          }
        : null,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at)
  };
}

/**
 * Albums with their photo count and the cover shown: the chosen cover, else the newest photo in
 * the album (gallery order), else none. Ordered by name ignoring case.
 */
async function readAlbums(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  albumId: string | null
): Promise<GalleryAlbumRecord[]> {
  const result = await tx.execute<AlbumRow>(sql`
    select a.id, a.owner_id, a.vehicle_id, a.name, a.cover_photo_id, a.created_at, a.updated_at,
      (select count(*)::int from gallery_album_photos l
        where l.owner_id = a.owner_id and l.vehicle_id = a.vehicle_id and l.album_id = a.id) as photo_count,
      c.id as effective_cover_id, c.thumbnail_width as cover_thumbnail_width,
      c.thumbnail_height as cover_thumbnail_height
    from gallery_albums a
    left join lateral (
      select p.id, p.thumbnail_width, p.thumbnail_height
      from gallery_photos p
      join gallery_album_photos l
        on l.owner_id = p.owner_id and l.vehicle_id = p.vehicle_id and l.photo_id = p.id
      where l.owner_id = a.owner_id and l.vehicle_id = a.vehicle_id and l.album_id = a.id
      order by coalesce(p.id = a.cover_photo_id, false) desc,
        coalesce(p.taken_local, p.created_at at time zone ${GALLERY_TIME_ZONE}) desc,
        p.created_at desc, p.id desc
      limit 1
    ) c on true
    where a.owner_id = ${ownerId} and a.vehicle_id = ${vehicleId}
      ${albumId ? sql`and a.id = ${albumId}` : sql``}
    order by lower(a.name), a.id`);
  return result.rows.map(toAlbumRecord);
}

async function readPhoto(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  photoId: string
): Promise<GalleryPhotoRecord | null> {
  const [row] = await tx
    .select(photoColumns)
    .from(galleryPhotos)
    .where(and(scope(ownerId, vehicleId), eq(galleryPhotos.id, photoId)))
    .limit(1);
  return row ? toPhotoRecord(row) : null;
}

/** The given photos of this owner and vehicle that exist (others are foreign or unknown). */
async function existingPhotoIds(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  photoIds: readonly string[]
): Promise<Array<{ id: string; storageKey: string; thumbnailStorageKey: string }>> {
  if (photoIds.length === 0) return [];
  return tx
    .select({
      id: galleryPhotos.id,
      storageKey: galleryPhotos.storageKey,
      thumbnailStorageKey: galleryPhotos.thumbnailStorageKey
    })
    .from(galleryPhotos)
    .where(and(scope(ownerId, vehicleId), inArray(galleryPhotos.id, [...photoIds])))
    .orderBy(asc(galleryPhotos.id));
}

async function albumExists(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  albumId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ id: galleryAlbums.id })
    .from(galleryAlbums)
    .where(
      and(
        eq(galleryAlbums.ownerId, ownerId),
        eq(galleryAlbums.vehicleId, vehicleId),
        eq(galleryAlbums.id, albumId)
      )
    )
    .limit(1);
  return Boolean(row);
}

export async function galleryUsedBytes(tx: Transaction, ownerId: string): Promise<number> {
  const [row] = await tx
    .select({
      used: sql<string>`coalesce(sum(${galleryPhotos.byteSize}::bigint + ${galleryPhotos.thumbnailByteSize}::bigint), 0)::bigint`
    })
    .from(galleryPhotos)
    .where(eq(galleryPhotos.ownerId, ownerId));
  return Number(row?.used ?? 0);
}

/**
 * Owner-scoped gallery persistence (Milestone 10b). Each method runs in one transaction with the
 * transaction-local RLS owner context and explicit owner/vehicle predicates; foreign or guessed
 * identifiers behave exactly like nonexistent ones.
 */
export class GalleryRepository implements GalleryRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async read<T>(ownerId: string, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return work(tx);
    });
  }

  /** A mutation: owner context, the vehicle's share lock, then the owner's gallery lock. */
  private async mutate<T>(
    ownerId: string,
    vehicleId: string,
    work: (tx: Transaction) => Promise<GalleryResult<T>>,
    mapError?: (details: { code?: string; constraint?: string }) => GalleryErrorCode | null
  ): Promise<GalleryResult<T>> {
    try {
      return await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
          throw new ResultAbort(fail("not_found"));
        await lockOwnerGallery(tx, ownerId);
        const result = await work(tx);
        if (!result.ok) throw new ResultAbort(result);
        return result;
      });
    } catch (error) {
      if (error instanceof ResultAbort) return error.result as GalleryResult<T>;
      const mapped = mapError?.(databaseErrorDetails(error));
      if (mapped) return fail(mapped);
      throw error;
    }
  }

  async usage(ownerId: string): Promise<number> {
    return this.read(ownerId, (tx) => galleryUsedBytes(tx, ownerId));
  }

  async albums(ownerId: string, vehicleId: string): Promise<GalleryAlbumRecord[]> {
    return this.read(ownerId, (tx) => readAlbums(tx, ownerId, vehicleId, null));
  }

  async photoCount(ownerId: string, vehicleId: string): Promise<number> {
    return this.read(ownerId, async (tx) => {
      const [row] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(galleryPhotos)
        .where(scope(ownerId, vehicleId));
      return Number(row?.count ?? 0);
    });
  }

  async listPhotos(
    ownerId: string,
    vehicleId: string,
    options: { albumId: string | null; after: GalleryCursor | null; limit: number }
  ): Promise<GalleryPage> {
    return this.read(ownerId, async (tx) => {
      const rows = await tx
        .select(photoColumns)
        .from(galleryPhotos)
        .where(
          and(
            scope(ownerId, vehicleId),
            options.albumId ? inAlbum(options.albumId) : undefined,
            options.after
              ? sql`(${SORT_TIME}, ${galleryPhotos.createdAt}, ${galleryPhotos.id}) < (${options.after.sortTime}::timestamp, ${options.after.createdAt}::timestamptz, ${options.after.id}::uuid)`
              : undefined
          )
        )
        .orderBy(...ORDER)
        .limit(options.limit + 1);
      const more = rows.length > options.limit;
      const page = more ? rows.slice(0, options.limit) : rows;
      const last = page.at(-1);
      return {
        photos: page.map(toPhotoRecord),
        nextCursor:
          more && last
            ? encodeGalleryCursor({
                sortTime: last.sortText,
                createdAt: last.createdText,
                id: last.id
              })
            : null
      };
    });
  }

  async positionOf(
    ownerId: string,
    vehicleId: string,
    albumId: string | null,
    photoId: string
  ): Promise<number | null> {
    return this.read(ownerId, async (tx) => {
      const [target] = await tx
        .select({ sortText: photoColumns.sortText, createdText: photoColumns.createdText })
        .from(galleryPhotos)
        .where(
          and(
            scope(ownerId, vehicleId),
            eq(galleryPhotos.id, photoId),
            albumId ? inAlbum(albumId) : undefined
          )
        )
        .limit(1);
      if (!target) return null;
      const [row] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(galleryPhotos)
        .where(
          and(
            scope(ownerId, vehicleId),
            albumId ? inAlbum(albumId) : undefined,
            sql`(${SORT_TIME}, ${galleryPhotos.createdAt}, ${galleryPhotos.id}) > (${target.sortText}::timestamp, ${target.createdText}::timestamptz, ${photoId}::uuid)`
          )
        );
      return Number(row?.count ?? 0);
    });
  }

  async findPhoto(
    ownerId: string,
    vehicleId: string,
    photoId: string
  ): Promise<GalleryPhotoRecord | null> {
    return this.read(ownerId, (tx) => readPhoto(tx, ownerId, vehicleId, photoId));
  }

  async findAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string
  ): Promise<GalleryAlbumRecord | null> {
    return this.read(
      ownerId,
      async (tx) => (await readAlbums(tx, ownerId, vehicleId, albumId))[0] ?? null
    );
  }

  async createPhoto(
    ownerId: string,
    vehicleId: string,
    input: NewGalleryPhoto,
    albumId: string | null,
    quotaBytes: number
  ): Promise<GalleryResult<GalleryPhotoRecord>> {
    return this.mutate(ownerId, vehicleId, async (tx) => {
      if (albumId && !(await albumExists(tx, ownerId, vehicleId, albumId)))
        return fail("invalid_album");
      const decision = galleryQuotaDecision(
        await galleryUsedBytes(tx, ownerId),
        input.byteSize,
        input.thumbnailByteSize,
        quotaBytes
      );
      if (!decision.ok) return fail("gallery_quota_exceeded");
      const [row] = await tx
        .insert(galleryPhotos)
        .values({ ownerId, vehicleId, ...input })
        .returning({ id: galleryPhotos.id });
      if (!row) throw new Error("Gallery photo insert did not return a row.");
      if (albumId)
        await tx
          .insert(galleryAlbumPhotos)
          .values({ ownerId, vehicleId, albumId, photoId: row.id });
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "gallery.photo_uploaded",
        entityType: "gallery_photo",
        entityId: row.id,
        summary: albumId
          ? "Owner uploaded a gallery photo into an album."
          : "Owner uploaded a gallery photo."
      });
      const record = await readPhoto(tx, ownerId, vehicleId, row.id);
      if (!record) throw new Error("Gallery photo missing after insert.");
      return { ok: true, value: record };
    });
  }

  async updateCaption(
    ownerId: string,
    vehicleId: string,
    photoId: string,
    caption: string | null
  ): Promise<GalleryResult<GalleryPhotoRecord>> {
    return this.mutate(ownerId, vehicleId, async (tx) => {
      const updated = await tx
        .update(galleryPhotos)
        .set({ caption, updatedAt: sql`now()` })
        .where(and(scope(ownerId, vehicleId), eq(galleryPhotos.id, photoId)))
        .returning({ id: galleryPhotos.id });
      if (updated.length === 0) return fail("not_found");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "gallery.caption_changed",
        entityType: "gallery_photo",
        entityId: photoId,
        summary:
          caption === null ? "Owner cleared a photo caption." : "Owner edited a photo caption."
      });
      const record = await readPhoto(tx, ownerId, vehicleId, photoId);
      if (!record) throw new Error("Gallery photo missing after update.");
      return { ok: true, value: record };
    });
  }

  async deletePhotos(
    ownerId: string,
    vehicleId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ deleted: number; storageKeys: string[] }>> {
    return this.mutate(ownerId, vehicleId, async (tx) => {
      // Every ID is validated before any change.
      const rows = await existingPhotoIds(tx, ownerId, vehicleId, photoIds);
      if (rows.length !== new Set(photoIds).size) return fail("invalid_photos");
      const ids = rows.map((row) => row.id);
      // Covers first: the cover FK must never point at a link that is about to disappear.
      await tx
        .update(galleryAlbums)
        .set({ coverPhotoId: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(galleryAlbums.ownerId, ownerId),
            eq(galleryAlbums.vehicleId, vehicleId),
            inArray(galleryAlbums.coverPhotoId, ids)
          )
        );
      await tx
        .delete(galleryAlbumPhotos)
        .where(
          and(
            eq(galleryAlbumPhotos.ownerId, ownerId),
            eq(galleryAlbumPhotos.vehicleId, vehicleId),
            inArray(galleryAlbumPhotos.photoId, ids)
          )
        );
      await tx
        .delete(galleryPhotos)
        .where(and(scope(ownerId, vehicleId), inArray(galleryPhotos.id, ids)));
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "gallery.photos_deleted",
        entityType: "gallery_photo",
        entityId: ids.length === 1 ? (ids[0] ?? null) : null,
        summary: `Owner deleted ${plural(ids.length, "gallery photo")}.`
      });
      return {
        ok: true,
        value: {
          deleted: ids.length,
          storageKeys: rows.flatMap((row) => [row.storageKey, row.thumbnailStorageKey])
        }
      };
    });
  }

  async createAlbum(
    ownerId: string,
    vehicleId: string,
    name: string
  ): Promise<GalleryResult<GalleryAlbumRecord>> {
    return this.mutate(
      ownerId,
      vehicleId,
      async (tx) => {
        const [row] = await tx
          .insert(galleryAlbums)
          .values({ ownerId, vehicleId, name })
          .returning({ id: galleryAlbums.id });
        if (!row) throw new Error("Gallery album insert did not return a row.");
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "gallery.album_created",
          entityType: "gallery_album",
          entityId: row.id,
          summary: "Owner created a gallery album."
        });
        const [album] = await readAlbums(tx, ownerId, vehicleId, row.id);
        if (!album) throw new Error("Gallery album missing after insert.");
        return { ok: true, value: album };
      },
      duplicateName
    );
  }

  async updateAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string,
    update: AlbumUpdate
  ): Promise<GalleryResult<GalleryAlbumRecord>> {
    return this.mutate(
      ownerId,
      vehicleId,
      async (tx) => {
        if (!(await albumExists(tx, ownerId, vehicleId, albumId))) return fail("not_found");
        if (update.coverPhotoId) {
          const [link] = await tx
            .select({ photoId: galleryAlbumPhotos.photoId })
            .from(galleryAlbumPhotos)
            .where(
              and(
                eq(galleryAlbumPhotos.ownerId, ownerId),
                eq(galleryAlbumPhotos.vehicleId, vehicleId),
                eq(galleryAlbumPhotos.albumId, albumId),
                eq(galleryAlbumPhotos.photoId, update.coverPhotoId)
              )
            )
            .limit(1);
          if (!link) return fail("invalid_cover");
        }
        const changes: { name?: string; coverPhotoId?: string | null } = {};
        if (update.name !== undefined) changes.name = update.name;
        if (update.coverPhotoId !== undefined) changes.coverPhotoId = update.coverPhotoId;
        if (Object.keys(changes).length > 0) {
          await tx
            .update(galleryAlbums)
            .set({ ...changes, updatedAt: sql`now()` })
            .where(
              and(
                eq(galleryAlbums.ownerId, ownerId),
                eq(galleryAlbums.vehicleId, vehicleId),
                eq(galleryAlbums.id, albumId)
              )
            );
          const parts = [
            changes.name !== undefined ? "renamed an album" : null,
            changes.coverPhotoId !== undefined
              ? changes.coverPhotoId === null
                ? "cleared an album cover"
                : "set an album cover"
              : null
          ].filter(Boolean);
          await audit(tx, {
            ownerId,
            vehicleId,
            action: "gallery.album_changed",
            entityType: "gallery_album",
            entityId: albumId,
            summary: `Owner ${parts.join(" and ")}.`
          });
        }
        const [album] = await readAlbums(tx, ownerId, vehicleId, albumId);
        if (!album) throw new Error("Gallery album missing after update.");
        return { ok: true, value: album };
      },
      duplicateName
    );
  }

  async deleteAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string
  ): Promise<GalleryResult<{ deleted: true }>> {
    return this.mutate(ownerId, vehicleId, async (tx) => {
      // The links cascade; the photos stay. The cover is cleared first so the cover FK never
      // points at a link being removed.
      await tx
        .update(galleryAlbums)
        .set({ coverPhotoId: null })
        .where(
          and(
            eq(galleryAlbums.ownerId, ownerId),
            eq(galleryAlbums.vehicleId, vehicleId),
            eq(galleryAlbums.id, albumId)
          )
        );
      const deleted = await tx
        .delete(galleryAlbums)
        .where(
          and(
            eq(galleryAlbums.ownerId, ownerId),
            eq(galleryAlbums.vehicleId, vehicleId),
            eq(galleryAlbums.id, albumId)
          )
        )
        .returning({ id: galleryAlbums.id });
      if (deleted.length === 0) return fail("not_found");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "gallery.album_deleted",
        entityType: "gallery_album",
        entityId: albumId,
        summary: "Owner deleted a gallery album; its photos stay in the gallery."
      });
      return { ok: true, value: { deleted: true } };
    });
  }

  async addToAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ added: number }>> {
    return this.mutate(ownerId, vehicleId, async (tx) => {
      if (!(await albumExists(tx, ownerId, vehicleId, albumId))) return fail("not_found");
      const rows = await existingPhotoIds(tx, ownerId, vehicleId, photoIds);
      if (rows.length !== new Set(photoIds).size) return fail("invalid_photos");
      // Idempotent: a photo already in the album is not an error.
      const inserted = await tx
        .insert(galleryAlbumPhotos)
        .values(rows.map((row) => ({ ownerId, vehicleId, albumId, photoId: row.id })))
        .onConflictDoNothing()
        .returning({ photoId: galleryAlbumPhotos.photoId });
      if (inserted.length > 0) {
        await tx
          .update(galleryAlbums)
          .set({ updatedAt: sql`now()` })
          .where(
            and(
              eq(galleryAlbums.ownerId, ownerId),
              eq(galleryAlbums.vehicleId, vehicleId),
              eq(galleryAlbums.id, albumId)
            )
          );
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "gallery.album_photos_added",
          entityType: "gallery_album",
          entityId: albumId,
          summary: `Owner added ${plural(inserted.length, "photo")} to an album.`
        });
      }
      return { ok: true, value: { added: inserted.length } };
    });
  }

  async removeFromAlbum(
    ownerId: string,
    vehicleId: string,
    albumId: string,
    photoIds: readonly string[]
  ): Promise<GalleryResult<{ removed: number }>> {
    return this.mutate(ownerId, vehicleId, async (tx) => {
      if (!(await albumExists(tx, ownerId, vehicleId, albumId))) return fail("not_found");
      const rows = await existingPhotoIds(tx, ownerId, vehicleId, photoIds);
      if (rows.length !== new Set(photoIds).size) return fail("invalid_photos");
      const ids = rows.map((row) => row.id);
      await tx
        .update(galleryAlbums)
        .set({ coverPhotoId: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(galleryAlbums.ownerId, ownerId),
            eq(galleryAlbums.vehicleId, vehicleId),
            eq(galleryAlbums.id, albumId),
            inArray(galleryAlbums.coverPhotoId, ids)
          )
        );
      const removed = await tx
        .delete(galleryAlbumPhotos)
        .where(
          and(
            eq(galleryAlbumPhotos.ownerId, ownerId),
            eq(galleryAlbumPhotos.vehicleId, vehicleId),
            eq(galleryAlbumPhotos.albumId, albumId),
            inArray(galleryAlbumPhotos.photoId, ids)
          )
        )
        .returning({ photoId: galleryAlbumPhotos.photoId });
      if (removed.length > 0)
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "gallery.album_photos_removed",
          entityType: "gallery_album",
          entityId: albumId,
          summary: `Owner removed ${plural(removed.length, "photo")} from an album; the photos stay in the gallery.`
        });
      return { ok: true, value: { removed: removed.length } };
    });
  }

  /**
   * Read-only inventory for `storage:verify`: every owner's gallery storage keys (full image and
   * thumbnail) and sizes, read with each owner's own RLS context through the runtime role.
   */
  async inventory(
    ownerIds: readonly string[]
  ): Promise<Array<{ storageKey: string; byteSize: number }>> {
    const result: Array<{ storageKey: string; byteSize: number }> = [];
    for (const ownerId of ownerIds) {
      const rows = await this.db.transaction(async (tx) => {
        await tx.execute(sql`set transaction read only`);
        await ownerContext(tx, ownerId);
        return tx
          .select({
            storageKey: galleryPhotos.storageKey,
            byteSize: galleryPhotos.byteSize,
            thumbnailStorageKey: galleryPhotos.thumbnailStorageKey,
            thumbnailByteSize: galleryPhotos.thumbnailByteSize
          })
          .from(galleryPhotos)
          .where(eq(galleryPhotos.ownerId, ownerId));
      });
      for (const row of rows)
        result.push(
          { storageKey: row.storageKey, byteSize: row.byteSize },
          { storageKey: row.thumbnailStorageKey, byteSize: row.thumbnailByteSize }
        );
    }
    return result;
  }
}

function duplicateName(details: { code?: string; constraint?: string }): GalleryErrorCode | null {
  return details.code === "23505" &&
    details.constraint === "gallery_albums_owner_vehicle_name_unique"
    ? "duplicate_album_name"
    : null;
}
