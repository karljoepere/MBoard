import "server-only";

import {
  ATTACHMENT_QUOTA_BYTES,
  AttachmentService,
  BmwService,
  DataExportService,
  ExpenseStatisticsService,
  FactorySpecificationService,
  FuelService,
  GALLERY_QUOTA_BYTES,
  GalleryService,
  GuestLinkService,
  MaintenanceService,
  ModificationService,
  OverviewService,
  TireService,
  VehicleDeletionService,
  VehicleService,
  storedFileRemover,
  type AttachmentLogger
} from "@mboard/domain";
import {
  AdministrationRepository,
  AttachmentRepository,
  BmwConnectionRepository,
  DataExportRepository,
  ExpenseStatisticsRepository,
  FactoryRepository,
  FuelRepository,
  GalleryRepository,
  GarageRepository,
  GuestLinkRepository,
  GuestViewRepository,
  MaintenanceRepository,
  ModificationRepository,
  OdometerRepository,
  OperationsStatusRepository,
  OverviewReadRepository,
  ReminderSettingsRepository,
  TelemetryRepository,
  TireRepository,
  VehicleDeletionRepository
} from "@mboard/db";
import { LocalFileStorage } from "@mboard/integrations";
import { CarDataArchiveParser } from "@mboard/integrations/cardata-archive";
import { SharpGalleryProcessor } from "@mboard/integrations/gallery";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";

import webPackage from "../../package.json";
import { database } from "./database";
import { getServerEnvironment } from "./env";

const environment = getServerEnvironment();
const garageRepository = new GarageRepository(database.db);
const odometerRepository = new OdometerRepository(database.db);

/** Safe operational logging: an event name and an error code only, never paths or names. */
const logAttachmentEvent: AttachmentLogger = (event, detail) => {
  console.warn(`[mboard] ${event}${detail?.code ? ` code=${detail.code}` : ""}`);
};

export const fileStorage = new LocalFileStorage(environment.storageDirectory);

export const vehicleService = new VehicleService(garageRepository, odometerRepository);

export const overviewService = new OverviewService(
  garageRepository,
  odometerRepository,
  new OverviewReadRepository(database.db)
);

const maintenanceRepository = new MaintenanceRepository(database.db);

export const maintenanceService = new MaintenanceService(
  garageRepository,
  odometerRepository,
  maintenanceRepository,
  undefined,
  storedFileRemover(fileStorage, logAttachmentEvent)
);

/** Milestone 6: wheels, tire sets and usage periods. */
export const tireService = new TireService(
  garageRepository,
  odometerRepository,
  new TireRepository(database.db),
  (ownerId, vehicleId) => maintenanceRepository.listEvents(ownerId, vehicleId)
);

/** Milestone 7: refuels, their fuel expenses and the owner's stations. */
export const fuelService = new FuelService(garageRepository, new FuelRepository(database.db));

/** Milestone 9: modifications; costs derive only from linked canonical expenses. */
export const modificationService = new ModificationService(
  garageRepository,
  new ModificationRepository(database.db)
);

/** Milestone 8: read-only expense statistics over every canonical expense, refuels included. */
export const expenseStatisticsService = new ExpenseStatisticsService(
  garageRepository,
  new ExpenseStatisticsRepository(database.db),
  odometerRepository
);

const attachmentQuotaBytes =
  environment.MBOARD_TEST_ATTACHMENT_QUOTA_BYTES ?? ATTACHMENT_QUOTA_BYTES;

export const attachmentService = new AttachmentService(
  garageRepository,
  new AttachmentRepository(database.db),
  fileStorage,
  new SharpUploadProcessor(),
  { quotaBytes: attachmentQuotaBytes, log: logAttachmentEvent }
);

/**
 * Milestone 10a: factory facts, option codes and the BMW vehicle image. The CarData archive is
 * parsed in memory and never stored; its image follows the M5b upload pipeline and quota.
 */
export const factorySpecificationService = new FactorySpecificationService(
  garageRepository,
  new FactoryRepository(database.db),
  new CarDataArchiveParser(),
  new SharpUploadProcessor(),
  fileStorage,
  { quotaBytes: attachmentQuotaBytes, log: logAttachmentEvent }
);

/**
 * Milestone 10b: the gallery. Photos are processed into a full WebP and a thumbnail (the original
 * is never kept) and count towards the separate 500 MB gallery quota.
 */
export const galleryService = new GalleryService(
  garageRepository,
  new GalleryRepository(database.db),
  fileStorage,
  new SharpGalleryProcessor(),
  { quotaBytes: GALLERY_QUOTA_BYTES, log: logAttachmentEvent }
);

export const bmwConnectionRepository = new BmwConnectionRepository(database.db);
export const bmwService = new BmwService(bmwConnectionRepository);
export const telemetryRepository = new TelemetryRepository(database.db);

/** Milestone 11a: everything an owner can download, read in one consistent transaction. */
export const dataExportService = new DataExportService(new DataExportRepository(database.db), {
  appVersion: webPackage.version
});

/** Milestone 11a: permanent deletion of archived vehicles (files go after the commit). */
export const vehicleDeletionService = new VehicleDeletionService(
  new VehicleDeletionRepository(database.db),
  fileStorage,
  logAttachmentEvent
);

/** Milestone 11b: an owner's guest links (Settings › Sharing). */
export const guestLinkService = new GuestLinkService(new GuestLinkRepository(database.db));

/** Milestone 11b: what a guest with a valid link may read; only `guest-access.ts` resolves links. */
export const guestViews = new GuestViewRepository(database.db);

/** Milestone 11a: operational metadata; only `administration.ts` may use it. */
export const administrationRepository = new AdministrationRepository(database.db);
export const operationsStatusRepository = new OperationsStatusRepository(database.db);

/** Milestone 12d: the signed-in user's own email reminder switches and preview facts. */
export const reminderSettingsRepository = new ReminderSettingsRepository(database.db);
