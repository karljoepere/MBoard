import { createHash, randomBytes } from "node:crypto";

import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  buildGuestView,
  decodeGalleryCursor,
  guestDocumentAllowed,
  guestLinkIncludes,
  guestLinkStatus,
  localCalendarDate,
  type AttachmentRecord,
  type GalleryPhotoRecord,
  type GuestLinkErrorCode,
  type GuestLinkRecord,
  type GuestLinkRepositoryPort,
  type GuestLinkResult,
  type GuestView,
  type NewGuestLink,
  type ResolvedGuestLink
} from "@mboard/domain";

import { AttachmentRepository } from "./attachment-repository";
import { transactionScopedDatabase, type MBoardDatabase, type MBoardTransaction } from "./client";
import { ExpenseStatisticsRepository } from "./expense-statistics-repository";
import { FactoryRepository } from "./factory-repository";
import { GalleryRepository } from "./gallery-repository";
import { MaintenanceRepository } from "./maintenance-repository";
import { ModificationRepository } from "./modification-repository";
import { OdometerRepository } from "./repositories";
import { auditRecords, galleryAlbums, guestLinkAlbums, guestLinks, vehicles } from "./schema";
import { TireRepository } from "./tire-repository";

/** 32 random bytes as base64url: the part of a guest link after `/share/`. */
export function createGuestSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** The only form of the secret that is ever stored: lower-case hex SHA-256. */
export function hashGuestSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

async function ownerContext(tx: MBoardTransaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

function violatedConstraint(error: unknown): string | undefined {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
    if (
      typeof current === "object" &&
      "constraint" in current &&
      typeof current.constraint === "string"
    )
      return current.constraint;
    current = typeof current === "object" && "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

function fail(error: GuestLinkErrorCode): { ok: false; error: GuestLinkErrorCode } {
  return { ok: false, error };
}

const scopeColumns = {
  vin: guestLinks.includeVin,
  history: guestLinks.includeHistory,
  maintenance: guestLinks.includeMaintenance,
  modifications: guestLinks.includeModifications,
  wheelsTires: guestLinks.includeWheelsTires,
  factory: guestLinks.includeFactory,
  costs: guestLinks.includeCosts,
  documents: guestLinks.includeDocuments,
  photoPlaces: guestLinks.includePhotoPlaces
};

/** Milestone 11b: an owner's guest links (ADR-025). */
export class GuestLinkRepository implements GuestLinkRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async audit(
    tx: MBoardTransaction,
    input: { ownerId: string; vehicleId: string; linkId: string; action: string; summary: string }
  ): Promise<void> {
    // The name and the choices only, never the secret or its hash.
    await tx.insert(auditRecords).values({
      ownerId: input.ownerId,
      actorUserId: input.ownerId,
      vehicleId: input.vehicleId,
      action: input.action,
      entityType: "guest_link",
      entityId: input.linkId,
      safeSummary: input.summary
    });
  }

  async list(ownerId: string): Promise<GuestLinkRecord[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const rows = await tx
        .select({
          id: guestLinks.id,
          vehicleId: guestLinks.vehicleId,
          vehicleModel: vehicles.model,
          vehicleArchivedAt: vehicles.archivedAt,
          name: guestLinks.name,
          ...scopeColumns,
          expiresAt: guestLinks.expiresAt,
          revokedAt: guestLinks.revokedAt,
          viewCount: guestLinks.viewCount,
          lastViewedAt: guestLinks.lastViewedAt,
          createdAt: guestLinks.createdAt
        })
        .from(guestLinks)
        .innerJoin(
          vehicles,
          and(eq(vehicles.ownerId, guestLinks.ownerId), eq(vehicles.id, guestLinks.vehicleId))
        )
        .where(eq(guestLinks.ownerId, ownerId))
        .orderBy(desc(guestLinks.createdAt), desc(guestLinks.id));
      const albums = await tx
        .select({ linkId: guestLinkAlbums.guestLinkId, count: count() })
        .from(guestLinkAlbums)
        .where(eq(guestLinkAlbums.ownerId, ownerId))
        .groupBy(guestLinkAlbums.guestLinkId);
      const albumCounts = new Map(albums.map((row) => [row.linkId, row.count]));
      return rows.map((row) => ({
        id: row.id,
        vehicleId: row.vehicleId,
        vehicleModel: row.vehicleModel,
        vehicleArchived: row.vehicleArchivedAt !== null,
        name: row.name,
        scope: {
          vin: row.vin,
          history: row.history,
          maintenance: row.maintenance,
          modifications: row.modifications,
          wheelsTires: row.wheelsTires,
          factory: row.factory,
          costs: row.costs,
          documents: row.documents,
          photoPlaces: row.photoPlaces
        },
        albumCount: albumCounts.get(row.id) ?? 0,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        viewCount: row.viewCount,
        lastViewedAt: row.lastViewedAt,
        createdAt: row.createdAt
      }));
    });
  }

  async create(
    ownerId: string,
    input: NewGuestLink
  ): Promise<GuestLinkResult<{ id: string; secret: string }>> {
    const secret = createGuestSecret();
    try {
      return await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        const [vehicle] = await tx
          .select({ id: vehicles.id })
          .from(vehicles)
          .where(
            and(
              eq(vehicles.ownerId, ownerId),
              eq(vehicles.id, input.vehicleId),
              isNull(vehicles.archivedAt)
            )
          )
          .for("share")
          .limit(1);
        if (!vehicle) return fail("not_found");
        if (input.albumIds.length > 0) {
          const albums = await tx
            .select({ id: galleryAlbums.id })
            .from(galleryAlbums)
            .where(
              and(
                eq(galleryAlbums.ownerId, ownerId),
                eq(galleryAlbums.vehicleId, input.vehicleId),
                inArray(galleryAlbums.id, input.albumIds)
              )
            );
          if (albums.length !== input.albumIds.length) return fail("invalid_album");
        }
        const { scope } = input;
        const [row] = await tx
          .insert(guestLinks)
          .values({
            ownerId,
            vehicleId: input.vehicleId,
            name: input.name,
            tokenHash: hashGuestSecret(secret),
            includeVin: scope.vin,
            includeFactory: scope.factory,
            includeHistory: scope.history,
            includeMaintenance: scope.maintenance,
            includeModifications: scope.modifications,
            includeWheelsTires: scope.wheelsTires,
            includeCosts: scope.costs,
            includeDocuments: scope.documents,
            includePhotoPlaces: scope.photoPlaces,
            expiresAt: input.expiresAt,
            createdByUserId: ownerId,
            createdAt: input.createdAt,
            updatedAt: input.createdAt
          })
          .returning({ id: guestLinks.id });
        if (!row) throw new Error("The guest link was not created.");
        if (input.albumIds.length > 0)
          await tx.insert(guestLinkAlbums).values(
            input.albumIds.map((albumId) => ({
              ownerId,
              vehicleId: input.vehicleId,
              guestLinkId: row.id,
              albumId
            }))
          );
        await this.audit(tx, {
          ownerId,
          vehicleId: input.vehicleId,
          linkId: row.id,
          action: "guest_link.created",
          summary: `Owner created the share link "${input.name}" (${guestLinkIncludes(scope, input.albumIds.length)}).`
        });
        return { ok: true, value: { id: row.id, secret } };
      });
    } catch (error) {
      // An album deleted between the check and the insert.
      if (violatedConstraint(error) === "guest_link_albums_album_fk") return fail("invalid_album");
      throw error;
    }
  }

  private async lockLink(tx: MBoardTransaction, ownerId: string, linkId: string) {
    const [row] = await tx
      .select({
        id: guestLinks.id,
        vehicleId: guestLinks.vehicleId,
        name: guestLinks.name,
        expiresAt: guestLinks.expiresAt,
        revokedAt: guestLinks.revokedAt
      })
      .from(guestLinks)
      .where(and(eq(guestLinks.ownerId, ownerId), eq(guestLinks.id, linkId)))
      .for("update")
      .limit(1);
    return row;
  }

  async revoke(ownerId: string, linkId: string, now: Date): Promise<GuestLinkResult<true>> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const link = await this.lockLink(tx, ownerId, linkId);
      if (!link) return fail("not_found");
      if (link.revokedAt !== null) return { ok: true, value: true };
      await tx
        .update(guestLinks)
        .set({ revokedAt: now, updatedAt: now })
        .where(and(eq(guestLinks.ownerId, ownerId), eq(guestLinks.id, linkId)));
      await this.audit(tx, {
        ownerId,
        vehicleId: link.vehicleId,
        linkId,
        action: "guest_link.revoked",
        summary: `Owner revoked the share link "${link.name}".`
      });
      return { ok: true, value: true };
    });
  }

  async remove(ownerId: string, linkId: string, now: Date): Promise<GuestLinkResult<true>> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const link = await this.lockLink(tx, ownerId, linkId);
      if (!link) return fail("not_found");
      // A link that is only paused by its archived vehicle counts as active here.
      if (guestLinkStatus({ ...link, vehicleArchived: false }, now) === "active")
        return fail("guest_link_active");
      await tx
        .delete(guestLinks)
        .where(and(eq(guestLinks.ownerId, ownerId), eq(guestLinks.id, linkId)));
      await this.audit(tx, {
        ownerId,
        vehicleId: link.vehicleId,
        linkId,
        action: "guest_link.removed",
        summary: `Owner removed the share link "${link.name}" from the list.`
      });
      return { ok: true, value: true };
    });
  }
}

type ResolvedRow = {
  link_id: string;
  owner_id: string;
  vehicle_id: string;
  expires_at: Date | string;
  include_vin: boolean;
  include_factory: boolean;
  include_history: boolean;
  include_maintenance: boolean;
  include_modifications: boolean;
  include_wheels_tires: boolean;
  include_costs: boolean;
  include_documents: boolean;
  include_photo_places: boolean;
};

export type GuestFileKind = "image" | "photo" | "document";
export type GuestFile =
  | { kind: "image" | "document"; record: AttachmentRecord }
  | { kind: "photo"; record: GalleryPhotoRecord };

const GALLERY_READ_SIZE = 500;

/**
 * Milestone 11b: what a guest with a valid link may read (ADR-025). `resolve` needs no owner;
 * everything else takes the owner, the vehicle and the choices from the resolved link only, never
 * from the request, and reads in one read-only transaction in that owner's RLS context.
 */
export class GuestViewRepository {
  constructor(
    private readonly db: MBoardDatabase,
    private readonly clock: () => Date = () => new Date()
  ) {}

  /** The valid link with this secret hash; `null` for an unknown, expired or revoked one. */
  async resolve(tokenHash: string): Promise<ResolvedGuestLink | null> {
    const result = await this.db.execute<ResolvedRow>(
      sql`select * from public.resolve_guest_link(${tokenHash})`
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.link_id,
      ownerId: row.owner_id,
      vehicleId: row.vehicle_id,
      expiresAt: new Date(row.expires_at),
      scope: {
        vin: row.include_vin,
        history: row.include_history,
        maintenance: row.include_maintenance,
        modifications: row.include_modifications,
        wheelsTires: row.include_wheels_tires,
        factory: row.include_factory,
        costs: row.include_costs,
        documents: row.include_documents,
        photoPlaces: row.include_photo_places
      }
    };
  }

  /** Records when the link was last used; `opened` also counts a view (the link itself). */
  async recordView(link: ResolvedGuestLink, { opened }: { opened: boolean }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await ownerContext(tx, link.ownerId);
      await tx
        .update(guestLinks)
        .set({
          lastViewedAt: this.clock(),
          ...(opened ? { viewCount: sql`${guestLinks.viewCount} + 1` } : {})
        })
        .where(and(eq(guestLinks.ownerId, link.ownerId), eq(guestLinks.id, link.id)));
    });
  }

  private read<T>(
    link: ResolvedGuestLink,
    work: (tx: MBoardTransaction, db: MBoardDatabase) => Promise<T>
  ): Promise<T> {
    return this.db.transaction(
      async (tx) => {
        await ownerContext(tx, link.ownerId);
        return work(tx, transactionScopedDatabase(tx));
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  private async albumsOf(
    tx: MBoardTransaction,
    link: ResolvedGuestLink
  ): Promise<Array<{ id: string; name: string }>> {
    return tx
      .select({ id: galleryAlbums.id, name: galleryAlbums.name })
      .from(guestLinkAlbums)
      .innerJoin(
        galleryAlbums,
        and(
          eq(galleryAlbums.ownerId, guestLinkAlbums.ownerId),
          eq(galleryAlbums.vehicleId, guestLinkAlbums.vehicleId),
          eq(galleryAlbums.id, guestLinkAlbums.albumId)
        )
      )
      .where(
        and(
          eq(guestLinkAlbums.ownerId, link.ownerId),
          eq(guestLinkAlbums.vehicleId, link.vehicleId),
          eq(guestLinkAlbums.guestLinkId, link.id)
        )
      )
      .orderBy(asc(sql`lower(${galleryAlbums.name})`), asc(galleryAlbums.id));
  }

  /** What the link shows; `null` when the vehicle was archived after the link was resolved. */
  async view(link: ResolvedGuestLink): Promise<GuestView | null> {
    const { ownerId, vehicleId, scope } = link;
    return this.read(link, async (tx, db) => {
      // Only these columns: never the purchase price or the registration number.
      const [vehicle] = await tx
        .select({
          model: vehicles.model,
          chassis: vehicles.chassis,
          modelYear: vehicles.modelYear,
          engine: vehicles.engine,
          vin: vehicles.vin,
          acquiredOn: vehicles.acquiredOn
        })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .limit(1);
      if (!vehicle) return null;

      const tires = new TireRepository(db);
      const maintenance = new MaintenanceRepository(db);
      const modifications = new ModificationRepository(db);
      const gallery = new GalleryRepository(db);
      const onlyIf = async <T>(included: boolean, read: () => Promise<T[]>): Promise<T[]> =>
        included ? read() : [];

      // One after another: a transaction's client runs one query at a time.
      const odometer = await new OdometerRepository(db).latestApplicable(ownerId, vehicleId);
      const factory = await new FactoryRepository(db).read(ownerId, vehicleId);
      const wheelSets = await tires.listWheelSets(ownerId, vehicleId);
      const tireSets = await tires.listTireSets(ownerId, vehicleId);
      const tirePeriods = await tires.listPeriods(ownerId, vehicleId);
      const tireSetExpenses = await onlyIf(scope.wheelsTires && scope.costs, () =>
        tires.listTireSetExpenses(ownerId, vehicleId)
      );
      const events = await onlyIf(scope.history, () => maintenance.listEvents(ownerId, vehicleId));
      const schedules = await onlyIf(scope.maintenance, () =>
        maintenance.listSchedules(ownerId, vehicleId)
      );
      const scheduleWorkItems = await onlyIf(scope.maintenance, () =>
        maintenance.listScheduleWorkItems(ownerId, vehicleId)
      );
      const actionItems = await onlyIf(scope.maintenance, () =>
        maintenance.listActionItems(ownerId, vehicleId)
      );
      const modificationRecords = await onlyIf(scope.modifications, () =>
        modifications.list(ownerId, vehicleId)
      );
      const modificationExpenses = await onlyIf(scope.modifications && scope.costs, () =>
        modifications.listLinkedExpenses(ownerId, vehicleId)
      );
      const expenses = await onlyIf(scope.costs, () =>
        new ExpenseStatisticsRepository(db).listStatisticsExpenses(ownerId, vehicleId)
      );
      const attachments = await onlyIf(scope.documents, () =>
        new AttachmentRepository(db).listVehicle(ownerId, vehicleId)
      );
      const albums: Array<{ name: string; photos: GalleryPhotoRecord[] }> = [];
      for (const { id, name } of await this.albumsOf(tx, link)) {
        const photos: GalleryPhotoRecord[] = [];
        let after: Parameters<GalleryRepository["listPhotos"]>[2]["after"] = null;
        do {
          const page = await gallery.listPhotos(ownerId, vehicleId, {
            albumId: id,
            after,
            limit: GALLERY_READ_SIZE
          });
          photos.push(...page.photos);
          after = page.nextCursor === null ? null : decodeGalleryCursor(page.nextCursor);
        } while (after !== null);
        albums.push({ name, photos });
      }

      return buildGuestView(
        {
          today: localCalendarDate(this.clock()),
          vehicle,
          odometer,
          facts: factory.facts,
          options: factory.options,
          imageAttachmentId: factory.image?.attachmentId ?? null,
          imageIsOwn: factory.image?.source === "owner",
          wheelSets,
          tireSets,
          tirePeriods,
          tireSetExpenses,
          events,
          schedules,
          scheduleWorkItems,
          actionItems,
          modifications: modificationRecords,
          modificationExpenses,
          expenses,
          attachments,
          albums
        },
        scope,
        link.expiresAt
      );
    });
  }

  /** A file the link may open, or `null` for anything else (no reason is given). */
  async file(link: ResolvedGuestLink, kind: GuestFileKind, id: string): Promise<GuestFile | null> {
    const { ownerId, vehicleId, scope } = link;
    return this.read(link, async (tx, db): Promise<GuestFile | null> => {
      if (kind === "photo") {
        const photo = await new GalleryRepository(db).findPhoto(ownerId, vehicleId, id);
        if (!photo) return null;
        const shared = await this.albumsOf(tx, link);
        return shared.some((album) => photo.albumIds.includes(album.id))
          ? { kind, record: photo }
          : null;
      }
      const record = await new AttachmentRepository(db).find(ownerId, vehicleId, id);
      if (!record) return null;
      const allowed =
        kind === "image"
          ? record.links.some((entry) => entry.kind === "vehicle_image")
          : guestDocumentAllowed(record.links, scope);
      return allowed ? { kind, record } : null;
    });
  }
}
