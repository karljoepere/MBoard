import "server-only";

import {
  ATTACHMENT_QUOTA_BYTES,
  AttachmentService,
  BmwService,
  ExpenseStatisticsService,
  FuelService,
  MaintenanceService,
  ModificationService,
  OverviewService,
  TireService,
  VehicleService,
  storedFileRemover,
  type AttachmentLogger
} from "@mboard/domain";
import {
  AttachmentRepository,
  BmwConnectionRepository,
  ExpenseStatisticsRepository,
  FuelRepository,
  GarageRepository,
  MaintenanceRepository,
  ModificationRepository,
  OdometerRepository,
  OverviewReadRepository,
  TelemetryRepository,
  TireRepository
} from "@mboard/db";
import { LocalFileStorage } from "@mboard/integrations";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";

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
  new ExpenseStatisticsRepository(database.db)
);

export const attachmentService = new AttachmentService(
  garageRepository,
  new AttachmentRepository(database.db),
  fileStorage,
  new SharpUploadProcessor(),
  {
    quotaBytes: environment.MBOARD_TEST_ATTACHMENT_QUOTA_BYTES ?? ATTACHMENT_QUOTA_BYTES,
    log: logAttachmentEvent
  }
);

export const bmwConnectionRepository = new BmwConnectionRepository(database.db);
export const bmwService = new BmwService(bmwConnectionRepository);
export const telemetryRepository = new TelemetryRepository(database.db);
