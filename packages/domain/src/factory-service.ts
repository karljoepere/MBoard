/**
 * Milestone 10a — factory specification service (ADR-022). Resolves the owner's vehicle on every
 * call, parses and maps the BMW CarData archive, processes its vehicle image through the M5b
 * pipeline, and delegates every write to the owner-scoped repository, which recomputes the
 * import plan under a per-vehicle lock inside one transaction.
 */
import {
  detectFileType,
  sanitizeDisplayName,
  storedFileRemover,
  type AttachmentLogger,
  type FileStorage,
  type NewAttachment,
  type StoredFileRemover,
  type UploadProcessorPort
} from "./attachments";
import {
  CARDATA_ARCHIVE_MAX_BYTES,
  factoryHeroSummary,
  factoryOptionView,
  importPlanCounts,
  mapCarDataArchive,
  normalizeFactEdit,
  normalizeOptionCode,
  normalizeOptionInput,
  normalizeOptionInputs,
  optionNameValid,
  cleanFactoryText,
  planCarDataImport,
  sameVin,
  type CarDataArchiveParserPort,
  type FactEdit,
  type FactoryFactRecord,
  type FactoryFieldError,
  type FactoryHeroSummary,
  type FactoryOptionRecord,
  type FactoryOptionView,
  type FactoryState,
  type ImportPlan,
  type MappedCarDataArchive,
  type OptionInput,
  type VehicleImageSource,
  factEditsError
} from "./factory";
import type { ApplicationPrincipal, GarageRepositoryPort, VehicleRecord } from "./vehicle-service";

export type FactoryErrorCode =
  | "not_found"
  | FactoryFieldError
  | "vehicle_vin_missing"
  | "archive_vin_mismatch"
  | "invalid_archive"
  | "archive_too_large"
  | "option_exists"
  | "quota_exceeded"
  | "picture_too_large"
  /** Not a PNG or WebP file. */
  | "picture_type"
  | "picture_unreadable"
  | "picture_dimensions"
  /** No transparent pixel, so the picture would show as a rectangle (M12i). */
  | "picture_not_transparent"
  | "file_deletion_confirmation_required";

export type FactoryResult<T> = { ok: true; value: T } | { ok: false; error: FactoryErrorCode };

/** The archive's processed vehicle image, already written to storage before the transaction. */
export type ImportImage = { attachment: NewAttachment };

export type ImportApplyInput = {
  /** The VIN the archive matched, re-checked against the locked vehicle. */
  vin: string;
  archive: MappedCarDataArchive;
  image: ImportImage | null;
  quotaBytes: number;
};

export type ImportApplyOutcome = {
  plan: ImportPlan;
  /** Whether the stored new image file is now linked (otherwise the caller deletes it). */
  imageAttached: boolean;
  /** Files left without any link, deleted after the commit. */
  removedStorageKeys: string[];
};

export type OptionsAdded<Option> = {
  added: Option[];
  /** Codes that the car already had. */
  skipped: number;
};

/** The owner's own picture (M12i), already written to storage before the transaction. */
export type OwnImageInput = { attachment: NewAttachment; quotaBytes: number };

export type OwnImageOutcome = {
  change: "added" | "replaced" | "unchanged";
  /** Files left without any link, deleted after the commit. */
  removedStorageKeys: string[];
};

/**
 * Owner-scoped persistence. Every method sets the transaction-local RLS owner context, filters
 * by owner and vehicle explicitly and treats foreign or unknown IDs like nonexistent ones.
 */
export interface FactoryRepositoryPort {
  read(ownerId: string, vehicleId: string): Promise<FactoryState>;
  applyImport(
    ownerId: string,
    vehicleId: string,
    input: ImportApplyInput
  ): Promise<FactoryResult<ImportApplyOutcome>>;
  saveFacts(
    ownerId: string,
    vehicleId: string,
    edits: FactEdit[]
  ): Promise<FactoryResult<FactoryFactRecord[]>>;
  addOption(
    ownerId: string,
    vehicleId: string,
    input: OptionInput
  ): Promise<FactoryResult<FactoryOptionRecord>>;
  /** Adds the codes the car doesn't have, all of them or none (M12i). */
  addOptions(
    ownerId: string,
    vehicleId: string,
    inputs: OptionInput[]
  ): Promise<FactoryResult<OptionsAdded<FactoryOptionRecord>>>;
  renameOption(
    ownerId: string,
    vehicleId: string,
    code: string,
    nameOverride: string | null
  ): Promise<FactoryResult<FactoryOptionRecord>>;
  removeOption(ownerId: string, vehicleId: string, code: string): Promise<FactoryResult<true>>;
  /** Links the owner's own picture in place of the current one, whatever its source (M12i). */
  setOwnImage(
    ownerId: string,
    vehicleId: string,
    input: OwnImageInput
  ): Promise<FactoryResult<OwnImageOutcome>>;
  /** Removes the vehicle image link; its last link deletes the file only with confirmation. */
  removeImage(
    ownerId: string,
    vehicleId: string,
    confirmFileDeletion: boolean
  ): Promise<FactoryResult<{ fileDeleted: boolean; deletedStorageKey: string | null }>>;
}

export type FactorySpecificationView = {
  vehicle: Pick<VehicleRecord, "id" | "model" | "vin">;
  facts: FactoryFactRecord[];
  options: FactoryOptionView[];
  image: { attachmentId: string; linkCount: number; source: VehicleImageSource } | null;
  hero: FactoryHeroSummary;
  /** No fact, option or image yet (the page's empty state). */
  empty: boolean;
};

export type ImportPreview = { plan: ImportPlan };
export type ImportApplied = { plan: ImportPlan; result: ReturnType<typeof importPlanCounts> };

/** The Overview hero's factory extras: the paint text and the vehicle image, if any. */
export type FactoryOverviewExtras = {
  image: { attachmentId: string; source: VehicleImageSource } | null;
};

const notFound = { ok: false, error: "not_found" } as const;
const IMAGE_ORIGINAL_NAME = "BMW vehicle image.png";
/** The upload's own file name isn't kept: it says nothing here and could hold a plate. */
const OWN_IMAGE_NAME = "Car picture.png";

export class FactorySpecificationService {
  private readonly removeStoredFiles: StoredFileRemover;

  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly repository: FactoryRepositoryPort,
    private readonly parser: CarDataArchiveParserPort,
    private readonly processor: UploadProcessorPort,
    private readonly storage: FileStorage,
    private readonly options: { quotaBytes: number; log: AttachmentLogger }
  ) {
    this.removeStoredFiles = storedFileRemover(storage, options.log);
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

  async view(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<FactorySpecificationView | null> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, false);
    if (!vehicle) return null;
    const state = await this.repository.read(principal.userId, vehicle.id);
    return {
      vehicle: { id: vehicle.id, model: vehicle.model, vin: vehicle.vin },
      facts: state.facts,
      options: state.options.map(factoryOptionView),
      image: state.image
        ? {
            attachmentId: state.image.attachmentId,
            linkCount: state.image.linkCount,
            source: state.image.source
          }
        : null,
      hero: factoryHeroSummary(state.facts, vehicle.model),
      empty: state.facts.length === 0 && state.options.length === 0 && state.image === null
    };
  }

  /** The image for the Overview hero; empty for a foreign vehicle. */
  async overviewExtras(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<FactoryOverviewExtras> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, false);
    if (!vehicle) return { image: null };
    const { image } = await this.repository.read(principal.userId, vehicle.id);
    return { image: image ? { attachmentId: image.attachmentId, source: image.source } : null };
  }

  /** Parses, VIN-checks and maps the archive and processes its image (nothing is stored). */
  private async prepare(
    vehicle: VehicleRecord,
    bytes: Uint8Array
  ): Promise<
    FactoryResult<{
      archive: MappedCarDataArchive;
      vin: string;
      image: { bytes: Uint8Array; sha256: string; displayName: string } | null;
    }>
  > {
    if (bytes.length > CARDATA_ARCHIVE_MAX_BYTES) return { ok: false, error: "archive_too_large" };
    if (!vehicle.vin || vehicle.vin.trim() === "")
      return { ok: false, error: "vehicle_vin_missing" };
    const parsed = this.parser.parse(bytes);
    if (!parsed.ok) return { ok: false, error: "invalid_archive" };
    if (!sameVin(parsed.value.vin, vehicle.vin))
      return { ok: false, error: "archive_vin_mismatch" };
    let image: { bytes: Uint8Array; sha256: string; displayName: string } | null = null;
    if (parsed.value.image) {
      // The archive's PNG goes through the M5b pipeline (magic bytes, pixel limit, metadata
      // stripping, WebP ≤ 2560 px); transparency is kept. Its fully transparent margins are
      // trimmed (M10a follow-up) so the car fills the image box in the heroes.
      const processed = await this.processor.process(parsed.value.image, IMAGE_ORIGINAL_NAME, {
        trimTransparentEdges: true
      });
      if (!processed.ok || processed.value.kind !== "image")
        return { ok: false, error: "invalid_archive" };
      image = {
        bytes: processed.value.bytes,
        sha256: processed.value.sha256,
        displayName: sanitizeDisplayName(IMAGE_ORIGINAL_NAME, "image")
      };
    }
    return {
      ok: true,
      value: { archive: mapCarDataArchive(parsed.value), vin: vehicle.vin, image }
    };
  }

  async previewImport(
    principal: ApplicationPrincipal,
    vehicleId: string,
    bytes: Uint8Array
  ): Promise<FactoryResult<ImportPreview>> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, true);
    if (!vehicle) return notFound;
    const prepared = await this.prepare(vehicle, bytes);
    if (!prepared.ok) return prepared;
    const state = await this.repository.read(principal.userId, vehicle.id);
    return {
      ok: true,
      value: {
        plan: planCarDataImport(prepared.value.archive, state, prepared.value.image?.sha256 ?? null)
      }
    };
  }

  /**
   * Applies the archive in one transaction. A processed image is written to storage first (as an
   * M5b upload is); if the transaction does not link it (unchanged image, refusal or failure)
   * the file is deleted again. Replaced images left without links are deleted after the commit.
   */
  async applyImport(
    principal: ApplicationPrincipal,
    vehicleId: string,
    bytes: Uint8Array
  ): Promise<FactoryResult<ImportApplied>> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, true);
    if (!vehicle) return notFound;
    const prepared = await this.prepare(vehicle, bytes);
    if (!prepared.ok) return prepared;
    const { archive, vin, image } = prepared.value;
    const storageKey = image ? await this.storage.put(image.bytes) : null;
    let outcome: FactoryResult<ImportApplyOutcome>;
    try {
      outcome = await this.repository.applyImport(principal.userId, vehicle.id, {
        vin,
        archive,
        image:
          image && storageKey
            ? {
                attachment: {
                  storageKey,
                  displayName: image.displayName,
                  mediaType: "image/webp",
                  kind: "image",
                  byteSize: image.bytes.length,
                  sha256: image.sha256
                }
              }
            : null,
        quotaBytes: this.options.quotaBytes
      });
    } catch (error) {
      if (storageKey) await this.removeStoredFiles([storageKey]);
      throw error;
    }
    if (storageKey && (!outcome.ok || !outcome.value.imageAttached))
      await this.removeStoredFiles([storageKey]);
    if (!outcome.ok) return outcome;
    await this.removeStoredFiles(outcome.value.removedStorageKeys);
    return {
      ok: true,
      value: { plan: outcome.value.plan, result: importPlanCounts(outcome.value.plan) }
    };
  }

  async saveFacts(
    principal: ApplicationPrincipal,
    vehicleId: string,
    edits: FactEdit[]
  ): Promise<FactoryResult<FactoryFactRecord[]>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const normalized = edits.map(normalizeFactEdit);
    const error = factEditsError(normalized);
    if (error) return { ok: false, error };
    return this.repository.saveFacts(principal.userId, vehicleId, normalized);
  }

  async addOption(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: OptionInput
  ): Promise<FactoryResult<FactoryOptionView>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const normalized = normalizeOptionInput(input);
    if (!normalized.ok) return normalized;
    const result = await this.repository.addOption(principal.userId, vehicleId, normalized.value);
    return result.ok ? { ok: true, value: factoryOptionView(result.value) } : result;
  }

  /** Several codes from a pasted list (M12i): one transaction, and codes the car has are skipped. */
  async addOptions(
    principal: ApplicationPrincipal,
    vehicleId: string,
    inputs: OptionInput[]
  ): Promise<FactoryResult<OptionsAdded<FactoryOptionView>>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const normalized = normalizeOptionInputs(inputs);
    if (!normalized.ok) return normalized;
    const result = await this.repository.addOptions(principal.userId, vehicleId, normalized.value);
    return result.ok
      ? { ok: true, value: { ...result.value, added: result.value.added.map(factoryOptionView) } }
      : result;
  }

  async renameOption(
    principal: ApplicationPrincipal,
    vehicleId: string,
    code: string,
    name: string | null
  ): Promise<FactoryResult<FactoryOptionView>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const normalizedCode = normalizeOptionCode(code);
    if (!normalizedCode) return notFound;
    const cleaned = cleanFactoryText(name);
    if (cleaned !== null && !optionNameValid(cleaned))
      return { ok: false, error: "invalid_option_name" };
    // A name equal to the catalogue name is no override.
    const catalogueName = factoryOptionView({
      code: normalizedCode,
      nameOverride: null,
      source: "owner"
    }).catalogueName;
    const override = cleaned !== null && cleaned === catalogueName ? null : cleaned;
    const result = await this.repository.renameOption(
      principal.userId,
      vehicleId,
      normalizedCode,
      override
    );
    return result.ok ? { ok: true, value: factoryOptionView(result.value) } : result;
  }

  async removeOption(
    principal: ApplicationPrincipal,
    vehicleId: string,
    code: string
  ): Promise<FactoryResult<true>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const normalizedCode = normalizeOptionCode(code);
    if (!normalizedCode) return notFound;
    return this.repository.removeOption(principal.userId, vehicleId, normalizedCode);
  }

  /**
   * Saves the owner's own picture (M12i, ADR-033): a PNG or WebP with a transparent background,
   * through the same pipeline as the archive's. The file is written first and deleted again when it
   * isn't linked; a replaced file goes after the commit.
   */
  async saveOwnImage(
    principal: ApplicationPrincipal,
    vehicleId: string,
    bytes: Uint8Array
  ): Promise<FactoryResult<{ change: OwnImageOutcome["change"] }>> {
    const vehicle = await this.ownedVehicle(principal, vehicleId, true);
    if (!vehicle) return notFound;
    const detected = detectFileType(bytes);
    if (!detected.accepted || (detected.type !== "png" && detected.type !== "webp"))
      return { ok: false, error: "picture_type" };
    const processed = await this.processor.process(bytes, OWN_IMAGE_NAME, {
      trimTransparentEdges: true,
      requireTransparency: true
    });
    if (!processed.ok)
      return {
        ok: false,
        error:
          processed.error === "image_not_transparent"
            ? "picture_not_transparent"
            : processed.error === "image_dimensions_too_large"
              ? "picture_dimensions"
              : "picture_unreadable"
      };
    const image = processed.value;
    if (image.kind !== "image") return { ok: false, error: "picture_type" };
    const storageKey = await this.storage.put(image.bytes);
    let outcome: FactoryResult<OwnImageOutcome>;
    try {
      outcome = await this.repository.setOwnImage(principal.userId, vehicle.id, {
        attachment: {
          storageKey,
          displayName: image.displayName,
          mediaType: "image/webp",
          kind: "image",
          byteSize: image.bytes.length,
          sha256: image.sha256
        },
        quotaBytes: this.options.quotaBytes
      });
    } catch (error) {
      await this.removeStoredFiles([storageKey]);
      throw error;
    }
    if (!outcome.ok || outcome.value.change === "unchanged")
      await this.removeStoredFiles([storageKey]);
    if (!outcome.ok) return outcome;
    await this.removeStoredFiles(outcome.value.removedStorageKeys);
    return { ok: true, value: { change: outcome.value.change } };
  }

  async removeImage(
    principal: ApplicationPrincipal,
    vehicleId: string,
    confirmFileDeletion: boolean
  ): Promise<FactoryResult<{ fileDeleted: boolean }>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    const result = await this.repository.removeImage(
      principal.userId,
      vehicleId,
      confirmFileDeletion
    );
    if (!result.ok) return result;
    if (result.value.deletedStorageKey)
      await this.removeStoredFiles([result.value.deletedStorageKey]);
    return { ok: true, value: { fileDeleted: result.value.fileDeleted } };
  }
}
