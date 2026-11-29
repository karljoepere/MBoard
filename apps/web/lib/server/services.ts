import "server-only";

import { BmwService, MaintenanceService, OverviewService, VehicleService } from "@mboard/domain";
import {
  BmwConnectionRepository,
  GarageRepository,
  MaintenanceRepository,
  OdometerRepository,
  OverviewReadRepository,
  TelemetryRepository
} from "@mboard/db";

import { database } from "./database";

const garageRepository = new GarageRepository(database.db);
const odometerRepository = new OdometerRepository(database.db);

export const vehicleService = new VehicleService(garageRepository, odometerRepository);

export const overviewService = new OverviewService(
  garageRepository,
  odometerRepository,
  new OverviewReadRepository(database.db)
);

export const maintenanceService = new MaintenanceService(
  garageRepository,
  odometerRepository,
  new MaintenanceRepository(database.db)
);

export const bmwConnectionRepository = new BmwConnectionRepository(database.db);
export const bmwService = new BmwService(bmwConnectionRepository);
export const telemetryRepository = new TelemetryRepository(database.db);
