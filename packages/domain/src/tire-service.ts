/**
 * Milestone 6 — wheels and tires service. Resolves the owner's vehicle on every call, applies the
 * field rules and the odometer chronology review, and delegates every mutation to the owner-scoped
 * repository, which re-checks ownership, placement (overlap and km chronology), wheel uniqueness
 * and idempotency inside one transaction under the vehicle's tire lock.
 */
import {
  compareCalendarDates,
  localCalendarDate,
  summarizeRecordedCosts,
  type ExpenseRecord,
  type RecordPrecision,
  type RecordedCostSummary
} from "./maintenance";
import {
  TIRE_KM_MAX,
  isValidTireMarking,
  nearestKnownReading,
  periodFieldsError,
  tireSetDistance,
  tireSetName,
  tireSetStatus,
  wheelSetName,
  type DistanceBefore,
  type KnownReading,
  type PeriodBoundary,
  type PeriodPlacementError,
  type TireDistance,
  type TireDistanceBreakdown,
  type TireSetFields,
  type TireSetRecord,
  type TireSetStatus,
  type TireUsagePeriodRecord,
  type WheelSetFields,
  type WheelSetRecord
} from "./tires";
import { odometerJumpOnDay, type OdometerJump } from "./odometer";
import type {
  ApplicationPrincipal,
  GarageRepositoryPort,
  OdometerRecord,
  OdometerRepositoryPort,
  VehicleRecord
} from "./vehicle-service";

export type TireErrorCode =
  | "not_found"
  | "future_date"
  | PeriodPlacementError
  | "invalid_distance"
  | "invalid_tire_marking"
  /** The switch or wheel change is dated before the open period's start. */
  | "date_before_open_start"
  /** The odometer is lower than the open period's start km. */
  | "km_below_open_start"
  /** The set on the car changed since the dialog loaded (refresh instead of a duplicate). */
  | "stale_tire_state"
  | "idempotency_conflict"
  | "tire_set_archived"
  | "not_mounted_on_wheels"
  | "already_on_car"
  | "not_on_car"
  | "invalid_wheel_set"
  /** The wheels are the current wheels of another (stored) set; confirm moving them. */
  | "wheels_in_use"
  /** The wheels are on the car under another set. */
  | "wheels_on_car"
  | "same_wheels"
  /** A mounted set's wheels change only through "Change wheels". */
  | "use_change_wheels"
  | "tire_set_on_car"
  /** Delete only a never-used set (no periods, expenses or attachments); otherwise archive. */
  | "tire_set_in_use"
  /** Wheels in use cannot be archived; used wheels can only be archived, not deleted. */
  | "wheel_set_in_use"
  /** The odometer conflicts with surrounding readings; confirm to save anyway. */
  | "chronology_review_required"
  /** An open period cannot be closed by an edit (switch instead), nor a closed one reopened. */
  | "period_end_change"
  /** The record was saved elsewhere since the form was filled (M12h). */
  | "record_changed";

export type ReviewReading = {
  km: number;
  measuredAt: Date;
  provenance: "manual" | "bmw";
};

/**
 * Why an entered odometer is asked about: a higher reading before, a lower one after, or (M12h) a
 * jump far above the last reading.
 */
export type ChronologyReview = {
  before: ReviewReading | null;
  after: ReviewReading | null;
  jump?: OdometerJump;
};

export type TireErrorDetail = {
  /** The other tire set using the chosen wheels. */
  otherTireSet?: { id: string; name: string };
  review?: ChronologyReview;
};

export type TireResult<T> =
  { ok: true; value: T } | { ok: false; error: TireErrorCode; detail?: TireErrorDetail };

export type TireCreated<T> = { record: T; created: boolean };

/** Date and odometer of a swap (switch, wheel change or "on the car now"). */
export type SwapPoint = {
  date: string;
  km: number | null;
  kmPrecision: RecordPrecision | null;
};

export type FittingCostInput = {
  amountCents: number | null;
  amountPrecision: RecordPrecision;
  /** The workshop or performer (stored as the expense description). */
  performer: string | null;
};

export type SwitchInput = SwapPoint & {
  targetTireSetId: string;
  /** The open period the dialog saw (`null` = nothing on the car); a mismatch is stale. */
  expectedOpenPeriodId: string | null;
  fittingCost: FittingCostInput | null;
  /**
   * The set has no wheels and is fitted onto the wheels that are on the car; the set taken off
   * becomes "Not mounted on wheels" (M12i). Said explicitly, so that a set whose wheels changed
   * since the review is never mounted differently than the review said.
   */
  fitOntoCarWheels?: boolean;
  idempotencyKey: string;
  confirmChronology: boolean;
};

export type ChangeWheelsInput = SwapPoint & {
  wheelSetId: string;
  expectedOpenPeriodId: string | null;
  idempotencyKey: string;
  confirmChronology: boolean;
  detachWheelsFromOtherSet: boolean;
};

export type MountInput = SwapPoint & {
  expectedOpenPeriodId: string | null;
  confirmChronology: boolean;
};

export type TireSetCreateInput = TireSetFields & {
  idempotencyKey: string;
  /** With `mount`, also the wheels that are on the car: the new tires go onto them (M12i). */
  detachWheelsFromOtherSet: boolean;
  /** "On the car now?": a first mount or a switch to the new set, in the same transaction. */
  mount: MountInput | null;
};

export type TireSetUpdateInput = TireSetFields & { detachWheelsFromOtherSet: boolean };

export type WheelSetCreateInput = WheelSetFields & { idempotencyKey: string };

export type PeriodFields = {
  wheelSetId: string;
  start: PeriodBoundary;
  end: PeriodBoundary | null;
};

export type PastPeriodInput = PeriodFields & { end: PeriodBoundary; idempotencyKey: string };

export type SwitchOutcome = {
  closedPeriodId: string | null;
  openedPeriod: TireUsagePeriodRecord;
  expense: ExpenseRecord | null;
  created: boolean;
};

export type TireSetCreateOutcome = TireCreated<TireSetRecord> & {
  mountedPeriodId: string | null;
};

export type TireSetUnarchiveOutcome = { record: TireSetRecord; wheelsCleared: boolean };

/** Archiving a set can archive its current wheels in the same transaction (M6 follow-up). */
export type TireSetArchiveOptions = { alsoArchiveWheels: boolean };
export type TireSetArchiveOutcome = { record: TireSetRecord; wheelsArchived: boolean };

/** Repository-side inputs carry today's local date for the placement rules. */
type WithToday<T> = T & { today: string };

/**
 * Owner-scoped persistence for wheels and tires. Every method sets the transaction-local RLS owner
 * context, filters by owner and vehicle explicitly, takes the vehicle's tire lock for mutations,
 * and treats foreign or unknown IDs exactly like nonexistent ones.
 */
export interface TireRepositoryPort {
  listWheelSets(ownerId: string, vehicleId: string): Promise<WheelSetRecord[]>;
  listTireSets(ownerId: string, vehicleId: string): Promise<TireSetRecord[]>;
  listPeriods(ownerId: string, vehicleId: string): Promise<TireUsagePeriodRecord[]>;
  /** Expenses linked to any of the vehicle's tire sets. */
  listTireSetExpenses(ownerId: string, vehicleId: string): Promise<ExpenseRecord[]>;
  /** Attachment counts per tire set of the vehicle (sets without files are absent). */
  tireSetAttachmentCounts(ownerId: string, vehicleId: string): Promise<Record<string, number>>;
  createWheelSet(
    ownerId: string,
    vehicleId: string,
    input: WheelSetCreateInput
  ): Promise<TireResult<TireCreated<WheelSetRecord>>>;
  updateWheelSet(
    ownerId: string,
    vehicleId: string,
    wheelSetId: string,
    input: WheelSetFields,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<WheelSetRecord>>;
  setWheelSetArchived(
    ownerId: string,
    vehicleId: string,
    wheelSetId: string,
    archived: boolean
  ): Promise<TireResult<WheelSetRecord>>;
  deleteWheelSet(ownerId: string, vehicleId: string, wheelSetId: string): Promise<TireResult<true>>;
  createTireSet(
    ownerId: string,
    vehicleId: string,
    input: WithToday<TireSetCreateInput>
  ): Promise<TireResult<TireSetCreateOutcome>>;
  updateTireSet(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    input: TireSetUpdateInput,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<TireSetRecord>>;
  /**
   * Archives a set that is not on the car; with `alsoArchiveWheels` its current wheels are
   * archived in the same transaction (both or neither).
   */
  archiveTireSet(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    options: TireSetArchiveOptions
  ): Promise<TireResult<TireSetArchiveOutcome>>;
  unarchiveTireSet(
    ownerId: string,
    vehicleId: string,
    tireSetId: string
  ): Promise<TireResult<TireSetUnarchiveOutcome>>;
  deleteTireSet(ownerId: string, vehicleId: string, tireSetId: string): Promise<TireResult<true>>;
  switchTires(
    ownerId: string,
    vehicleId: string,
    input: WithToday<SwitchInput>
  ): Promise<TireResult<SwitchOutcome>>;
  changeWheels(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    input: WithToday<ChangeWheelsInput>
  ): Promise<TireResult<SwitchOutcome>>;
  createPastPeriod(
    ownerId: string,
    vehicleId: string,
    tireSetId: string,
    input: WithToday<PastPeriodInput>
  ): Promise<TireResult<TireCreated<TireUsagePeriodRecord>>>;
  updatePeriod(
    ownerId: string,
    vehicleId: string,
    periodId: string,
    input: WithToday<PeriodFields>,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<TireUsagePeriodRecord>>;
  deletePeriod(ownerId: string, vehicleId: string, periodId: string): Promise<TireResult<true>>;
}

export type TireSetView = {
  set: TireSetRecord;
  status: TireSetStatus;
  /** The set's current wheels (`null` = not mounted on wheels). */
  wheels: WheelSetRecord | null;
  breakdown: TireDistanceBreakdown;
  /** Newest first. */
  periods: TireUsagePeriodRecord[];
  expenses: ExpenseRecord[];
  costs: RecordedCostSummary;
  attachmentCount: number;
  /** Never used: no periods, linked expenses or attachments. */
  deletable: boolean;
};

export type WheelSetUser = { id: string; name: string; status: TireSetStatus };

export type WheelSetView = {
  wheels: WheelSetRecord;
  /** The non-archived tire set these are the current wheels of (it blocks archiving them). */
  usedBy: WheelSetUser | null;
  /**
   * Every tire set whose current wheels these are, archived ones included (M6 follow-up "Used
   * by"): the non-archived user first, then archived sets by name.
   */
  referencedBy: WheelSetUser[];
  /** Never referenced by any tire set or period. */
  deletable: boolean;
};

export type OdometerHintView = { km: number; measuredAt: Date; provenance: "manual" | "bmw" };

export type WheelsTiresView = {
  vehicle: Pick<VehicleRecord, "id" | "model">;
  today: string;
  odometer: OdometerHintView | null;
  openPeriod: TireUsagePeriodRecord | null;
  /** The set on the car, if any. */
  current: TireSetView | null;
  /** On car first, then stored and archived sets by name. */
  tireSets: TireSetView[];
  wheelSets: WheelSetView[];
};

export type CurrentTireSetup = {
  set: TireSetRecord;
  /** The wheels of the open period. */
  wheels: WheelSetRecord | null;
  distance: TireDistance;
};

export type TireSetChoice = { id: string; name: string; archived: boolean };

const notFound = { ok: false, error: "not_found" } as const;

function placementFailure(error: PeriodPlacementError): { ok: false; error: TireErrorCode } {
  return { ok: false, error };
}

function distanceBeforeValid(before: DistanceBefore): boolean {
  if (before.kind === "new") return before.km === 0;
  if (before.kind === "unknown") return before.km === null;
  return (
    before.km !== null && Number.isInteger(before.km) && before.km >= 0 && before.km <= TIRE_KM_MAX
  );
}

function tireFieldsError(fields: TireSetFields): TireErrorCode | null {
  if (!distanceBeforeValid(fields.distanceBefore)) return "invalid_distance";
  for (const size of [fields.front, fields.rear])
    if (size.marking !== null && !isValidTireMarking(size.marking)) return "invalid_tire_marking";
  return null;
}

function swapPointError(point: SwapPoint, today: string): TireErrorCode | null {
  if ((point.km === null) !== (point.kmPrecision === null)) return "invalid_precision";
  const error = periodFieldsError(
    {
      start: { on: point.date, precision: "exact", km: point.km, kmPrecision: point.kmPrecision },
      end: null
    },
    today
  );
  return error;
}

function compareSets(a: TireSetView, b: TireSetView): number {
  const rank = (view: TireSetView) =>
    view.status === "on_car" ? 0 : view.status === "stored" ? 1 : 2;
  return (
    rank(a) - rank(b) ||
    tireSetName(a.set).localeCompare(tireSetName(b.set)) ||
    a.set.id.localeCompare(b.set.id)
  );
}

function comparePeriodsNewestFirst(a: TireUsagePeriodRecord, b: TireUsagePeriodRecord): number {
  if (a.end === null && b.end !== null) return -1;
  if (b.end === null && a.end !== null) return 1;
  return (
    compareCalendarDates(b.start.on, a.start.on) || b.createdAt.getTime() - a.createdAt.getTime()
  );
}

/**
 * Every tire and wheel set with its status and distance, the set on the car first (Wheels & Tires
 * and guest pages). `reading` is the latest applicable odometer reading.
 */
export function composeWheelsTires(input: {
  wheelSets: readonly WheelSetRecord[];
  tireSets: readonly TireSetRecord[];
  periods: readonly TireUsagePeriodRecord[];
  expenses: readonly ExpenseRecord[];
  attachmentCounts: Readonly<Record<string, number>>;
  reading: Pick<OdometerRecord, "km" | "measuredAt"> | null;
}): Pick<WheelsTiresView, "openPeriod" | "current" | "tireSets" | "wheelSets"> {
  const { wheelSets, tireSets, periods, expenses, attachmentCounts, reading } = input;
  const latestReading = reading
    ? { km: reading.km, localDate: localCalendarDate(reading.measuredAt) }
    : null;
  const openPeriod = periods.find((period) => period.end === null) ?? null;
  const wheelsById = new Map(wheelSets.map((wheels) => [wheels.id, wheels]));
  const views = tireSets.map((set): TireSetView => {
    const setPeriods = periods
      .filter((period) => period.tireSetId === set.id)
      .sort(comparePeriodsNewestFirst);
    const setExpenses = expenses.filter((expense) => expense.tireSetId === set.id);
    const attachmentCount = attachmentCounts[set.id] ?? 0;
    return {
      set,
      status: tireSetStatus(set, openPeriod),
      wheels: set.wheelSetId ? (wheelsById.get(set.wheelSetId) ?? null) : null,
      breakdown: tireSetDistance({
        distanceBefore: set.distanceBefore,
        periods: setPeriods,
        latestReading
      }),
      periods: setPeriods,
      expenses: setExpenses,
      costs: summarizeRecordedCosts(setExpenses),
      attachmentCount,
      deletable: setPeriods.length === 0 && setExpenses.length === 0 && attachmentCount === 0
    };
  });
  views.sort(compareSets);
  const wheelViews = wheelSets.map((wheels): WheelSetView => {
    const user = views.find(
      (view) => view.status !== "archived" && view.set.wheelSetId === wheels.id
    );
    const referencedBy = views
      .filter((view) => view.set.wheelSetId === wheels.id)
      .map((view): WheelSetUser => ({
        id: view.set.id,
        name: tireSetName(view.set),
        status: view.status
      }))
      .sort(
        (a, b) =>
          Number(a.status === "archived") - Number(b.status === "archived") ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id)
      );
    return {
      wheels,
      usedBy: user ? { id: user.set.id, name: tireSetName(user.set), status: user.status } : null,
      referencedBy,
      deletable:
        !tireSets.some((set) => set.wheelSetId === wheels.id) &&
        !periods.some((period) => period.wheelSetId === wheels.id)
    };
  });
  wheelViews.sort(
    (a, b) =>
      Number(a.wheels.archivedAt !== null) - Number(b.wheels.archivedAt !== null) ||
      wheelSetName(a.wheels).localeCompare(wheelSetName(b.wheels)) ||
      a.wheels.id.localeCompare(b.wheels.id)
  );
  return {
    openPeriod,
    current: views.find((view) => view.status === "on_car") ?? null,
    tireSets: views,
    wheelSets: wheelViews
  };
}

/** The set on the car with its open period's wheels; `null` without one. */
export function currentTireSetup(
  view: Pick<WheelsTiresView, "openPeriod" | "current" | "wheelSets">
): CurrentTireSetup | null {
  if (!view.current || !view.openPeriod) return null;
  const wheels = view.wheelSets.find((entry) => entry.wheels.id === view.openPeriod?.wheelSetId);
  return {
    set: view.current.set,
    wheels: wheels?.wheels ?? view.current.wheels,
    distance: view.current.breakdown.distance
  };
}

/**
 * Accepted canonical readings around `date` that disagree with `km`: the nearest higher reading
 * on an earlier day and the nearest lower reading on a later day (Europe/Tallinn local dates).
 * Same-day readings are not compared, because the order within the day is unknown.
 */
export function chronologyReview(
  date: string,
  km: number,
  readings: readonly Pick<OdometerRecord, "km" | "measuredAt" | "provenance" | "reviewStatus">[]
): ChronologyReview | null {
  let before: ReviewReading | null = null;
  let after: ReviewReading | null = null;
  for (const reading of readings) {
    if (reading.reviewStatus !== "accepted") continue;
    const day = localCalendarDate(reading.measuredAt);
    const order = compareCalendarDates(day, date);
    const view = { km: reading.km, measuredAt: reading.measuredAt, provenance: reading.provenance };
    if (order < 0 && reading.km > km && (!before || reading.measuredAt > before.measuredAt))
      before = view;
    if (order > 0 && reading.km < km && (!after || reading.measuredAt < after.measuredAt))
      after = view;
  }
  const jump = odometerJumpOnDay(date, km, readings);
  return before || after || jump ? { before, after, ...(jump ? { jump } : {}) } : null;
}

export class TireService {
  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly odometer: OdometerRepositoryPort,
    private readonly repository: TireRepositoryPort,
    /** Previous-owner work is excluded from the nearest-reading sources. */
    private readonly serviceEventReadings: (
      ownerId: string,
      vehicleId: string
    ) => Promise<
      Array<{
        occurredOn: string;
        occurredOnLatest: string | null;
        odometerKm: number | null;
        odometerPrecision: RecordPrecision | null;
        performer: string | null;
        ownershipScope: "owner" | "previous_owner";
      }>
    >,
    private readonly clock: () => Date = () => new Date()
  ) {}

  today(): string {
    return localCalendarDate(this.clock());
  }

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

  /** The odometer chronology review for a swap, unless confirmed or nothing disagrees. */
  private async reviewSwap(
    principal: ApplicationPrincipal,
    vehicleId: string,
    point: SwapPoint,
    confirmed: boolean
  ): Promise<TireResult<never> | null> {
    if (confirmed || point.km === null) return null;
    const readings = await this.odometer.history(principal.userId, vehicleId);
    const review = chronologyReview(point.date, point.km, readings);
    return review ? { ok: false, error: "chronology_review_required", detail: { review } } : null;
  }

  async view(principal: ApplicationPrincipal, vehicleId: string): Promise<WheelsTiresView | null> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, false);
    if (!vehicle) return null;
    const ownerId = principal.userId;
    const [wheelSets, tireSets, periods, expenses, attachmentCounts, reading] = await Promise.all([
      this.repository.listWheelSets(ownerId, vehicle.id),
      this.repository.listTireSets(ownerId, vehicle.id),
      this.repository.listPeriods(ownerId, vehicle.id),
      this.repository.listTireSetExpenses(ownerId, vehicle.id),
      this.repository.tireSetAttachmentCounts(ownerId, vehicle.id),
      this.odometer.latestApplicable(ownerId, vehicle.id)
    ]);
    return {
      vehicle: { id: vehicle.id, model: vehicle.model },
      today: this.today(),
      odometer: reading
        ? { km: reading.km, measuredAt: reading.measuredAt, provenance: reading.provenance }
        : null,
      ...composeWheelsTires({ wheelSets, tireSets, periods, expenses, attachmentCounts, reading })
    };
  }

  /** The Overview "Current tire setup" card: the set on the car with its period's wheels. */
  async currentSetup(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<CurrentTireSetup | null> {
    const view = await this.view(principal, vehicleId);
    return view ? currentTireSetup(view) : null;
  }

  /** Tire sets for the expense form: non-archived first, then archived (each by name). */
  async tireSetChoices(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<TireSetChoice[]> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return [];
    const sets = await this.repository.listTireSets(principal.userId, vehicleId);
    return sets
      .map((set) => ({ id: set.id, name: tireSetName(set), archived: set.archivedAt !== null }))
      .sort(
        (a, b) =>
          Number(a.archived) - Number(b.archived) ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id)
      );
  }

  /**
   * The known reading nearest to `date` (±60 days): accepted canonical odometer readings (BMW and
   * manual) and the owner's own service events with an odometer; previous owners' events are not
   * used. `null` when none is close enough or the vehicle is not the caller's.
   */
  async nearestReading(
    principal: ApplicationPrincipal,
    vehicleId: string,
    date: string
  ): Promise<KnownReading | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const [readings, events] = await Promise.all([
      this.odometer.history(principal.userId, vehicleId),
      this.serviceEventReadings(principal.userId, vehicleId)
    ]);
    const known: KnownReading[] = [
      ...readings
        .filter((reading) => reading.reviewStatus === "accepted")
        .map((reading): KnownReading => ({
          km: reading.km,
          precision: "exact",
          date: localCalendarDate(reading.measuredAt),
          dateExact: true,
          source: { kind: "odometer", provenance: reading.provenance }
        })),
      ...events
        .filter((event) => event.ownershipScope === "owner" && event.odometerKm !== null)
        .map((event): KnownReading => ({
          km: event.odometerKm as number,
          precision: event.odometerPrecision ?? "exact",
          date: event.occurredOn,
          dateExact: event.occurredOnLatest === null || event.occurredOnLatest === event.occurredOn,
          source: { kind: "service", performer: event.performer }
        }))
    ];
    return nearestKnownReading(date, known);
  }

  // ------------------------------------------------------------------------------------------
  // Wheel sets

  async createWheelSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: WheelSetCreateInput
  ): Promise<TireResult<TireCreated<WheelSetRecord>>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.createWheelSet(principal.userId, vehicleId, input);
  }

  async updateWheelSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    wheelSetId: string,
    input: WheelSetFields,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<WheelSetRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.updateWheelSet(
      principal.userId,
      vehicleId,
      wheelSetId,
      input,
      expectedUpdatedAt
    );
  }

  async setWheelSetArchived(
    principal: ApplicationPrincipal,
    vehicleId: string,
    wheelSetId: string,
    archived: boolean
  ): Promise<TireResult<WheelSetRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.setWheelSetArchived(principal.userId, vehicleId, wheelSetId, archived);
  }

  async deleteWheelSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    wheelSetId: string
  ): Promise<TireResult<true>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.deleteWheelSet(principal.userId, vehicleId, wheelSetId);
  }

  // ------------------------------------------------------------------------------------------
  // Tire sets

  async createTireSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: TireSetCreateInput
  ): Promise<TireResult<TireSetCreateOutcome>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const invalid = tireFieldsError(input);
    if (invalid) return { ok: false, error: invalid };
    const today = this.today();
    if (input.mount) {
      const pointError = swapPointError(input.mount, today);
      if (pointError) return { ok: false, error: pointError };
      if (input.wheelSetId === null) return { ok: false, error: "not_mounted_on_wheels" };
      const review = await this.reviewSwap(
        principal,
        vehicleId,
        input.mount,
        input.mount.confirmChronology
      );
      if (review) return review;
    }
    return this.repository.createTireSet(principal.userId, vehicleId, { ...input, today });
  }

  async updateTireSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    tireSetId: string,
    input: TireSetUpdateInput,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<TireSetRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const invalid = tireFieldsError(input);
    if (invalid) return { ok: false, error: invalid };
    return this.repository.updateTireSet(
      principal.userId,
      vehicleId,
      tireSetId,
      input,
      expectedUpdatedAt
    );
  }

  async archiveTireSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    tireSetId: string,
    options: TireSetArchiveOptions = { alsoArchiveWheels: false }
  ): Promise<TireResult<TireSetArchiveOutcome>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.archiveTireSet(principal.userId, vehicleId, tireSetId, options);
  }

  async unarchiveTireSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    tireSetId: string
  ): Promise<TireResult<TireSetUnarchiveOutcome>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.unarchiveTireSet(principal.userId, vehicleId, tireSetId);
  }

  async deleteTireSet(
    principal: ApplicationPrincipal,
    vehicleId: string,
    tireSetId: string
  ): Promise<TireResult<true>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.deleteTireSet(principal.userId, vehicleId, tireSetId);
  }

  // ------------------------------------------------------------------------------------------
  // Switch, change wheels and periods

  async switchTires(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: SwitchInput
  ): Promise<TireResult<SwitchOutcome>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const today = this.today();
    const pointError = swapPointError(input, today);
    if (pointError) return { ok: false, error: pointError };
    if (
      input.fittingCost?.amountPrecision === "approximate" &&
      input.fittingCost.amountCents === null
    )
      return { ok: false, error: "invalid_precision" };
    const review = await this.reviewSwap(principal, vehicleId, input, input.confirmChronology);
    if (review) return review;
    return this.repository.switchTires(principal.userId, vehicleId, { ...input, today });
  }

  async changeWheels(
    principal: ApplicationPrincipal,
    vehicleId: string,
    tireSetId: string,
    input: ChangeWheelsInput
  ): Promise<TireResult<SwitchOutcome>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const today = this.today();
    const pointError = swapPointError(input, today);
    if (pointError) return { ok: false, error: pointError };
    const review = await this.reviewSwap(principal, vehicleId, input, input.confirmChronology);
    if (review) return review;
    return this.repository.changeWheels(principal.userId, vehicleId, tireSetId, {
      ...input,
      today
    });
  }

  async createPastPeriod(
    principal: ApplicationPrincipal,
    vehicleId: string,
    tireSetId: string,
    input: PastPeriodInput
  ): Promise<TireResult<TireCreated<TireUsagePeriodRecord>>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const today = this.today();
    const error = periodFieldsError(input, today);
    if (error) return placementFailure(error);
    return this.repository.createPastPeriod(principal.userId, vehicleId, tireSetId, {
      ...input,
      today
    });
  }

  async updatePeriod(
    principal: ApplicationPrincipal,
    vehicleId: string,
    periodId: string,
    input: PeriodFields,
    expectedUpdatedAt?: Date
  ): Promise<TireResult<TireUsagePeriodRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const today = this.today();
    const error = periodFieldsError(input, today);
    if (error) return placementFailure(error);
    return this.repository.updatePeriod(
      principal.userId,
      vehicleId,
      periodId,
      { ...input, today },
      expectedUpdatedAt
    );
  }

  async deletePeriod(
    principal: ApplicationPrincipal,
    vehicleId: string,
    periodId: string
  ): Promise<TireResult<true>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.deletePeriod(principal.userId, vehicleId, periodId);
  }
}
