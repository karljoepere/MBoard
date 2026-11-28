import "server-only";

import { BmwService, VehicleService } from "@mboard/domain";
import {
  BmwConnectionRepository,
  GarageRepository,
  OdometerRepository,
  TelemetryRepository
} from "@mboard/db";

import { database } from "./database";

export const vehicleService = new VehicleService(
  new GarageRepository(database.db),
  new OdometerRepository(database.db)
);

export const bmwConnectionRepository = new BmwConnectionRepository(database.db);
export const bmwService = new BmwService(bmwConnectionRepository);
export const telemetryRepository = new TelemetryRepository(database.db);
