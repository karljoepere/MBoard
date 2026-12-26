import { createHash, randomUUID } from "node:crypto";

import {
  actionItemAttachments,
  actionItems,
  attachments,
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
  maintenanceSchedules,
  modificationAttachments,
  modifications,
  odometerReadings,
  refuels,
  reminderRecords,
  selectedVehiclePreferences,
  serviceEventAttachments,
  serviceEvents,
  serviceEventWorkItems,
  tireSetAttachments,
  tireSets,
  tireUsagePeriods,
  vehicles,
  wheelSets,
  type createDatabase
} from "@mboard/db";
import type { FileStorage } from "@mboard/domain";

/** The checksum every synthetic file row carries, so that a test can look for it. */
export const SYNTHETIC_SHA256 = "ab".repeat(32);

export type FullVehicle = {
  vehicleId: string;
  /** Every stored file: six attachments, then the gallery photo's full image and thumbnail. */
  storageKeys: string[];
  attachmentIds: string[];
  galleryPhotoId: string;
  formulaExpenseId: string;
  eventId: string;
};

/**
 * A synthetic vehicle with at least one row in every table that belongs to a vehicle (BMW
 * CarData history excepted) and a real stored file behind every file row. Needs the migration
 * owner's connection, because it writes rows the runtime role may not.
 */
export async function createFullVehicle(
  { db, pool }: ReturnType<typeof createDatabase>,
  storage: FileStorage,
  ownerId: string,
  input: { model: string; label: string; archived: boolean; selected?: boolean }
): Promise<FullVehicle> {
  const { label } = input;
  const vehicleId = randomUUID();
  const scope = { ownerId, vehicleId };
  await db.insert(vehicles).values({
    id: vehicleId,
    ownerId,
    model: input.model,
    fuelTankLiters: "52.00",
    acquiredOn: "2024-05-01",
    acquisitionKm: 60_000,
    acquisitionPriceEurCents: 4_000_000,
    archivedAt: input.archived ? new Date("2026-06-01T10:00:00Z") : null
  });
  await db.insert(odometerReadings).values({
    ...scope,
    km: 61_000,
    measuredAt: new Date("2026-01-01T10:00:00Z"),
    provenance: "manual",
    createdByUserId: ownerId
  });
  const scheduleId = randomUUID();
  await db
    .insert(maintenanceSchedules)
    .values({ ...scope, id: scheduleId, catalogueKey: "engine_oil_filter", intervalKm: 10_000 });
  const eventId = randomUUID();
  await db.insert(serviceEvents).values({
    ...scope,
    id: eventId,
    occurredOn: "2026-02-01",
    odometerKm: 61_500,
    odometerPrecision: "approximate",
    performer: `${label} garage`,
    notes: `${label} notes, with a comma\nand a second line`,
    idempotencyKey: randomUUID()
  });
  await db.insert(serviceEventWorkItems).values([
    { ...scope, eventId, position: 0, description: `${label} oil change`, scheduleId },
    { ...scope, eventId, position: 1, description: `${label} filter`, performed: false }
  ]);
  const wheelSetId = randomUUID();
  await db.insert(wheelSets).values({
    ...scope,
    id: wheelSetId,
    brand: `${label} wheels`,
    frontDiameterIn: "19.0",
    frontWidthIn: "9.5",
    idempotencyKey: randomUUID()
  });
  const tireSetId = randomUUID();
  await db.insert(tireSets).values({
    ...scope,
    id: tireSetId,
    brand: `${label} tires`,
    model: "Synthetic",
    type: "summer",
    frontWidthMm: 245,
    frontAspectRatio: 35,
    frontRimIn: "19.0",
    rearWidthMm: 265,
    rearAspectRatio: 35,
    rearRimIn: "19.0",
    wheelSetId,
    distanceBeforeKind: "unknown",
    idempotencyKey: randomUUID()
  });
  await db.insert(tireUsagePeriods).values({
    ...scope,
    tireSetId,
    wheelSetId,
    startOn: "2026-04-01",
    startPrecision: "month",
    idempotencyKey: randomUUID()
  });
  const modificationId = randomUUID();
  await db.insert(modifications).values({
    ...scope,
    id: modificationId,
    name: `${label} exhaust`,
    category: "exhaust",
    customFields: [{ label: "Tone", value: "Loud" }],
    idempotencyKey: randomUUID()
  });
  const stationId = randomUUID();
  await db
    .insert(fuelStations)
    .values({ id: stationId, ownerId, chain: "other", location: `${label} station ${vehicleId}` });
  const expenseIds = Array.from({ length: 5 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string
  ];
  const expense = (id: string, values: Partial<typeof expenses.$inferInsert>) => ({
    ...scope,
    id,
    occurredOn: "2026-02-01",
    category: "maintenance" as const,
    idempotencyKey: randomUUID(),
    ...values
  });
  await db.insert(expenses).values([
    expense(expenseIds[0], { eventId, amountCents: 12_050, description: `${label} service` }),
    expense(expenseIds[1], { tireSetId, category: "wheels_tires", amountCents: 80_000 }),
    expense(expenseIds[2], {
      modificationId,
      category: "modifications",
      amountCents: 100_000,
      amountPrecision: "approximate"
    }),
    expense(expenseIds[3], { category: "fuel", amountCents: 7_005 }),
    // An unknown amount and a description that a spreadsheet would run as a formula.
    expense(expenseIds[4], { category: "other", description: `=HYPERLINK("x","${label}")` })
  ]);
  await db.insert(refuels).values({
    ...scope,
    stationId,
    refuelledAt: new Date("2026-03-01T08:30:00Z"),
    grade: "98",
    litres: "40.50",
    totalCents: 7_005,
    expenseId: expenseIds[3],
    idempotencyKey: randomUUID()
  });
  const actionItemId = randomUUID();
  await db.insert(actionItems).values({
    ...scope,
    id: actionItemId,
    kind: "task",
    title: `${label} task`,
    status: "completed",
    completedAt: new Date("2026-02-02T10:00:00Z"),
    resolvedByEventId: eventId,
    idempotencyKey: randomUUID()
  });
  await db
    .insert(factoryFacts)
    .values({ ...scope, key: "paint", value: `${label} paint`, source: "owner" });
  await db.insert(factoryOptions).values({ ...scope, code: "0S1N", source: "owner" });

  const storageKeys: string[] = [];
  const attachmentIds: string[] = [];
  const file = async (name: string, kind: "document" | "image") => {
    const bytes = new TextEncoder().encode(`${label} file ${name}`);
    const storageKey = await storage.put(bytes);
    const id = randomUUID();
    await db.insert(attachments).values({
      ...scope,
      id,
      storageKey,
      displayName: name,
      kind,
      mediaType: kind === "document" ? "application/pdf" : "image/webp",
      byteSize: bytes.length,
      sha256: SYNTHETIC_SHA256,
      createdAt: new Date("2026-02-03T22:30:00Z")
    });
    storageKeys.push(storageKey);
    attachmentIds.push(id);
    return id;
  };
  const link = { ...scope };
  await db.insert(serviceEventAttachments).values({
    ...link,
    attachmentId: await file("Invoice.pdf", "document"),
    serviceEventId: eventId
  });
  await db.insert(expenseAttachments).values({
    ...link,
    attachmentId: await file("Invoice.pdf", "document"),
    expenseId: expenseIds[0]
  });
  await db.insert(actionItemAttachments).values({
    ...link,
    attachmentId: await file("Photo.webp", "image"),
    actionItemId
  });
  await db.insert(tireSetAttachments).values({
    ...link,
    attachmentId: await file("Tires.webp", "image"),
    tireSetId
  });
  await db.insert(modificationAttachments).values({
    ...link,
    attachmentId: await file("Exhaust.webp", "image"),
    modificationId
  });
  await db.insert(factoryAttachments).values({
    ...link,
    attachmentId: await file("Vehicle image.webp", "image"),
    role: "vehicle_image"
  });

  const galleryPhotoId = randomUUID();
  const full = new TextEncoder().encode(`${label} gallery photo`);
  const photoKeys = [await storage.put(full), await storage.put(new Uint8Array([1, 2, 3]))] as [
    string,
    string
  ];
  storageKeys.push(...photoKeys);
  await db.insert(galleryPhotos).values({
    ...scope,
    id: galleryPhotoId,
    storageKey: photoKeys[0],
    thumbnailStorageKey: photoKeys[1],
    byteSize: full.length,
    thumbnailByteSize: 3,
    sha256: SYNTHETIC_SHA256,
    width: 2560,
    height: 1707,
    thumbnailWidth: 480,
    thumbnailHeight: 320,
    caption: `${label} caption`,
    takenLocal: "2025-07-12 14:03:22",
    placeName: "Tartu",
    placeCountryCode: "EE"
  });
  const albumId = randomUUID();
  await db.insert(galleryAlbums).values({ ...scope, id: albumId, name: `${label} album` });
  await db.insert(galleryAlbumPhotos).values({ ...scope, albumId, photoId: galleryPhotoId });
  await pool.query("update gallery_albums set cover_photo_id = $1 where id = $2", [
    galleryPhotoId,
    albumId
  ]);
  const guestLinkId = randomUUID();
  await db.insert(guestLinks).values({
    ...scope,
    id: guestLinkId,
    name: `${label} buyer`,
    tokenHash: createHash("sha256").update(`${label} ${vehicleId}`).digest("hex"),
    includeVin: true,
    includeFactory: true,
    includeHistory: true,
    includeMaintenance: true,
    includeModifications: true,
    includeWheelsTires: true,
    includeCosts: false,
    includeDocuments: false,
    includePhotoPlaces: false,
    expiresAt: new Date(Date.now() + 86_400_000),
    createdByUserId: ownerId
  });
  await db.insert(guestLinkAlbums).values({ ...scope, guestLinkId, albumId });
  await db.insert(reminderRecords).values({
    ...scope,
    kind: "deadline_due",
    subjectId: randomUUID(),
    cycleKey: "on:2026-02-04",
    recordedOn: "2026-02-04"
  });
  if (input.selected)
    await db.insert(selectedVehiclePreferences).values({ ownerId, vehicleId }).onConflictDoUpdate({
      target: selectedVehiclePreferences.ownerId,
      set: { vehicleId }
    });
  return {
    vehicleId,
    storageKeys,
    attachmentIds,
    galleryPhotoId,
    formulaExpenseId: expenseIds[4],
    eventId
  };
}
