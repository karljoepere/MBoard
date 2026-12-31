/**
 * Milestone 11a (ADR-024): permanent deletion of an archived vehicle. Pure rules plus the
 * owner-scoped service; the rows are removed by the `delete_archived_vehicle` database function
 * and the files only after its transaction committed.
 */
import {
  storedFileRemover,
  type AttachmentLogger,
  type FileStorage,
  type StoredFileRemover
} from "./attachments";
import type { VehicleImageSource } from "./factory";
import type { ApplicationPrincipal } from "./vehicle-service";

export type VehicleDeletionErrorCode =
  "not_found" | "vehicle_not_archived" | "vehicle_bmw_linked" | "confirmation_mismatch";

/** What a permanent deletion removes, for the confirmation dialog. */
export type VehicleDeletionCounts = {
  serviceEvents: number;
  expenses: number;
  /** The sum of the known expense amounts; unknown amounts are counted, never added as zero. */
  expenseTotalCents: number;
  expensesWithUnknownAmount: number;
  refuels: number;
  tireSets: number;
  modifications: number;
  documents: number;
  galleryPhotos: number;
  odometerReadings: number;
};

export type ArchivedVehicleSummary = {
  id: string;
  model: string;
  vin: string | null;
  archivedAt: Date;
  /** The factory vehicle image, if any (shown through the owner-scoped image route). */
  image: { attachmentId: string; source: VehicleImageSource } | null;
  /** Any BMW CarData history; such a vehicle can't be deleted yet. */
  bmwLinked: boolean;
  counts: VehicleDeletionCounts;
};

export type VehicleDeletionResult<T> =
  { ok: true; value: T } | { ok: false; error: VehicleDeletionErrorCode };

/** The typed confirmation: the vehicle's model, ignoring case and surrounding space. */
export function confirmationMatches(model: string, typed: string): boolean {
  const normalize = (value: string) => value.normalize("NFC").trim().toLowerCase();
  return normalize(typed) !== "" && normalize(typed) === normalize(model);
}

export interface VehicleDeletionRepositoryPort {
  archivedVehicles(ownerId: string): Promise<ArchivedVehicleSummary[]>;
  /**
   * Deletes one archived vehicle and every row that belongs to it in one transaction. `confirm`
   * receives the stored model under the vehicle's row lock. Returns the deleted files' keys.
   */
  deleteArchived(
    ownerId: string,
    vehicleId: string,
    confirm: (model: string) => boolean
  ): Promise<VehicleDeletionResult<{ storageKeys: string[] }>>;
}

export class VehicleDeletionService {
  private readonly removeStoredFiles: StoredFileRemover;

  constructor(
    private readonly repository: VehicleDeletionRepositoryPort,
    storage: FileStorage,
    log: AttachmentLogger
  ) {
    this.removeStoredFiles = storedFileRemover(storage, log);
  }

  archivedVehicles(principal: ApplicationPrincipal): Promise<ArchivedVehicleSummary[]> {
    return this.repository.archivedVehicles(principal.userId);
  }

  async deleteArchived(
    principal: ApplicationPrincipal,
    vehicleId: string,
    confirmModel: string
  ): Promise<VehicleDeletionResult<null>> {
    const result = await this.repository.deleteArchived(principal.userId, vehicleId, (model) =>
      confirmationMatches(model, confirmModel)
    );
    if (!result.ok) return result;
    await this.removeStoredFiles(result.value.storageKeys);
    return { ok: true, value: null };
  }
}
