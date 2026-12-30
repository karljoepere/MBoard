import {
  DEFAULT_HISTORY_FILTER,
  buildHistory,
  compareCalendarDates,
  compareDueUrgency,
  evaluateDueStatus,
  historyVersion,
  isValidDateRange,
  isValidSourceReference,
  localCalendarDate,
  maintenanceTypeName,
  paginateHistory,
  performedWorkForSchedule,
  selectOpenActionItems,
  selectOverviewMaintenance,
  type ActionItemKind,
  type ActionItemPriority,
  type ActionItemRecord,
  type ActionItemStatus,
  type Coverage,
  type ExpenseCategory,
  type ExpenseRecord,
  type HistoryEntry,
  type HistoryFilter,
  type HistorySortKey,
  type HistoryView,
  type RecordedCostSummary,
  type MaintenanceCatalogueKey,
  type MaintenanceScheduleRecord,
  type OverviewMaintenanceSection,
  type OwnershipScope,
  type RecordPrecision,
  type RecordSource,
  type ScheduleStatusView,
  type ScheduleWorkItem,
  type ServiceEventRecord
} from "./maintenance";
import type { StoredFileRemover } from "./attachments";
import { odometerJumpOnDay, type OdometerJump } from "./odometer";
import type {
  ApplicationPrincipal,
  GarageRepositoryPort,
  OdometerRepositoryPort,
  VehicleRecord
} from "./vehicle-service";

export type ScheduleTypeInput =
  | { kind: "catalogue"; key: MaintenanceCatalogueKey }
  | { kind: "custom"; customTypeId: string }
  | { kind: "new_custom"; name: string };

export type ScheduleFields = {
  intervalKm: number | null;
  intervalMonths: number | null;
  notes: string | null;
  baselineOn: string | null;
  baselineKm: number | null;
};

export type ScheduleCreateInput = ScheduleFields & { type: ScheduleTypeInput };
export type ScheduleUpdateInput = ScheduleFields & { active: boolean };

export type WorkItemInput = {
  description: string;
  scheduleId: string | null;
  performed: boolean;
};

/** Where a new record came from (M5c). Forms always create `app`; only the importer differs. */
export type RecordProvenance = {
  source: RecordSource;
  /** Short reference such as an invoice number (≤ 120 characters); never edited in forms. */
  sourceReference: string | null;
};

export const APP_PROVENANCE: RecordProvenance = { source: "app", sourceReference: null };

/** Editable event fields. Provenance is set at creation and kept by edits. */
export type ServiceEventFields = {
  ownershipScope: OwnershipScope;
  occurredOn: string;
  /** Latest possible date when the exact day is unknown; `null` = exact. */
  occurredOnLatest: string | null;
  odometerKm: number | null;
  /** Required exactly when `odometerKm` is set. */
  odometerPrecision: RecordPrecision | null;
  performer: string | null;
  notes: string | null;
  coverage: Coverage;
  workItems: WorkItemInput[];
};

export type EventExpenseInput = {
  category: ExpenseCategory;
  amountCents: number | null;
  amountPrecision: RecordPrecision;
  description: string | null;
};

export type ServiceEventCreateInput = ServiceEventFields &
  RecordProvenance & {
    idempotencyKey: string;
    /**
     * At most one payment recorded with the event; `null` records no expense. It takes the
     * event's dates and provenance. A previous-owner event accepts none.
     */
    expense: EventExpenseInput | null;
  };

export type ExpenseFields = {
  occurredOn: string;
  occurredOnLatest: string | null;
  category: ExpenseCategory;
  amountCents: number | null;
  amountPrecision: RecordPrecision;
  description: string | null;
  eventId: string | null;
  /** Optional tire set of the vehicle (M6); `null` = none. */
  tireSetId: string | null;
  /** Optional modification of the vehicle (M9); never with a tire set or on a fuel expense. */
  modificationId: string | null;
};

export type ExpenseCreateInput = ExpenseFields & RecordProvenance & { idempotencyKey: string };

export type ActionItemFields = {
  kind: ActionItemKind;
  title: string;
  status: ActionItemStatus;
  priority: ActionItemPriority;
  deadlineOn: string | null;
  estimatedCostCents: number | null;
  notes: string | null;
  resolvedByEventId: string | null;
};

export type ActionItemCreateInput = ActionItemFields & { idempotencyKey: string };

export type MaintenanceErrorCode =
  | "not_found"
  | "future_date"
  | "invalid_schedule"
  | "invalid_custom_type"
  | "invalid_event"
  /** The linked tire set is not this vehicle's (M6). */
  | "invalid_tire_set"
  /** The linked modification is not this vehicle's, or the expense is a fuel expense (M9). */
  | "invalid_modification"
  /** An expense belongs to a tire set or a modification, not both (M9). */
  | "expense_link_conflict"
  | "duplicate_active_schedule"
  | "idempotency_conflict"
  | "linked_expenses_confirmation_required"
  | "attachment_deletion_confirmation_required"
  /** Latest possible date earlier than the earliest (M5c). */
  | "invalid_date_range"
  /** Odometer precision without km (or km without precision), or an approximate unknown amount. */
  | "invalid_precision"
  | "invalid_source_reference"
  /** Previous-owner work never carries expenses (M5c, D1). */
  | "previous_owner_costs"
  /** M7: the expense belongs to a refuel and changes only with it (Fuel page). */
  | "refuel_owned"
  /** The record was saved elsewhere since the form was filled (M12h). */
  | "record_changed"
  /** The odometer is far above the last reading; confirm to save anyway (M12h). */
  | "odometer_jump_confirmation_required";

export type MaintenanceResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: MaintenanceErrorCode; detail?: { jump: OdometerJump } };

export type EventUpdateOptions = {
  expectedUpdatedAt?: Date | undefined;
  /** Also move the linked expenses that have the event's previous date (M12h). */
  moveExpenseDates?: boolean | undefined;
};

export type CreatedResult<T> = { record: T; created: boolean };

export type EventDeletion = {
  deletedExpenses: number;
  unlinkedActionItems: number;
  /** Attached files deleted because the event (or its deleted expenses) held their last link. */
  deletedAttachments: number;
};

export type RecordDeletion = { deletedAttachments: number };

/** Repository deletion results also carry the storage keys to remove after the commit. */
export type StoredDeletion<T> = T & { removedStorageKeys: string[] };

export type CustomTypeRecord = { id: string; name: string };

/**
 * Owner-scoped persistence for maintenance and history. Every method sets the transaction-local
 * RLS owner context, filters by owner and vehicle explicitly, and treats foreign or unknown IDs
 * exactly like nonexistent ones.
 */
export interface MaintenanceRepositoryPort {
  listCustomTypes(ownerId: string): Promise<CustomTypeRecord[]>;
  listSchedules(ownerId: string, vehicleId: string): Promise<MaintenanceScheduleRecord[]>;
  listScheduleWorkItems(ownerId: string, vehicleId: string): Promise<ScheduleWorkItem[]>;
  createSchedule(
    ownerId: string,
    vehicleId: string,
    input: ScheduleCreateInput
  ): Promise<MaintenanceResult<MaintenanceScheduleRecord>>;
  updateSchedule(
    ownerId: string,
    vehicleId: string,
    scheduleId: string,
    input: ScheduleUpdateInput,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<MaintenanceScheduleRecord>>;
  listEvents(ownerId: string, vehicleId: string): Promise<ServiceEventRecord[]>;
  /** The owner's event with this idempotency key in any of their vehicles (read-only). */
  findEventByIdempotencyKey(
    ownerId: string,
    idempotencyKey: string
  ): Promise<ServiceEventRecord | null>;
  /** The owner's expense with this idempotency key in any of their vehicles (read-only). */
  findExpenseByIdempotencyKey(
    ownerId: string,
    idempotencyKey: string
  ): Promise<ExpenseRecord | null>;
  findEvent(
    ownerId: string,
    vehicleId: string,
    eventId: string
  ): Promise<ServiceEventRecord | null>;
  createEvent(
    ownerId: string,
    vehicleId: string,
    input: ServiceEventCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ServiceEventRecord>>>;
  updateEvent(
    ownerId: string,
    vehicleId: string,
    eventId: string,
    input: ServiceEventFields,
    options?: EventUpdateOptions
  ): Promise<MaintenanceResult<ServiceEventRecord>>;
  /**
   * Deletes the event, its work items and (confirmed) linked expenses, removes their attachment
   * links and deletes files left without a link only with `confirmAttachmentDeletion`.
   */
  deleteEvent(
    ownerId: string,
    vehicleId: string,
    eventId: string,
    confirmLinkedExpenseDeletion: boolean,
    confirmAttachmentDeletion: boolean
  ): Promise<MaintenanceResult<StoredDeletion<EventDeletion>>>;
  listExpenses(ownerId: string, vehicleId: string): Promise<ExpenseRecord[]>;
  createExpense(
    ownerId: string,
    vehicleId: string,
    input: ExpenseCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ExpenseRecord>>>;
  updateExpense(
    ownerId: string,
    vehicleId: string,
    expenseId: string,
    input: ExpenseFields,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<ExpenseRecord>>;
  deleteExpense(
    ownerId: string,
    vehicleId: string,
    expenseId: string,
    confirmAttachmentDeletion: boolean
  ): Promise<MaintenanceResult<StoredDeletion<RecordDeletion>>>;
  listActionItems(ownerId: string, vehicleId: string): Promise<ActionItemRecord[]>;
  createActionItem(
    ownerId: string,
    vehicleId: string,
    input: ActionItemCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ActionItemRecord>>>;
  updateActionItem(
    ownerId: string,
    vehicleId: string,
    itemId: string,
    input: ActionItemFields,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<ActionItemRecord>>;
  deleteActionItem(
    ownerId: string,
    vehicleId: string,
    itemId: string,
    confirmAttachmentDeletion: boolean
  ): Promise<MaintenanceResult<StoredDeletion<RecordDeletion>>>;
}

export type MaintenanceView = {
  vehicle: Pick<VehicleRecord, "id" | "model">;
  /** Canonical latest applicable odometer (manual or BMW) used for distance status. */
  odometer: { km: number; measuredAt: Date; provenance: "manual" | "bmw" } | null;
  today: string;
  active: ScheduleStatusView[];
  inactive: ScheduleStatusView[];
};

/** One History page plus the facts about the whole filtered timeline (M5d). */
export type HistoryPageView = {
  /** This page of the filtered owner timeline, in timeline order. */
  entries: HistoryEntry[];
  nextCursor: string | null;
  /** Entries in the whole filtered timeline (not just this page). */
  totalCount: number;
  /** Recorded costs of the whole filtered timeline. */
  costs: RecordedCostSummary;
  /** Fingerprint of the whole filtered timeline; see `historyVersion`. */
  version: string;
  previousOwnerEvents: ServiceEventRecord[];
  /** The deep-linked entry, when requested and found. */
  selected: HistoryEntry | null;
};

export type OverviewMaintenanceSummary = {
  maintenance: OverviewMaintenanceSection;
  openActionItems: ActionItemRecord[];
  recentHistory: HistoryEntry[];
};

/** Every schedule with its due status, the most urgent first (Maintenance and guest pages). */
export function composeScheduleViews(input: {
  schedules: readonly MaintenanceScheduleRecord[];
  workItems: readonly ScheduleWorkItem[];
  currentKm: number | null;
  today: string;
}): ScheduleStatusView[] {
  return input.schedules
    .map((schedule) => ({
      schedule,
      name: maintenanceTypeName(schedule.type),
      evaluation: evaluateDueStatus({
        schedule,
        performed: performedWorkForSchedule(schedule.id, input.workItems),
        currentKm: input.currentKm,
        today: input.today
      })
    }))
    .sort(compareDueUrgency);
}

const notFound = { ok: false, error: "not_found" } as const;
const futureDate = { ok: false, error: "future_date" } as const;

/** Field rules shared by forms and the importer; the database CHECKs enforce them again. */
export function eventFieldsError(
  input: ServiceEventFields & Partial<RecordProvenance>
): MaintenanceErrorCode | null {
  if (!isValidDateRange(input.occurredOn, input.occurredOnLatest)) return "invalid_date_range";
  if ((input.odometerKm === null) !== (input.odometerPrecision === null))
    return "invalid_precision";
  if (input.sourceReference != null && !isValidSourceReference(input.sourceReference))
    return "invalid_source_reference";
  return null;
}

export function expenseFieldsError(
  input: Pick<
    ExpenseFields,
    "occurredOn" | "occurredOnLatest" | "amountCents" | "amountPrecision"
  > &
    Partial<RecordProvenance>
): MaintenanceErrorCode | null {
  if (!isValidDateRange(input.occurredOn, input.occurredOnLatest)) return "invalid_date_range";
  if (input.amountPrecision === "approximate" && input.amountCents === null)
    return "invalid_precision";
  if (input.sourceReference != null && !isValidSourceReference(input.sourceReference))
    return "invalid_source_reference";
  return null;
}

function eventCreateError(input: ServiceEventCreateInput): MaintenanceErrorCode | null {
  const fields = eventFieldsError(input);
  if (fields) return fields;
  if (input.expense && input.ownershipScope === "previous_owner") return "previous_owner_costs";
  if (input.expense)
    return expenseFieldsError({
      occurredOn: input.occurredOn,
      occurredOnLatest: input.occurredOnLatest,
      amountCents: input.expense.amountCents,
      amountPrecision: input.expense.amountPrecision
    });
  return null;
}

export class MaintenanceService {
  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly odometer: OdometerRepositoryPort,
    private readonly repository: MaintenanceRepositoryPort,
    private readonly clock: () => Date = () => new Date(),
    /** Removes stored files after a delete committed (wired to the private file storage). */
    private readonly removeStoredFiles: StoredFileRemover = async () => {}
  ) {}

  private async afterCommit<T extends { removedStorageKeys: string[] }>(
    result: MaintenanceResult<T>
  ): Promise<MaintenanceResult<Omit<T, "removedStorageKeys">>> {
    if (!result.ok) return result;
    const { removedStorageKeys, ...value } = result.value;
    if (removedStorageKeys.length > 0) await this.removeStoredFiles(removedStorageKeys);
    return { ok: true, value };
  }

  /** Today's local calendar date in Europe/Tallinn. */
  today(): string {
    return localCalendarDate(this.clock());
  }

  private notInFuture(...dates: Array<string | null>): boolean {
    const today = this.today();
    return dates.every((date) => date === null || compareCalendarDates(date, today) <= 0);
  }

  /** The question before a service's odometer far above the last reading is saved (M12h). */
  private async reviewJump(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: Pick<ServiceEventFields, "occurredOn" | "occurredOnLatest" | "odometerKm">
  ): Promise<MaintenanceResult<never> | null> {
    if (input.odometerKm === null) return null;
    const jump = odometerJumpOnDay(
      input.occurredOnLatest ?? input.occurredOn,
      input.odometerKm,
      await this.odometer.history(principal.userId, vehicleId)
    );
    return jump
      ? { ok: false, error: "odometer_jump_confirmation_required", detail: { jump } }
      : null;
  }

  /** Owned vehicle; mutations additionally require it to be active (not archived). */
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

  async types(principal: ApplicationPrincipal): Promise<CustomTypeRecord[]> {
    return this.repository.listCustomTypes(principal.userId);
  }

  async view(principal: ApplicationPrincipal, vehicleId: string): Promise<MaintenanceView | null> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, false);
    if (!vehicle) return null;
    const [schedules, workItems, reading] = await Promise.all([
      this.repository.listSchedules(principal.userId, vehicle.id),
      this.repository.listScheduleWorkItems(principal.userId, vehicle.id),
      this.odometer.latestApplicable(principal.userId, vehicle.id)
    ]);
    const today = this.today();
    const currentKm = reading?.km ?? null;
    const views = composeScheduleViews({ schedules, workItems, currentKm, today });
    return {
      vehicle: { id: vehicle.id, model: vehicle.model },
      odometer: reading
        ? { km: reading.km, measuredAt: reading.measuredAt, provenance: reading.provenance }
        : null,
      today,
      active: views.filter((view) => view.schedule.active),
      inactive: views.filter((view) => !view.schedule.active)
    };
  }

  async createSchedule(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: ScheduleCreateInput
  ): Promise<MaintenanceResult<MaintenanceScheduleRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    if (!this.notInFuture(input.baselineOn)) return futureDate;
    return this.repository.createSchedule(principal.userId, vehicleId, input);
  }

  async updateSchedule(
    principal: ApplicationPrincipal,
    vehicleId: string,
    scheduleId: string,
    input: ScheduleUpdateInput,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<MaintenanceScheduleRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    if (!this.notInFuture(input.baselineOn)) return futureDate;
    return this.repository.updateSchedule(
      principal.userId,
      vehicleId,
      scheduleId,
      input,
      expectedUpdatedAt
    );
  }

  async events(principal: ApplicationPrincipal, vehicleId: string): Promise<ServiceEventRecord[]> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return [];
    return this.repository.listEvents(principal.userId, vehicleId);
  }

  async event(
    principal: ApplicationPrincipal,
    vehicleId: string,
    eventId: string
  ): Promise<ServiceEventRecord | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    return this.repository.findEvent(principal.userId, vehicleId, eventId);
  }

  async createEvent(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: ServiceEventCreateInput,
    /** Ask about an odometer far above the last reading; the history importer doesn't. */
    options: { reviewJump?: boolean } = {}
  ): Promise<MaintenanceResult<CreatedResult<ServiceEventRecord>>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const invalid = eventCreateError(input);
    if (invalid) return { ok: false, error: invalid };
    if (!this.notInFuture(input.occurredOn, input.occurredOnLatest)) return futureDate;
    if (options.reviewJump) {
      const jump = await this.reviewJump(principal, vehicleId, input);
      if (jump) return jump;
    }
    return this.repository.createEvent(principal.userId, vehicleId, input);
  }

  async updateEvent(
    principal: ApplicationPrincipal,
    vehicleId: string,
    eventId: string,
    input: ServiceEventFields,
    options: EventUpdateOptions & { reviewJump?: boolean } = {}
  ): Promise<MaintenanceResult<ServiceEventRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const invalid = eventFieldsError(input);
    if (invalid) return { ok: false, error: invalid };
    if (!this.notInFuture(input.occurredOn, input.occurredOnLatest)) return futureDate;
    if (options.reviewJump) {
      const existing = await this.repository.findEvent(principal.userId, vehicleId, eventId);
      if (!existing) return notFound;
      if (existing.odometerKm !== input.odometerKm) {
        const jump = await this.reviewJump(principal, vehicleId, input);
        if (jump) return jump;
      }
    }
    const { expectedUpdatedAt, moveExpenseDates } = options;
    return this.repository.updateEvent(principal.userId, vehicleId, eventId, input, {
      expectedUpdatedAt,
      moveExpenseDates
    });
  }

  async deleteEvent(
    principal: ApplicationPrincipal,
    vehicleId: string,
    eventId: string,
    confirmLinkedExpenseDeletion: boolean,
    confirmAttachmentDeletion = false
  ): Promise<MaintenanceResult<EventDeletion>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.afterCommit(
      await this.repository.deleteEvent(
        principal.userId,
        vehicleId,
        eventId,
        confirmLinkedExpenseDeletion,
        confirmAttachmentDeletion
      )
    );
  }

  /**
   * The owner's event with this idempotency key, only when it belongs to `vehicleId`; a key used
   * by another vehicle is reported as `conflict` (read-only; used by the history importer).
   */
  async eventByIdempotencyKey(
    principal: ApplicationPrincipal,
    vehicleId: string,
    idempotencyKey: string
  ): Promise<ServiceEventRecord | "conflict" | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const event = await this.repository.findEventByIdempotencyKey(principal.userId, idempotencyKey);
    if (!event) return null;
    return event.vehicleId === vehicleId ? event : "conflict";
  }

  /** Like `eventByIdempotencyKey`, for expenses. */
  async expenseByIdempotencyKey(
    principal: ApplicationPrincipal,
    vehicleId: string,
    idempotencyKey: string
  ): Promise<ExpenseRecord | "conflict" | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const expense = await this.repository.findExpenseByIdempotencyKey(
      principal.userId,
      idempotencyKey
    );
    if (!expense) return null;
    return expense.vehicleId === vehicleId ? expense : "conflict";
  }

  async expenses(principal: ApplicationPrincipal, vehicleId: string): Promise<ExpenseRecord[]> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return [];
    return this.repository.listExpenses(principal.userId, vehicleId);
  }

  async createExpense(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: ExpenseCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ExpenseRecord>>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const invalid = expenseFieldsError(input);
    if (invalid) return { ok: false, error: invalid };
    if (!this.notInFuture(input.occurredOn, input.occurredOnLatest)) return futureDate;
    return this.repository.createExpense(principal.userId, vehicleId, input);
  }

  async updateExpense(
    principal: ApplicationPrincipal,
    vehicleId: string,
    expenseId: string,
    input: ExpenseFields,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<ExpenseRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const invalid = expenseFieldsError(input);
    if (invalid) return { ok: false, error: invalid };
    if (!this.notInFuture(input.occurredOn, input.occurredOnLatest)) return futureDate;
    return this.repository.updateExpense(
      principal.userId,
      vehicleId,
      expenseId,
      input,
      expectedUpdatedAt
    );
  }

  async deleteExpense(
    principal: ApplicationPrincipal,
    vehicleId: string,
    expenseId: string,
    confirmAttachmentDeletion = false
  ): Promise<MaintenanceResult<RecordDeletion>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.afterCommit(
      await this.repository.deleteExpense(
        principal.userId,
        vehicleId,
        expenseId,
        confirmAttachmentDeletion
      )
    );
  }

  async actionItems(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<ActionItemRecord[]> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return [];
    return this.repository.listActionItems(principal.userId, vehicleId);
  }

  async createActionItem(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: ActionItemCreateInput
  ): Promise<MaintenanceResult<CreatedResult<ActionItemRecord>>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.createActionItem(principal.userId, vehicleId, input);
  }

  async updateActionItem(
    principal: ApplicationPrincipal,
    vehicleId: string,
    itemId: string,
    input: ActionItemFields,
    expectedUpdatedAt?: Date
  ): Promise<MaintenanceResult<ActionItemRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.updateActionItem(
      principal.userId,
      vehicleId,
      itemId,
      input,
      expectedUpdatedAt
    );
  }

  async deleteActionItem(
    principal: ApplicationPrincipal,
    vehicleId: string,
    itemId: string,
    confirmAttachmentDeletion = false
  ): Promise<MaintenanceResult<RecordDeletion>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.afterCommit(
      await this.repository.deleteActionItem(
        principal.userId,
        vehicleId,
        itemId,
        confirmAttachmentDeletion
      )
    );
  }

  async history(
    principal: ApplicationPrincipal,
    vehicleId: string,
    filter: HistoryFilter = DEFAULT_HISTORY_FILTER
  ): Promise<HistoryView | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const [events, expenses] = await Promise.all([
      this.repository.listEvents(principal.userId, vehicleId),
      this.repository.listExpenses(principal.userId, vehicleId)
    ]);
    return buildHistory({
      events,
      standaloneExpenses: expenses.filter((expense) => expense.eventId === null),
      filter
    });
  }

  /**
   * One keyset page of the owner timeline under `filter` (M5d). The full filtered timeline is
   * composed first, so the order, the filters and the recorded costs are exactly those of
   * `history`; the costs, count and version always describe the whole filtered set, never just
   * the page. `selectKey` resolves a deep-linked entry wherever it sits: in the filtered timeline
   * (loaded or not) or among previous owners' jobs. A foreign or unknown vehicle returns `null`.
   */
  async historyPage(
    principal: ApplicationPrincipal,
    vehicleId: string,
    filter: HistoryFilter,
    page: { after: HistorySortKey | null; limit: number },
    selectKey: string | null = null
  ): Promise<HistoryPageView | null> {
    const history = await this.history(principal, vehicleId, filter);
    if (!history) return null;
    const { entries, nextCursor } = paginateHistory(history.entries, page.after, page.limit);
    const selectedEvent =
      selectKey === null
        ? undefined
        : history.previousOwnerEvents.find((event) => `event:${event.id}` === selectKey);
    const selected: HistoryEntry | null =
      selectKey === null
        ? null
        : (history.entries.find((entry) => entry.key === selectKey) ??
          (selectedEvent
            ? {
                kind: "event",
                key: selectKey,
                occurredOn: selectedEvent.occurredOn,
                event: selectedEvent
              }
            : null));
    return {
      entries,
      nextCursor,
      totalCount: history.entries.length,
      costs: history.costs,
      version: historyVersion(history.entries),
      previousOwnerEvents: history.previousOwnerEvents,
      selected
    };
  }

  /** Overview sections, each shown only when canonical data supports it. */
  async overview(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<OverviewMaintenanceSummary | null> {
    const [view, items, history] = await Promise.all([
      this.view(principal, vehicleId),
      this.actionItems(principal, vehicleId),
      this.history(principal, vehicleId)
    ]);
    if (!view || !history) return null;
    return {
      maintenance: selectOverviewMaintenance(view.active),
      openActionItems: selectOpenActionItems(items),
      recentHistory: history.entries.slice(0, 3)
    };
  }
}
