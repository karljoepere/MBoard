import "server-only";

import { VehicleService } from "@mboard/domain";
import { GarageRepository, OdometerRepository } from "@mboard/db";

import { database } from "./database";

export const vehicleService = new VehicleService(
  new GarageRepository(database.db),
  new OdometerRepository(database.db)
);
