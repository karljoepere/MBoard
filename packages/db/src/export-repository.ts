import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type {
  ApplicationPrincipal,
  DataExportRepositoryPort,
  ExportAttachment,
  ExportSnapshot
} from "@mboard/domain";

import { DEFAULT_REMINDER_PREFERENCES } from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import {
  actionItemAttachments,
  actionItems,
  attachments,
  auditRecords,
  bmwConnections,
  bmwVehicleLinks,
  expenseAttachments,
  expenses,
  factoryAttachments,
  factoryFacts,
  factoryOptions,
  fuelStations,
  galleryAlbumPhotos,
  galleryAlbums,
  galleryPhotos,
  guestLinkAlbums,
  guestLinks,
  maintenanceCustomTypes,
  maintenanceSchedules,
  modificationAttachments,
  modifications,
  odometerReadings,
  refuels,
  reminderPreferences,
  serviceEventAttachments,
  serviceEvents,
  serviceEventWorkItems,
  telemetryLatest,
  telemetrySamples,
  tireSetAttachments,
  tireSets,
  tireUsagePeriods,
  vehicles,
  wheelSets
} from "./schema";
import { latestMigrationTag } from "./settings-repository";

/** A `numeric` column as a number (`null` stays `null`). */
function decimal(column: AnyPgColumn): SQL<number | null> {
  return sql<number | null>`${column}`.mapWith(Number) as SQL<number | null>;
}
function requiredDecimal(column: AnyPgColumn): SQL<number> {
  return sql<number>`${column}`.mapWith(Number);
}

const timestamps = <T extends { createdAt: AnyPgColumn; updatedAt: AnyPgColumn }>(table: T) =>
  ({ createdAt: table.createdAt, updatedAt: table.updatedAt }) as {
    createdAt: T["createdAt"];
    updatedAt: T["updatedAt"];
  };

/**
 * Milestone 11a (ADR-024): everything an owner can download, read in ONE read-only REPEATABLE
 * READ transaction under the owner's RLS context, so a change made meanwhile is either wholly in
 * the export or not at all. Columns are named one by one: owner IDs, idempotency keys, checksums,
 * lease and credential columns are never selected. Storage keys are returned for streaming and
 * kept out of every exported file by the domain plan.
 */
export class DataExportRepository implements DataExportRepositoryPort {
  constructor(
    private readonly db: MBoardDatabase,
    /** Test seam: runs inside the transaction after its first read (the snapshot point). */
    private readonly hooks: { afterFirstRead?: () => Promise<void> } = {}
  ) {}

  async snapshot(principal: ApplicationPrincipal): Promise<ExportSnapshot> {
    const ownerId = principal.userId;
    return this.db.transaction(
      async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
        const owned = (table: PgTable & { ownerId: AnyPgColumn }) => eq(table.ownerId, ownerId);

        const vehicleRows = await tx
          .select({
            id: vehicles.id,
            model: vehicles.model,
            vin: vehicles.vin,
            registrationNumber: vehicles.registrationNumber,
            chassis: vehicles.chassis,
            modelYear: vehicles.modelYear,
            engine: vehicles.engine,
            fuelType: vehicles.fuelType,
            preferredFuelGrade: vehicles.preferredFuelGrade,
            fuelTankLiters: decimal(vehicles.fuelTankLiters),
            acquiredOn: vehicles.acquiredOn,
            acquisitionKm: vehicles.acquisitionKm,
            acquisitionPriceEurCents: vehicles.acquisitionPriceEurCents,
            archivedAt: vehicles.archivedAt,
            ...timestamps(vehicles)
          })
          .from(vehicles)
          .where(owned(vehicles))
          .orderBy(asc(vehicles.createdAt), asc(vehicles.id));
        await this.hooks.afterFirstRead?.();

        const odometerRows = await tx
          .select({
            id: odometerReadings.id,
            vehicleId: odometerReadings.vehicleId,
            km: odometerReadings.km,
            measuredAt: odometerReadings.measuredAt,
            provenance: odometerReadings.provenance,
            precision: odometerReadings.precision,
            reviewStatus: odometerReadings.reviewStatus,
            rejectedAt: odometerReadings.rejectedAt,
            createdAt: odometerReadings.createdAt
          })
          .from(odometerReadings)
          .where(owned(odometerReadings))
          .orderBy(asc(odometerReadings.measuredAt), asc(odometerReadings.id));

        const customTypeRows = await tx
          .select({
            id: maintenanceCustomTypes.id,
            name: maintenanceCustomTypes.name,
            ...timestamps(maintenanceCustomTypes)
          })
          .from(maintenanceCustomTypes)
          .where(owned(maintenanceCustomTypes))
          .orderBy(asc(maintenanceCustomTypes.createdAt), asc(maintenanceCustomTypes.id));

        const scheduleRows = await tx
          .select({
            id: maintenanceSchedules.id,
            vehicleId: maintenanceSchedules.vehicleId,
            catalogueKey: maintenanceSchedules.catalogueKey,
            customTypeId: maintenanceSchedules.customTypeId,
            intervalKm: maintenanceSchedules.intervalKm,
            intervalMonths: maintenanceSchedules.intervalMonths,
            active: maintenanceSchedules.active,
            notes: maintenanceSchedules.notes,
            baselineOn: maintenanceSchedules.baselineOn,
            baselineKm: maintenanceSchedules.baselineKm,
            ...timestamps(maintenanceSchedules)
          })
          .from(maintenanceSchedules)
          .where(owned(maintenanceSchedules))
          .orderBy(asc(maintenanceSchedules.createdAt), asc(maintenanceSchedules.id));

        const eventRows = await tx
          .select({
            id: serviceEvents.id,
            vehicleId: serviceEvents.vehicleId,
            occurredOn: serviceEvents.occurredOn,
            occurredOnLatest: serviceEvents.occurredOnLatest,
            odometerKm: serviceEvents.odometerKm,
            odometerPrecision: serviceEvents.odometerPrecision,
            performer: serviceEvents.performer,
            notes: serviceEvents.notes,
            ownershipScope: serviceEvents.ownershipScope,
            coverage: serviceEvents.coverage,
            source: serviceEvents.source,
            sourceReference: serviceEvents.sourceReference,
            ...timestamps(serviceEvents)
          })
          .from(serviceEvents)
          .where(owned(serviceEvents))
          .orderBy(asc(serviceEvents.occurredOn), asc(serviceEvents.id));
        const workItemRows = await tx
          .select({
            id: serviceEventWorkItems.id,
            eventId: serviceEventWorkItems.eventId,
            position: serviceEventWorkItems.position,
            description: serviceEventWorkItems.description,
            scheduleId: serviceEventWorkItems.scheduleId,
            performed: serviceEventWorkItems.performed
          })
          .from(serviceEventWorkItems)
          .where(owned(serviceEventWorkItems))
          .orderBy(asc(serviceEventWorkItems.eventId), asc(serviceEventWorkItems.position));

        const expenseRows = await tx
          .select({
            id: expenses.id,
            vehicleId: expenses.vehicleId,
            occurredOn: expenses.occurredOn,
            occurredOnLatest: expenses.occurredOnLatest,
            category: expenses.category,
            amountCents: expenses.amountCents,
            amountPrecision: expenses.amountPrecision,
            description: expenses.description,
            eventId: expenses.eventId,
            tireSetId: expenses.tireSetId,
            modificationId: expenses.modificationId,
            source: expenses.source,
            sourceReference: expenses.sourceReference,
            ...timestamps(expenses)
          })
          .from(expenses)
          .where(owned(expenses))
          .orderBy(asc(expenses.occurredOn), asc(expenses.id));

        const actionItemRows = await tx
          .select({
            id: actionItems.id,
            vehicleId: actionItems.vehicleId,
            kind: actionItems.kind,
            title: actionItems.title,
            status: actionItems.status,
            priority: actionItems.priority,
            deadlineOn: actionItems.deadlineOn,
            estimatedCostCents: actionItems.estimatedCostCents,
            notes: actionItems.notes,
            resolvedByEventId: actionItems.resolvedByEventId,
            completedAt: actionItems.completedAt,
            ...timestamps(actionItems)
          })
          .from(actionItems)
          .where(owned(actionItems))
          .orderBy(asc(actionItems.createdAt), asc(actionItems.id));

        const attachmentRows = await tx
          .select({
            id: attachments.id,
            vehicleId: attachments.vehicleId,
            storageKey: attachments.storageKey,
            displayName: attachments.displayName,
            mediaType: attachments.mediaType,
            kind: attachments.kind,
            byteSize: attachments.byteSize,
            createdAt: attachments.createdAt
          })
          .from(attachments)
          .where(owned(attachments))
          .orderBy(asc(attachments.createdAt), asc(attachments.id));
        const links = new Map<string, ExportAttachment["links"]>();
        const addLinks = (kind: string, rows: Array<{ attachmentId: string; id: string }>) => {
          for (const { attachmentId, id } of rows)
            links.set(attachmentId, [...(links.get(attachmentId) ?? []), { kind, id }]);
        };
        addLinks(
          "service_event",
          await tx
            .select({
              attachmentId: serviceEventAttachments.attachmentId,
              id: serviceEventAttachments.serviceEventId
            })
            .from(serviceEventAttachments)
            .where(owned(serviceEventAttachments))
        );
        addLinks(
          "expense",
          await tx
            .select({
              attachmentId: expenseAttachments.attachmentId,
              id: expenseAttachments.expenseId
            })
            .from(expenseAttachments)
            .where(owned(expenseAttachments))
        );
        addLinks(
          "action_item",
          await tx
            .select({
              attachmentId: actionItemAttachments.attachmentId,
              id: actionItemAttachments.actionItemId
            })
            .from(actionItemAttachments)
            .where(owned(actionItemAttachments))
        );
        addLinks(
          "tire_set",
          await tx
            .select({
              attachmentId: tireSetAttachments.attachmentId,
              id: tireSetAttachments.tireSetId
            })
            .from(tireSetAttachments)
            .where(owned(tireSetAttachments))
        );
        addLinks(
          "modification",
          await tx
            .select({
              attachmentId: modificationAttachments.attachmentId,
              id: modificationAttachments.modificationId
            })
            .from(modificationAttachments)
            .where(owned(modificationAttachments))
        );
        const factoryAttachmentRows = await tx
          .select({
            vehicleId: factoryAttachments.vehicleId,
            attachmentId: factoryAttachments.attachmentId,
            role: factoryAttachments.role,
            imageSource: factoryAttachments.imageSource
          })
          .from(factoryAttachments)
          .where(owned(factoryAttachments))
          .orderBy(asc(factoryAttachments.createdAt), asc(factoryAttachments.attachmentId));
        addLinks(
          "factory_specification",
          factoryAttachmentRows.map(({ attachmentId, vehicleId }) => ({
            attachmentId,
            id: vehicleId
          }))
        );

        const wheelSetRows = await tx
          .select({
            id: wheelSets.id,
            vehicleId: wheelSets.vehicleId,
            brand: wheelSets.brand,
            model: wheelSets.model,
            frontDiameterIn: decimal(wheelSets.frontDiameterIn),
            frontWidthIn: decimal(wheelSets.frontWidthIn),
            frontOffsetMm: wheelSets.frontOffsetMm,
            rearDiameterIn: decimal(wheelSets.rearDiameterIn),
            rearWidthIn: decimal(wheelSets.rearWidthIn),
            rearOffsetMm: wheelSets.rearOffsetMm,
            frontSpacerMm: wheelSets.frontSpacerMm,
            rearSpacerMm: wheelSets.rearSpacerMm,
            notes: wheelSets.notes,
            archivedAt: wheelSets.archivedAt,
            ...timestamps(wheelSets)
          })
          .from(wheelSets)
          .where(owned(wheelSets))
          .orderBy(asc(wheelSets.createdAt), asc(wheelSets.id));

        const tireSetRows = await tx
          .select({
            id: tireSets.id,
            vehicleId: tireSets.vehicleId,
            brand: tireSets.brand,
            model: tireSets.model,
            type: tireSets.type,
            frontWidthMm: tireSets.frontWidthMm,
            frontAspectRatio: tireSets.frontAspectRatio,
            frontRimIn: requiredDecimal(tireSets.frontRimIn),
            frontMarking: tireSets.frontMarking,
            rearWidthMm: tireSets.rearWidthMm,
            rearAspectRatio: tireSets.rearAspectRatio,
            rearRimIn: requiredDecimal(tireSets.rearRimIn),
            rearMarking: tireSets.rearMarking,
            wheelSetId: tireSets.wheelSetId,
            distanceBeforeKind: tireSets.distanceBeforeKind,
            distanceBeforeKm: tireSets.distanceBeforeKm,
            notes: tireSets.notes,
            archivedAt: tireSets.archivedAt,
            ...timestamps(tireSets)
          })
          .from(tireSets)
          .where(owned(tireSets))
          .orderBy(asc(tireSets.createdAt), asc(tireSets.id));

        const usagePeriodRows = await tx
          .select({
            id: tireUsagePeriods.id,
            vehicleId: tireUsagePeriods.vehicleId,
            tireSetId: tireUsagePeriods.tireSetId,
            wheelSetId: tireUsagePeriods.wheelSetId,
            startOn: tireUsagePeriods.startOn,
            startPrecision: tireUsagePeriods.startPrecision,
            startKm: tireUsagePeriods.startKm,
            startKmPrecision: tireUsagePeriods.startKmPrecision,
            endOn: tireUsagePeriods.endOn,
            endPrecision: tireUsagePeriods.endPrecision,
            endKm: tireUsagePeriods.endKm,
            endKmPrecision: tireUsagePeriods.endKmPrecision,
            ...timestamps(tireUsagePeriods)
          })
          .from(tireUsagePeriods)
          .where(owned(tireUsagePeriods))
          .orderBy(asc(tireUsagePeriods.startOn), asc(tireUsagePeriods.id));

        const stationRows = await tx
          .select({
            id: fuelStations.id,
            chain: fuelStations.chain,
            location: fuelStations.location,
            ...timestamps(fuelStations)
          })
          .from(fuelStations)
          .where(owned(fuelStations))
          .orderBy(asc(fuelStations.createdAt), asc(fuelStations.id));

        const refuelRows = await tx
          .select({
            id: refuels.id,
            vehicleId: refuels.vehicleId,
            stationId: refuels.stationId,
            refuelledAt: refuels.refuelledAt,
            grade: refuels.grade,
            litres: requiredDecimal(refuels.litres),
            totalCents: refuels.totalCents,
            expenseId: refuels.expenseId,
            ...timestamps(refuels)
          })
          .from(refuels)
          .where(owned(refuels))
          .orderBy(asc(refuels.refuelledAt), asc(refuels.id));

        const modificationRows = await tx
          .select({
            id: modifications.id,
            vehicleId: modifications.vehicleId,
            name: modifications.name,
            category: modifications.category,
            brand: modifications.brand,
            partNumber: modifications.partNumber,
            url: modifications.url,
            notes: modifications.notes,
            status: modifications.status,
            fittedBeforeOwnership: modifications.fittedBeforeOwnership,
            installedOn: modifications.installedOn,
            installedOnPrecision: modifications.installedOnPrecision,
            installedKm: modifications.installedKm,
            installedKmPrecision: modifications.installedKmPrecision,
            removedOn: modifications.removedOn,
            removedOnPrecision: modifications.removedOnPrecision,
            removedKm: modifications.removedKm,
            removedKmPrecision: modifications.removedKmPrecision,
            originalPartKept: modifications.originalPartKept,
            customFields: modifications.customFields,
            ...timestamps(modifications)
          })
          .from(modifications)
          .where(owned(modifications))
          .orderBy(asc(modifications.createdAt), asc(modifications.id));

        const factRows = await tx
          .select({
            id: factoryFacts.id,
            vehicleId: factoryFacts.vehicleId,
            key: factoryFacts.key,
            label: factoryFacts.label,
            value: factoryFacts.value,
            code: factoryFacts.code,
            rawValue: factoryFacts.rawValue,
            source: factoryFacts.source,
            ...timestamps(factoryFacts)
          })
          .from(factoryFacts)
          .where(owned(factoryFacts))
          .orderBy(asc(factoryFacts.createdAt), asc(factoryFacts.id));

        const optionRows = await tx
          .select({
            id: factoryOptions.id,
            vehicleId: factoryOptions.vehicleId,
            code: factoryOptions.code,
            nameOverride: factoryOptions.nameOverride,
            source: factoryOptions.source,
            ...timestamps(factoryOptions)
          })
          .from(factoryOptions)
          .where(owned(factoryOptions))
          .orderBy(asc(factoryOptions.vehicleId), asc(factoryOptions.code));

        const photoRows = await tx
          .select({
            id: galleryPhotos.id,
            vehicleId: galleryPhotos.vehicleId,
            storageKey: galleryPhotos.storageKey,
            byteSize: galleryPhotos.byteSize,
            width: galleryPhotos.width,
            height: galleryPhotos.height,
            caption: galleryPhotos.caption,
            takenLocal: sql<
              string | null
            >`to_char(${galleryPhotos.takenLocal}, 'YYYY-MM-DD"T"HH24:MI:SS')`,
            placeName: galleryPhotos.placeName,
            placeCountryCode: galleryPhotos.placeCountryCode,
            createdAt: galleryPhotos.createdAt
          })
          .from(galleryPhotos)
          .where(owned(galleryPhotos))
          .orderBy(asc(galleryPhotos.createdAt), asc(galleryPhotos.id));
        const albumRows = await tx
          .select({
            id: galleryAlbums.id,
            vehicleId: galleryAlbums.vehicleId,
            name: galleryAlbums.name,
            coverPhotoId: galleryAlbums.coverPhotoId,
            ...timestamps(galleryAlbums)
          })
          .from(galleryAlbums)
          .where(owned(galleryAlbums))
          .orderBy(asc(galleryAlbums.createdAt), asc(galleryAlbums.id));
        const albumPhotoRows = await tx
          .select({ albumId: galleryAlbumPhotos.albumId, photoId: galleryAlbumPhotos.photoId })
          .from(galleryAlbumPhotos)
          .where(owned(galleryAlbumPhotos))
          .orderBy(asc(galleryAlbumPhotos.addedAt), asc(galleryAlbumPhotos.photoId));
        // Never the token hash.
        const guestLinkRows = await tx
          .select({
            id: guestLinks.id,
            vehicleId: guestLinks.vehicleId,
            name: guestLinks.name,
            includeVin: guestLinks.includeVin,
            includeFactory: guestLinks.includeFactory,
            includeHistory: guestLinks.includeHistory,
            includeMaintenance: guestLinks.includeMaintenance,
            includeModifications: guestLinks.includeModifications,
            includeWheelsTires: guestLinks.includeWheelsTires,
            includeCosts: guestLinks.includeCosts,
            includeDocuments: guestLinks.includeDocuments,
            includePhotoPlaces: guestLinks.includePhotoPlaces,
            expiresAt: guestLinks.expiresAt,
            revokedAt: guestLinks.revokedAt,
            viewCount: guestLinks.viewCount,
            lastViewedAt: guestLinks.lastViewedAt,
            ...timestamps(guestLinks)
          })
          .from(guestLinks)
          .where(owned(guestLinks))
          .orderBy(asc(guestLinks.createdAt), asc(guestLinks.id));
        const guestLinkAlbumRows = await tx
          .select({ guestLinkId: guestLinkAlbums.guestLinkId, albumId: guestLinkAlbums.albumId })
          .from(guestLinkAlbums)
          .where(owned(guestLinkAlbums))
          .orderBy(asc(guestLinkAlbums.albumId));

        // The reminder switches only: the records of sent reminders are the app's own bookkeeping.
        const [reminderRow] = await tx
          .select({
            maintenance: reminderPreferences.maintenance,
            deadlines: reminderPreferences.deadlines,
            bmw: reminderPreferences.bmw,
            updatedAt: reminderPreferences.updatedAt
          })
          .from(reminderPreferences)
          .where(owned(reminderPreferences));

        // Connection status only: no client ID, token, lease, claim, account hash or external VIN.
        const connectionRows = await tx
          .select({
            id: bmwConnections.id,
            providerMode: bmwConnections.providerMode,
            status: bmwConnections.status,
            streamStatus: bmwConnections.streamStatus,
            lastSuccessfulSyncAt: bmwConnections.lastSuccessfulSyncAt,
            lastMeasurementAt: bmwConnections.lastMeasurementAt,
            consentedAt: bmwConnections.consentedAt,
            disconnectedAt: bmwConnections.disconnectedAt,
            ...timestamps(bmwConnections)
          })
          .from(bmwConnections)
          .where(owned(bmwConnections))
          .orderBy(asc(bmwConnections.createdAt));
        const linkRows = await tx
          .select({
            vehicleId: bmwVehicleLinks.vehicleId,
            connectionId: bmwVehicleLinks.connectionId,
            providerMode: bmwVehicleLinks.providerMode,
            enabled: bmwVehicleLinks.enabled,
            verifiedAt: bmwVehicleLinks.verifiedAt
          })
          .from(bmwVehicleLinks)
          .where(owned(bmwVehicleLinks))
          .orderBy(asc(bmwVehicleLinks.createdAt));
        const latestRows = await tx
          .select({
            vehicleId: telemetryLatest.vehicleId,
            providerMode: telemetryLatest.providerMode,
            descriptor: telemetryLatest.descriptor,
            measuredAt: telemetryLatest.measuredAt,
            receivedAt: telemetrySamples.receivedAt,
            value: decimal(telemetrySamples.normalizedValue),
            statusCode: telemetrySamples.normalizedStatusCode,
            structuredValue: telemetrySamples.structuredValue,
            unit: telemetrySamples.canonicalUnit,
            source: telemetrySamples.source
          })
          .from(telemetryLatest)
          .innerJoin(
            telemetrySamples,
            and(
              eq(telemetryLatest.ownerId, telemetrySamples.ownerId),
              eq(telemetryLatest.sampleId, telemetrySamples.id)
            )
          )
          .where(owned(telemetryLatest))
          .orderBy(asc(telemetryLatest.vehicleId), asc(telemetryLatest.descriptor));

        return {
          owner: { email: principal.email, role: principal.role },
          migration: await latestMigrationTag(tx),
          vehicles: vehicleRows,
          odometerReadings: odometerRows,
          maintenanceCustomTypes: customTypeRows,
          maintenanceSchedules: scheduleRows,
          serviceEvents: eventRows.map((event) => ({
            ...event,
            workItems: workItemRows
              .filter(({ eventId }) => eventId === event.id)
              .map(({ id, position, description, scheduleId, performed }) => ({
                id,
                position,
                description,
                scheduleId,
                performed
              }))
          })),
          expenses: expenseRows,
          actionItems: actionItemRows,
          attachments: attachmentRows.map((row) => ({
            ...row,
            kind: row.kind === "document" ? ("document" as const) : ("image" as const),
            links: links.get(row.id) ?? []
          })),
          wheelSets: wheelSetRows,
          tireSets: tireSetRows,
          tireUsagePeriods: usagePeriodRows,
          fuelStations: stationRows,
          refuels: refuelRows,
          modifications: modificationRows,
          factoryFacts: factRows,
          factoryOptions: optionRows,
          factoryAttachments: factoryAttachmentRows,
          galleryPhotos: photoRows,
          galleryAlbums: albumRows.map((album) => ({
            ...album,
            photoIds: albumPhotoRows
              .filter(({ albumId }) => albumId === album.id)
              .map(({ photoId }) => photoId)
          })),
          guestLinks: guestLinkRows.map((link) => ({
            ...link,
            albumIds: guestLinkAlbumRows
              .filter(({ guestLinkId }) => guestLinkId === link.id)
              .map(({ albumId }) => albumId)
          })),
          reminderPreferences: [
            reminderRow ?? { ...DEFAULT_REMINDER_PREFERENCES, updatedAt: null }
          ],
          bmwConnections: connectionRows,
          bmwVehicleLinks: linkRows,
          telemetryLatest: latestRows
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  async recordDownload(ownerId: string, summary: string): Promise<void> {
    await this.db.insert(auditRecords).values({
      ownerId,
      actorUserId: ownerId,
      action: "export.downloaded",
      entityType: "user",
      entityId: ownerId,
      safeSummary: summary
    });
  }
}
