/**
 * Milestone 9 — modifications service. Resolves the owner's vehicle on every call, normalizes and
 * validates the fields (including "Fitted before I bought it" against the vehicle's acquisition)
 * and delegates every mutation to the owner-scoped repository, which re-checks ownership,
 * idempotency and the delete rule inside one transaction.
 */
import { localCalendarDate, type ExpenseRecord } from "./maintenance";
import {
  modificationCost,
  modificationCounts,
  modificationDeletable,
  modificationFieldsError,
  normalizeModificationFields,
  orderModifications,
  type ModificationCategory,
  type ModificationCost,
  type ModificationFieldError,
  type ModificationFields,
  type ModificationFilter,
  type ModificationRecord,
  type ModificationStatus
} from "./modifications";
import type { ApplicationPrincipal, GarageRepositoryPort, VehicleRecord } from "./vehicle-service";

export type ModificationErrorCode =
  | "not_found"
  | ModificationFieldError
  | "idempotency_conflict"
  /** Delete only without linked expenses and attachments; otherwise mark it as removed. */
  | "modification_in_use"
  /** The record was saved elsewhere since the form was filled (M12h). */
  | "record_changed";

export type ModificationResult<T> =
  { ok: true; value: T } | { ok: false; error: ModificationErrorCode };

export type ModificationCreateInput = ModificationFields & { idempotencyKey: string };

export type ModificationCreated = { record: ModificationRecord; created: boolean };

/**
 * Owner-scoped persistence for modifications. Every method sets the transaction-local RLS owner
 * context, filters by owner and vehicle explicitly and treats foreign or unknown IDs exactly like
 * nonexistent ones.
 */
export interface ModificationRepositoryPort {
  list(ownerId: string, vehicleId: string): Promise<ModificationRecord[]>;
  /** Expenses linked to any of the vehicle's modifications, newest first. */
  listLinkedExpenses(ownerId: string, vehicleId: string): Promise<ExpenseRecord[]>;
  /** Attachment counts per modification of the vehicle (modifications without files are absent). */
  attachmentCounts(ownerId: string, vehicleId: string): Promise<Record<string, number>>;
  create(
    ownerId: string,
    vehicleId: string,
    input: ModificationCreateInput
  ): Promise<ModificationResult<ModificationCreated>>;
  update(
    ownerId: string,
    vehicleId: string,
    modificationId: string,
    input: ModificationFields,
    expectedUpdatedAt?: Date
  ): Promise<ModificationResult<ModificationRecord>>;
  delete(
    ownerId: string,
    vehicleId: string,
    modificationId: string
  ): Promise<ModificationResult<true>>;
}

export type ModificationView = {
  record: ModificationRecord;
  /** The linked canonical expense rows, newest first. */
  expenses: ExpenseRecord[];
  cost: ModificationCost;
  attachmentCount: number;
  /** No linked expense and no attachment (otherwise "Mark as removed"). */
  deletable: boolean;
};

export type ModificationsPageView = {
  vehicle: Pick<VehicleRecord, "id" | "model" | "acquiredOn" | "acquisitionKm">;
  today: string;
  counts: Record<ModificationFilter, number>;
  /** Every modification in the "All" order (installed, then removed). */
  modifications: ModificationView[];
};

/** A modification for the expense form's choice. */
export type ModificationChoice = {
  id: string;
  name: string;
  category: ModificationCategory;
  status: ModificationStatus;
};

/** Every modification in the "All" order with its derived cost (Modifications and guest pages). */
export function composeModificationViews(input: {
  records: readonly ModificationRecord[];
  /** The vehicle's expenses that are linked to a modification, newest first. */
  expenses: readonly ExpenseRecord[];
  attachmentCounts: Readonly<Record<string, number>>;
}): ModificationView[] {
  return orderModifications(input.records, "all").map((record) => {
    const linked = input.expenses.filter((expense) => expense.modificationId === record.id);
    const attachmentCount = input.attachmentCounts[record.id] ?? 0;
    return {
      record,
      expenses: linked,
      cost: modificationCost(record, linked),
      attachmentCount,
      deletable: modificationDeletable({ expenseCount: linked.length, attachmentCount })
    };
  });
}

const notFound = { ok: false, error: "not_found" } as const;

export class ModificationService {
  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly repository: ModificationRepositoryPort,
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

  private validated(
    vehicle: VehicleRecord,
    input: ModificationFields
  ): ModificationResult<ModificationFields> {
    const fields = normalizeModificationFields(input);
    const error = modificationFieldsError(fields, this.today(), {
      acquiredOn: vehicle.acquiredOn,
      acquisitionKm: vehicle.acquisitionKm
    });
    return error ? { ok: false, error } : { ok: true, value: fields };
  }

  async view(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<ModificationsPageView | null> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, false);
    if (!vehicle) return null;
    const ownerId = principal.userId;
    const [records, expenses, attachmentCounts] = await Promise.all([
      this.repository.list(ownerId, vehicle.id),
      this.repository.listLinkedExpenses(ownerId, vehicle.id),
      this.repository.attachmentCounts(ownerId, vehicle.id)
    ]);
    const views = composeModificationViews({ records, expenses, attachmentCounts });
    return {
      vehicle: {
        id: vehicle.id,
        model: vehicle.model,
        acquiredOn: vehicle.acquiredOn,
        acquisitionKm: vehicle.acquisitionKm
      },
      today: this.today(),
      counts: modificationCounts(records),
      modifications: views
    };
  }

  /** The expense form's choice: installed mods, then removed ones; `[]` for a foreign vehicle. */
  async choices(principal: ApplicationPrincipal, vehicleId: string): Promise<ModificationChoice[]> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return [];
    const records = await this.repository.list(principal.userId, vehicleId);
    return orderModifications(records, "all").map((record) => ({
      id: record.id,
      name: record.name,
      category: record.category,
      status: record.status
    }));
  }

  async create(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: ModificationCreateInput
  ): Promise<ModificationResult<ModificationCreated>> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, true);
    if (!vehicle) return notFound;
    const fields = this.validated(vehicle, input);
    if (!fields.ok) return fields;
    return this.repository.create(principal.userId, vehicleId, {
      ...fields.value,
      idempotencyKey: input.idempotencyKey
    });
  }

  async update(
    principal: ApplicationPrincipal,
    vehicleId: string,
    modificationId: string,
    input: ModificationFields,
    expectedUpdatedAt?: Date
  ): Promise<ModificationResult<ModificationRecord>> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, true);
    if (!vehicle) return notFound;
    const fields = this.validated(vehicle, input);
    if (!fields.ok) return fields;
    return this.repository.update(
      principal.userId,
      vehicleId,
      modificationId,
      fields.value,
      expectedUpdatedAt
    );
  }

  async delete(
    principal: ApplicationPrincipal,
    vehicleId: string,
    modificationId: string
  ): Promise<ModificationResult<true>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    return this.repository.delete(principal.userId, vehicleId, modificationId);
  }
}
