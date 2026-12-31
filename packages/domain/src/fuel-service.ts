/**
 * Milestone 7 — fuel log service (ADR-019). Resolves the owner's vehicle on every call, applies the
 * field rules and the vehicle's grade options, and delegates every mutation to the owner-scoped
 * repository, which re-checks ownership, the grade against the locked vehicle, station identity
 * and idempotency, and keeps the refuel's own expense in sync inside one transaction.
 */
import {
  filterRefuelsByYear,
  gradeAllowed,
  isValidRefuelLitres,
  isValidRefuelTotal,
  isValidStationLocation,
  monthlyChartMeaningful,
  monthlySpending,
  normalizeStationLocation,
  paginateRefuels,
  priceChartMeaningful,
  pricePoints,
  refuelGradeOptions,
  refuelListVersion,
  refuelPriceMilli,
  refuelYears,
  stationChips,
  summarizeRefuels,
  topStations,
  zonedDateTimeInputValue,
  type FuelChain,
  type FuelGrade,
  type FuelStationRecord,
  type FuelStationUsage,
  type FuelSummary,
  type MonthlySpending,
  type PricePoint,
  type RefuelGradeOptions,
  type RefuelRecord,
  type RefuelSortKey,
  type StationRanking
} from "./fuel";
import { bmwDataState, type OverviewLinkRecord } from "./overview-service";
import type { ApplicationPrincipal, GarageRepositoryPort, VehicleRecord } from "./vehicle-service";

export type FuelErrorCode =
  | "not_found"
  /** The refuel time is in the future (beyond a five-minute clock skew). */
  | "future_time"
  | "invalid_time"
  | "invalid_litres"
  | "invalid_total"
  /** The grade is not offered for this vehicle's fuel type. */
  | "invalid_grade"
  /** The vehicle's fuel type (electric, other or unset) records no refuels. */
  | "refuels_unsupported"
  /** The chosen station is not one of the owner's stations. */
  | "invalid_station"
  | "invalid_location"
  /** Renaming would give the station the chain and location of another station. */
  | "station_exists"
  | "idempotency_conflict"
  /** The kilometres are not a whole number from 0 to 9,999,999. */
  | "invalid_odometer"
  /** An odometer came with a refuel, but the car gets its kilometres from BMW (M12i). */
  | "odometer_from_bmw"
  /** The record was saved elsewhere since the form was filled (M12h). */
  | "record_changed";

export type FuelResult<T> = { ok: true; value: T } | { ok: false; error: FuelErrorCode };

/** An existing station of the owner, or a chain and location (found or created on save). */
export type RefuelStationInput =
  { kind: "existing"; stationId: string } | { kind: "new"; chain: FuelChain; location: string };

export type RefuelFields = {
  station: RefuelStationInput;
  refuelledAt: Date;
  grade: FuelGrade;
  litres: number;
  totalCents: number;
};

/** Typed with a refuel of a car without BMW data (M12i, ADR-033). */
export type RefuelOdometerInput = {
  km: number;
  /** Save a reading far above the last one (ADR-032). */
  confirmJump: boolean;
};

export type RefuelCreateInput = RefuelFields & {
  idempotencyKey: string;
  odometer?: RefuelOdometerInput | null;
};

/** What became of the reading: new, set aside for review, there already, or marked as wrong. */
export type RefuelOdometerOutcome = "recorded" | "needs_review" | "duplicate" | "rejected";

export type RefuelCreated<R> = {
  record: R;
  created: boolean;
  /** `null` without an odometer and for a replay, which saves nothing. */
  odometer: RefuelOdometerOutcome | null;
};

export type StationRenameInput = { chain: FuelChain; location: string };

export type RefuelWithStation = RefuelRecord & { station: FuelStationRecord };

/**
 * Owner-scoped persistence for refuels and stations. Every method sets the transaction-local RLS
 * owner context, filters by owner (and vehicle) explicitly, and treats foreign or unknown IDs
 * exactly like nonexistent ones. Creating, editing and deleting a refuel writes its expense in the
 * same transaction.
 */
export interface FuelRepositoryPort {
  /** The vehicle's BMW link, enabled or not. */
  bmwLink(ownerId: string, vehicleId: string): Promise<OverviewLinkRecord | null>;
  /** The owner's stations with their refuel counts over all vehicles. */
  listStations(ownerId: string): Promise<FuelStationUsage[]>;
  /** The vehicle's refuels with their stations, newest first. */
  listRefuels(ownerId: string, vehicleId: string): Promise<RefuelWithStation[]>;
  /**
   * Saves the refuel, its expense and an odometer reading together. A far too high reading that
   * isn't confirmed throws `OdometerJumpError`, and nothing is saved.
   */
  createRefuel(
    ownerId: string,
    vehicleId: string,
    input: RefuelCreateInput
  ): Promise<FuelResult<RefuelCreated<RefuelWithStation>>>;
  updateRefuel(
    ownerId: string,
    vehicleId: string,
    refuelId: string,
    input: RefuelFields,
    expectedUpdatedAt?: Date
  ): Promise<FuelResult<RefuelWithStation>>;
  /** Deletes the refuel and its expense together. */
  deleteRefuel(ownerId: string, vehicleId: string, refuelId: string): Promise<FuelResult<true>>;
  /** Renames a station everywhere (its refuels' expense descriptions follow). */
  renameStation(
    ownerId: string,
    stationId: string,
    input: StationRenameInput
  ): Promise<FuelResult<FuelStationRecord>>;
}

export type RefuelEntryView = RefuelWithStation & { priceMilli: number };

export type RefuelListPage = {
  entries: RefuelEntryView[];
  nextCursor: string | null;
  /** Refuels under the year filter, not just this page. */
  totalCount: number;
  version: string;
};

export type TopStationView = StationRanking & { station: FuelStationRecord };

export type FuelPageView = {
  vehicle: Pick<VehicleRecord, "id" | "model" | "fuelType">;
  options: RefuelGradeOptions;
  /** `null` is All time. */
  year: number | null;
  /** Years with refuels, newest first. */
  years: number[];
  summary: FuelSummary;
  topStations: TopStationView[];
  /** `null` when a monthly chart would not be meaningful. */
  monthly: MonthlySpending[] | null;
  /** `null` with fewer than two refuels. */
  prices: PricePoint[] | null;
  list: RefuelListPage;
  /** The owner's stations (for renaming and the form's suggestions). */
  stations: FuelStationUsage[];
};

/** What the Add/Edit refuel dialog needs. */
export type RefuelFormContext = {
  vehicleId: string;
  options: RefuelGradeOptions;
  /** "Now" as a Europe/Tallinn `datetime-local` value. */
  now: string;
  /** Up to four most-used stations. */
  chips: FuelStationRecord[];
  /** Every station of the owner, for "Other station…" suggestions. */
  stations: FuelStationRecord[];
  /** Offer the odometer field: the car doesn't get its kilometres from BMW (M12i). */
  asksOdometer: boolean;
};

const ODOMETER_MAX_KM = 9_999_999;

/** Clock skew accepted for a refuel time "now". */
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const EARLIEST_REFUEL = Date.UTC(1900, 0, 1);

const notFound = { ok: false, error: "not_found" } as const;

function fieldsError(fields: RefuelFields, now: Date): FuelErrorCode | null {
  const time = fields.refuelledAt.getTime();
  if (Number.isNaN(time) || time < EARLIEST_REFUEL) return "invalid_time";
  if (time > now.getTime() + FUTURE_TOLERANCE_MS) return "future_time";
  if (!isValidRefuelLitres(fields.litres)) return "invalid_litres";
  if (!isValidRefuelTotal(fields.totalCents)) return "invalid_total";
  if (fields.station.kind === "new" && !isValidStationLocation(fields.station.location))
    return "invalid_location";
  return null;
}

function normalizedFields<T extends RefuelFields>(fields: T): T {
  return fields.station.kind === "new"
    ? {
        ...fields,
        station: { ...fields.station, location: normalizeStationLocation(fields.station.location) }
      }
    : fields;
}

function entryView(refuel: RefuelWithStation): RefuelEntryView {
  return { ...refuel, priceMilli: refuelPriceMilli(refuel) ?? 0 };
}

export class FuelService {
  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly repository: FuelRepositoryPort,
    private readonly clock: () => Date = () => new Date()
  ) {}

  private async ownedVehicle(
    principal: ApplicationPrincipal,
    vehicleId: string,
    forMutation: boolean
  ): Promise<VehicleRecord | null> {
    const vehicle = await this.garage.find(principal.userId, vehicleId);
    if (!vehicle || vehicle.ownerId !== principal.userId) return null;
    if (forMutation && vehicle.archivedAt !== null) return null;
    return vehicle;
  }

  private validate(vehicle: VehicleRecord, fields: RefuelFields): FuelErrorCode | null {
    const invalid = fieldsError(fields, this.clock());
    if (invalid) return invalid;
    const options = refuelGradeOptions(vehicle.fuelType, vehicle.preferredFuelGrade);
    if (!options.supported) return "refuels_unsupported";
    return gradeAllowed(options, fields.grade) ? null : "invalid_grade";
  }

  /** One page of the vehicle's refuels under the year filter (`null` = All time). */
  async refuelPage(
    principal: ApplicationPrincipal,
    vehicleId: string,
    year: number | null,
    page: { after: RefuelSortKey | null; limit: number }
  ): Promise<RefuelListPage | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const refuels = filterRefuelsByYear(
      await this.repository.listRefuels(principal.userId, vehicleId),
      year
    );
    const { entries, nextCursor } = paginateRefuels(refuels, page.after, page.limit);
    return {
      entries: entries.map(entryView),
      nextCursor,
      totalCount: refuels.length,
      version: refuelListVersion(refuels)
    };
  }

  /** The Fuel page: summary, top stations, charts and the first page of the list. */
  async view(
    principal: ApplicationPrincipal,
    vehicleId: string,
    year: number | null,
    pageSize: number
  ): Promise<FuelPageView | null> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, false);
    if (!vehicle) return null;
    const [all, stations] = await Promise.all([
      this.repository.listRefuels(principal.userId, vehicle.id),
      this.repository.listStations(principal.userId)
    ]);
    const refuels = filterRefuelsByYear(all, year);
    const stationById = new Map(all.map((refuel) => [refuel.station.id, refuel.station]));
    const months = monthlySpending(refuels);
    const prices = pricePoints(refuels);
    const { entries, nextCursor } = paginateRefuels(refuels, null, pageSize);
    return {
      vehicle: { id: vehicle.id, model: vehicle.model, fuelType: vehicle.fuelType },
      options: refuelGradeOptions(vehicle.fuelType, vehicle.preferredFuelGrade),
      year,
      years: refuelYears(all),
      summary: summarizeRefuels(refuels),
      topStations: topStations(refuels).map((ranking) => ({
        ...ranking,
        station: stationById.get(ranking.stationId) as FuelStationRecord
      })),
      monthly: monthlyChartMeaningful(months) ? months : null,
      prices: priceChartMeaningful(prices) ? prices : null,
      list: {
        entries: entries.map(entryView),
        nextCursor,
        totalCount: refuels.length,
        version: refuelListVersion(refuels)
      },
      stations
    };
  }

  async formContext(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<RefuelFormContext | null> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, false);
    if (!vehicle) return null;
    const [usages, link] = await Promise.all([
      this.repository.listStations(principal.userId),
      this.repository.bmwLink(principal.userId, vehicle.id)
    ]);
    return {
      vehicleId: vehicle.id,
      options: refuelGradeOptions(vehicle.fuelType, vehicle.preferredFuelGrade),
      now: zonedDateTimeInputValue(this.clock()),
      chips: stationChips(usages),
      stations: usages.map((usage) => usage.station),
      asksOdometer: !bmwDataState(link).receivesData
    };
  }

  async stations(principal: ApplicationPrincipal): Promise<FuelStationUsage[]> {
    return this.repository.listStations(principal.userId);
  }

  async createRefuel(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: RefuelCreateInput
  ): Promise<FuelResult<RefuelCreated<RefuelEntryView>>> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, true);
    if (!vehicle) return notFound;
    const fields = normalizedFields(input);
    const invalid = this.validate(vehicle, fields);
    if (invalid) return { ok: false, error: invalid };
    const km = fields.odometer?.km ?? 0;
    if (!Number.isInteger(km) || km < 0 || km > ODOMETER_MAX_KM)
      return { ok: false, error: "invalid_odometer" };
    const result = await this.repository.createRefuel(principal.userId, vehicle.id, fields);
    if (!result.ok) return result;
    return {
      ok: true,
      value: { ...result.value, record: entryView(result.value.record) }
    };
  }

  async updateRefuel(
    principal: ApplicationPrincipal,
    vehicleId: string,
    refuelId: string,
    input: RefuelFields,
    expectedUpdatedAt?: Date
  ): Promise<FuelResult<RefuelEntryView>> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, true);
    if (!vehicle) return notFound;
    const fields = normalizedFields(input);
    const invalid = this.validate(vehicle, fields);
    if (invalid) return { ok: false, error: invalid };
    const result = await this.repository.updateRefuel(
      principal.userId,
      vehicle.id,
      refuelId,
      fields,
      expectedUpdatedAt
    );
    return result.ok ? { ok: true, value: entryView(result.value) } : result;
  }

  async deleteRefuel(
    principal: ApplicationPrincipal,
    vehicleId: string,
    refuelId: string
  ): Promise<FuelResult<true>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.deleteRefuel(principal.userId, vehicleId, refuelId);
  }

  async renameStation(
    principal: ApplicationPrincipal,
    stationId: string,
    input: StationRenameInput
  ): Promise<FuelResult<FuelStationRecord>> {
    if (!isValidStationLocation(input.location)) return { ok: false, error: "invalid_location" };
    return this.repository.renameStation(principal.userId, stationId, {
      chain: input.chain,
      location: normalizeStationLocation(input.location)
    });
  }
}
