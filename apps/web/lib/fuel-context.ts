/**
 * Plain, serializable props for the refuel dialog, built from the service's form context on the
 * server or from the same context fetched as JSON by the Add refuel quick action.
 */
import {
  zonedDateTimeInputValue,
  type FuelGrade,
  type FuelStationRecord,
  type RefuelFormContext,
  type RefuelGradeOptions
} from "@mboard/domain";

import { OTHER_STATION, type RefuelDraft, type StationOption } from "./client/fuel-forms";

export type RefuelFormProps = {
  vehicleId: string;
  options: RefuelGradeOptions;
  now: string;
  chips: StationOption[];
  stations: StationOption[];
  /** Offer the odometer field in a new refuel (M12i): only for a car without BMW data. */
  asksOdometer: boolean;
};

function option(station: Pick<FuelStationRecord, "id" | "chain" | "location">): StationOption {
  return { id: station.id, chain: station.chain, location: station.location };
}

export function refuelFormProps(context: RefuelFormContext): RefuelFormProps {
  return {
    vehicleId: context.vehicleId,
    options: context.options,
    now: context.now,
    chips: context.chips.map(option),
    stations: context.stations.map(option),
    asksOdometer: context.asksOdometer
  };
}

/** A new refuel: the first chip (or Other), the default grade and "now". */
export function emptyRefuelDraft(props: RefuelFormProps): RefuelDraft {
  return {
    station: props.chips[0]?.id ?? OTHER_STATION,
    chain: "",
    location: "",
    grade: props.options.supported ? props.options.defaultGrade : "98",
    litres: "",
    total: "",
    odometerKm: "",
    refuelledAt: props.now
  };
}

/** The edit draft of a stored refuel (accepts the JSON form with string dates). */
export function refuelDraft(entry: {
  refuelledAt: Date | string;
  station: StationOption;
  grade: FuelGrade;
  litres: number;
  totalCents: number;
  updatedAt: Date | string;
}): { draft: RefuelDraft; station: StationOption } {
  return {
    draft: {
      station: entry.station.id,
      chain: "",
      location: "",
      grade: entry.grade,
      litres: entry.litres.toFixed(2),
      total: (entry.totalCents / 100).toFixed(2),
      refuelledAt: zonedDateTimeInputValue(new Date(entry.refuelledAt)),
      updatedAt: new Date(entry.updatedAt).toISOString()
    },
    station: option(entry.station)
  };
}
