/**
 * Milestone 5b private attachments: pure rules (type detection by magic bytes, display-name
 * sanitization, quota arithmetic, last-link deletion) plus the owner-scoped `AttachmentService`
 * and the ports it depends on. Nothing here performs I/O directly.
 */
import type { ApplicationPrincipal, GarageRepositoryPort, VehicleRecord } from "./vehicle-service";

export const MEGABYTE = 1024 * 1024;
/** Maximum accepted upload and stored file size (enforced while streaming the request body). */
export const ATTACHMENT_MAX_BYTES = 20 * MEGABYTE;
/** Stored bytes per owner across every vehicle and record. */
export const ATTACHMENT_QUOTA_BYTES = 250 * MEGABYTE;
/** Processed images are re-encoded with their long edge capped here (never upscaled). */
export const IMAGE_MAX_LONG_EDGE = 2560;
/** Decoder pixel limit (width × height) for uploaded images; larger inputs are refused. */
export const IMAGE_MAX_INPUT_PIXELS = 80_000_000;
export const DISPLAY_NAME_MAX_LENGTH = 120;

export const ATTACHMENT_TARGET_KINDS = [
  "service_event",
  "expense",
  "action_item",
  "tire_set",
  /** M9: modification photos and documents (images and PDFs). */
  "modification",
  /**
   * M10a: build sheets and other documents of the vehicle's factory specification (images and
   * PDFs). The target ID is the vehicle ID.
   */
  "factory_specification"
] as const;
export type AttachmentTargetKind = (typeof ATTACHMENT_TARGET_KINDS)[number];
export type AttachmentTarget = { kind: AttachmentTargetKind; id: string };

/**
 * M10a: the vehicle image of the factory specification (target ID = vehicle ID). It is an
 * internal link kind: it appears in a file's links, so the M5b last-link rules count it, but the
 * public attachment routes never accept it. The CarData import and the owner's own upload (M12i)
 * set it, and it is removed through the factory specification.
 */
export const VEHICLE_IMAGE_LINK_KIND = "vehicle_image";
export type AttachmentLinkKind = AttachmentTargetKind | typeof VEHICLE_IMAGE_LINK_KIND;
export type AttachmentLink = { kind: AttachmentLinkKind; id: string };

/** Whether a link kind can be targeted through the public attachment routes and service. */
export function isPublicTargetKind(kind: string): kind is AttachmentTargetKind {
  return (ATTACHMENT_TARGET_KINDS as readonly string[]).includes(kind);
}

export type AttachmentKind = "document" | "image";

/**
 * Targets that accept images only (M6 follow-up): tire-set photos are JPEG, PNG or WebP. Every
 * other target also accepts PDFs.
 */
export const IMAGE_ONLY_TARGET_KINDS: readonly AttachmentTargetKind[] = ["tire_set"];

export function targetAcceptsKind(target: AttachmentTargetKind, kind: AttachmentKind): boolean {
  return kind === "image" || !IMAGE_ONLY_TARGET_KINDS.includes(target);
}
/** The only media types ever stored: PDF originals and processed WebP images. */
export const STORED_MEDIA_TYPES = ["application/pdf", "image/webp"] as const;
export type StoredMediaType = (typeof STORED_MEDIA_TYPES)[number];

// ---------------------------------------------------------------------------------------------
// Type detection (magic bytes only; never the extension or the client MIME type)

export type DetectedFileType =
  | { accepted: true; type: "pdf" | "jpeg" | "png" | "webp" }
  | {
      accepted: false;
      reason: "empty" | "heic" | "svg" | "executable" | "archive" | "unknown";
    };

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let text = "";
  for (let index = start; index < Math.min(end, bytes.length); index += 1)
    text += String.fromCharCode(bytes[index] ?? 0);
  return text;
}

const HEIF_BRANDS = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "hevm",
  "hevs",
  "mif1",
  "msf1"
]);

const ARCHIVE_SIGNATURES: readonly (readonly number[])[] = [
  [0x50, 0x4b, 0x03, 0x04], // zip (also docx/xlsx/jar/apk)
  [0x50, 0x4b, 0x05, 0x06], // empty zip
  [0x50, 0x4b, 0x07, 0x08], // spanned zip
  [0x1f, 0x8b], // gzip
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
  [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], // rar
  [0x42, 0x5a, 0x68], // bzip2
  [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], // xz
  [0x28, 0xb5, 0x2f, 0xfd] // zstd
];

const EXECUTABLE_SIGNATURES: readonly (readonly number[])[] = [
  [0x4d, 0x5a], // Windows PE/DOS "MZ"
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal / Java class
  [0x23, 0x21], // "#!" script
  [0x00, 0x61, 0x73, 0x6d] // WebAssembly
];

/** Classifies a file by its leading bytes. Only PDF, JPEG, PNG and WebP are accepted. */
export function detectFileType(bytes: Uint8Array): DetectedFileType {
  if (bytes.length === 0) return { accepted: false, reason: "empty" };
  if (ascii(bytes, 0, 5) === "%PDF-") return { accepted: true, type: "pdf" };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { accepted: true, type: "jpeg" };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return { accepted: true, type: "png" };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP")
    return { accepted: true, type: "webp" };
  if (ascii(bytes, 4, 8) === "ftyp") {
    const majorBrand = ascii(bytes, 8, 12).toLowerCase();
    const compatible: string[] = [];
    const boxSize =
      (bytes[0] ?? 0) * 2 ** 24 +
      (bytes[1] ?? 0) * 2 ** 16 +
      (bytes[2] ?? 0) * 2 ** 8 +
      (bytes[3] ?? 0);
    const end = Math.min(bytes.length, boxSize, 64);
    for (let offset = 16; offset + 4 <= end; offset += 4)
      compatible.push(ascii(bytes, offset, offset + 4).toLowerCase());
    if (HEIF_BRANDS.has(majorBrand) || compatible.some((brand) => HEIF_BRANDS.has(brand)))
      return { accepted: false, reason: "heic" };
    return { accepted: false, reason: "unknown" };
  }
  if (ARCHIVE_SIGNATURES.some((signature) => startsWith(bytes, signature)))
    return { accepted: false, reason: "archive" };
  if (ascii(bytes, 257, 262) === "ustar") return { accepted: false, reason: "archive" };
  if (EXECUTABLE_SIGNATURES.some((signature) => startsWith(bytes, signature)))
    return { accepted: false, reason: "executable" };
  // SVG or other XML/HTML markup (after an optional BOM and whitespace).
  const bom = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  const head = ascii(bytes, bom, 512).trimStart().toLowerCase();
  if (head.startsWith("<?xml") || head.startsWith("<svg") || head.startsWith("<!doctype svg"))
    return { accepted: false, reason: "svg" };
  return { accepted: false, reason: "unknown" };
}

/** The stored kind of an accepted upload type. */
export function kindOfDetected(type: "pdf" | "jpeg" | "png" | "webp"): AttachmentKind {
  return type === "pdf" ? "document" : "image";
}

/**
 * A minimal structural PDF check: a `%PDF-1.x`/`%PDF-2.x` header at offset 0 and an `%%EOF`
 * marker near the end. It rejects files that merely start with "%PDF-"; it is not a parser.
 */
export function hasPdfStructure(bytes: Uint8Array): boolean {
  if (!/^%PDF-[12]\.\d/.test(ascii(bytes, 0, 8))) return false;
  const tail = ascii(bytes, Math.max(0, bytes.length - 1024), bytes.length);
  return tail.includes("%%EOF");
}

// ---------------------------------------------------------------------------------------------
// Display names (metadata only; storage keys never contain user input)

/** C0/C1 controls, zero-width, line/paragraph separators, bidi formatting characters and BOM. */
const UNSAFE_CODE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x200b, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff]
];

function isUnsafeCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return UNSAFE_CODE_POINTS.some(([low, high]) => codePoint >= low && codePoint <= high);
}

/**
 * Sanitizes a client-supplied original filename into a display name: no path components,
 * control or bidi characters, reserved punctuation, leading dots or over-long names. The
 * extension always reflects the stored type (`.pdf` or `.webp`), never the client's claim.
 */
export function sanitizeDisplayName(original: string, kind: AttachmentKind): string {
  const extension = kind === "document" ? ".pdf" : ".webp";
  let name = [...original.normalize("NFC")].filter((c) => !isUnsafeCharacter(c)).join("");
  name = name.split(/[\\/]/).pop() ?? "";
  name = name
    .replace(/[<>:"|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+/, "");
  const dot = name.lastIndexOf(".");
  let base = (dot > 0 ? name.slice(0, dot) : name).replace(/[.\s]+$/, "");
  if (base === "") base = kind === "document" ? "document" : "image";
  const room = DISPLAY_NAME_MAX_LENGTH - extension.length;
  const codePoints = [...base];
  if (codePoints.length > room) base = codePoints.slice(0, room).join("").trimEnd();
  return `${base}${extension}`;
}

// ---------------------------------------------------------------------------------------------
// Quota

export type QuotaDecision =
  { ok: true; usedAfter: number } | { ok: false; usedBytes: number; quotaBytes: number };

/** Refuses an upload whose stored size would take the owner's total above the quota. */
export function quotaDecision(
  usedBytes: number,
  incomingBytes: number,
  quotaBytes: number
): QuotaDecision {
  if (!Number.isSafeInteger(usedBytes) || usedBytes < 0)
    throw new Error("Used bytes must be a non-negative integer.");
  if (!Number.isSafeInteger(incomingBytes) || incomingBytes <= 0)
    throw new Error("Incoming bytes must be a positive integer.");
  const usedAfter = usedBytes + incomingBytes;
  return usedAfter <= quotaBytes ? { ok: true, usedAfter } : { ok: false, usedBytes, quotaBytes };
}

// ---------------------------------------------------------------------------------------------
// Records

export type AttachmentRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  /** Random UUID storage key; server-only, never returned to the browser. */
  storageKey: string;
  displayName: string;
  mediaType: StoredMediaType;
  kind: AttachmentKind;
  byteSize: number;
  sha256: string;
  createdAt: Date;
  /** Every record of the same vehicle this file is attached to (the vehicle image included). */
  links: AttachmentLink[];
};

export type NewAttachment = {
  storageKey: string;
  displayName: string;
  mediaType: StoredMediaType;
  kind: AttachmentKind;
  byteSize: number;
  sha256: string;
};

function targetKey(target: AttachmentLink): string {
  return `${target.kind}:${target.id}`;
}

export function isLinkedTo(attachment: AttachmentRecord, target: AttachmentTarget): boolean {
  return attachment.links.some((link) => targetKey(link) === targetKey(target));
}

export function attachmentsFor(
  attachments: readonly AttachmentRecord[],
  target: AttachmentTarget
): AttachmentRecord[] {
  return attachments.filter((attachment) => isLinkedTo(attachment, target));
}

/**
 * Files that deleting the given records would delete: those whose every link points to one of
 * them. Files that stay attached to any other record are kept.
 */
export function filesRemovedByDeleting(
  attachments: readonly AttachmentRecord[],
  removed: readonly AttachmentTarget[]
): AttachmentRecord[] {
  const keys = new Set(removed.map(targetKey));
  return attachments.filter(
    (attachment) =>
      attachment.links.length > 0 && attachment.links.every((link) => keys.has(targetKey(link)))
  );
}

// ---------------------------------------------------------------------------------------------
// Ports

export type AttachmentErrorCode =
  "not_found" | "target_not_found" | "quota_exceeded" | "file_deletion_confirmation_required";

export type UploadRejectionCode =
  | "empty_file"
  | "file_too_large"
  | "heic_not_supported"
  | "unsupported_file_type"
  /** A PDF (or other document) for a target that accepts images only, such as tire-set photos. */
  | "image_required"
  | "invalid_pdf"
  | "invalid_image"
  | "image_dimensions_too_large"
  /** Only with `requireTransparency` (M12i). */
  | "image_not_transparent";

export type AttachmentResult<T> =
  { ok: true; value: T } | { ok: false; error: AttachmentErrorCode | UploadRejectionCode };

export type ProcessedUpload = {
  kind: AttachmentKind;
  mediaType: StoredMediaType;
  bytes: Uint8Array;
  displayName: string;
  sha256: string;
};

export type ProcessUploadOptions = {
  /**
   * M10a follow-up: crop fully transparent edges of an image (alpha 0 only, so faint shadows
   * stay), keeping a 1 px transparent border. Only the factory vehicle image asks for this;
   * general uploads keep their full canvas.
   */
  trimTransparentEdges?: boolean;
  /** Refuse an image without a fully transparent pixel: the owner's own car picture (M12i). */
  requireTransparency?: boolean;
};

export interface UploadProcessorPort {
  process(
    bytes: Uint8Array,
    originalName: string,
    options?: ProcessUploadOptions
  ): Promise<{ ok: true; value: ProcessedUpload } | { ok: false; error: UploadRejectionCode }>;
}

/**
 * Private file storage. Keys are generated by the storage (random UUIDs) and never contain user
 * input. A local private directory is the only implementation; an S3-compatible one can follow.
 */
export interface FileStorage {
  /** Stores the bytes under a new random key and returns the key. */
  put(data: Uint8Array): Promise<string>;
  /** The stored bytes, or `null` when the key has no file. */
  readStream(key: string): Promise<AsyncIterable<Uint8Array> | null>;
  /** Removes the file; removing a missing file succeeds. */
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Every stored key with its size (read-only consistency verification). */
  entries(): AsyncIterable<{ key: string; byteSize: number }>;
}

export type UnlinkOutcome = { fileDeleted: boolean; deletedStorageKey: string | null };

export interface AttachmentRepositoryPort {
  usage(ownerId: string): Promise<number>;
  targetExists(ownerId: string, vehicleId: string, target: AttachmentTarget): Promise<boolean>;
  /**
   * Inserts the attachment row and its first link in one transaction after locking the owner's
   * quota, summing the stored bytes and refusing an upload that would exceed `quotaBytes`.
   */
  createWithLink(
    ownerId: string,
    vehicleId: string,
    input: NewAttachment,
    target: AttachmentTarget,
    quotaBytes: number
  ): Promise<AttachmentResult<AttachmentRecord>>;
  link(
    ownerId: string,
    vehicleId: string,
    attachmentId: string,
    target: AttachmentTarget
  ): Promise<AttachmentResult<{ record: AttachmentRecord; created: boolean }>>;
  /** Removes one link; removing the last link deletes the row only with `confirmFileDeletion`. */
  unlink(
    ownerId: string,
    vehicleId: string,
    attachmentId: string,
    target: AttachmentTarget,
    confirmFileDeletion: boolean
  ): Promise<AttachmentResult<UnlinkOutcome>>;
  listVehicle(ownerId: string, vehicleId: string): Promise<AttachmentRecord[]>;
  find(ownerId: string, vehicleId: string, attachmentId: string): Promise<AttachmentRecord | null>;
}

/** Deletes stored files after the database transaction that removed their rows committed. */
export type StoredFileRemover = (storageKeys: readonly string[]) => Promise<void>;

/** Safe operational log line: an event name and an error code, never paths or file content. */
export type AttachmentLogger = (event: string, detail?: { code?: string; count?: number }) => void;

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "unknown";
}

/**
 * Removes files whose rows are already gone. A failure leaves the database consistent (an
 * orphan file only); it is logged safely and reported by `storage:verify`.
 */
export function storedFileRemover(storage: FileStorage, log: AttachmentLogger): StoredFileRemover {
  return async (storageKeys) => {
    for (const key of storageKeys) {
      try {
        await storage.delete(key);
      } catch (error) {
        log("attachment.storage_delete_failed", { code: errorCode(error) });
      }
    }
  };
}

export type StorageUsage = { usedBytes: number; quotaBytes: number };

export type VehicleAttachments = { attachments: AttachmentRecord[]; usage: StorageUsage };

export type UploadInput = {
  target: AttachmentTarget;
  originalName: string;
  bytes: Uint8Array;
};

const notFound = { ok: false, error: "not_found" } as const;

/**
 * Owner-scoped attachment use cases. The owner always comes from the principal; the vehicle is
 * resolved through the owner-scoped garage on every call, so foreign or guessed identifiers
 * behave exactly like nonexistent ones.
 */
export class AttachmentService {
  private readonly removeStoredFiles: StoredFileRemover;

  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly repository: AttachmentRepositoryPort,
    private readonly storage: FileStorage,
    private readonly processor: UploadProcessorPort,
    private readonly options: { quotaBytes: number; log: AttachmentLogger }
  ) {
    this.removeStoredFiles = storedFileRemover(storage, options.log);
  }

  get quotaBytes(): number {
    return this.options.quotaBytes;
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

  async usage(principal: ApplicationPrincipal): Promise<StorageUsage> {
    return {
      usedBytes: await this.repository.usage(principal.userId),
      quotaBytes: this.options.quotaBytes
    };
  }

  /** Every attachment of the vehicle with its links, plus the owner's storage usage. */
  async vehicleAttachments(
    principal: ApplicationPrincipal,
    vehicleId: string
  ): Promise<VehicleAttachments | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    const [attachments, usage] = await Promise.all([
      this.repository.listVehicle(principal.userId, vehicleId),
      this.usage(principal)
    ]);
    return { attachments, usage };
  }

  async listForTarget(
    principal: ApplicationPrincipal,
    vehicleId: string,
    target: AttachmentTarget
  ): Promise<AttachmentRecord[] | null> {
    if (!isPublicTargetKind(target.kind)) return null;
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    if (!(await this.repository.targetExists(principal.userId, vehicleId, target))) return null;
    return attachmentsFor(await this.repository.listVehicle(principal.userId, vehicleId), target);
  }

  async find(
    principal: ApplicationPrincipal,
    vehicleId: string,
    attachmentId: string
  ): Promise<AttachmentRecord | null> {
    if (!(await this.ownedVehicle(principal, vehicleId, false))) return null;
    return this.repository.find(principal.userId, vehicleId, attachmentId);
  }

  /** The file content of an owned attachment, or `null` (also when the file is missing). */
  async open(
    principal: ApplicationPrincipal,
    vehicleId: string,
    attachmentId: string
  ): Promise<{ record: AttachmentRecord; content: AsyncIterable<Uint8Array> } | null> {
    const record = await this.find(principal, vehicleId, attachmentId);
    if (!record) return null;
    const content = await this.storage.readStream(record.storageKey);
    if (!content) {
      this.options.log("attachment.file_missing");
      return null;
    }
    return { record, content };
  }

  /**
   * Processes an upload, writes the processed file to storage, then inserts the row and its link
   * under the quota lock. If the transaction fails or is refused, the stored file is deleted, so a
   * row never exists without its file.
   */
  async upload(
    principal: ApplicationPrincipal,
    vehicleId: string,
    input: UploadInput
  ): Promise<AttachmentResult<AttachmentRecord>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    // The internal vehicle-image link is set only by the factory specification import.
    if (!isPublicTargetKind(input.target.kind)) return { ok: false, error: "target_not_found" };
    if (input.bytes.length === 0) return { ok: false, error: "empty_file" };
    if (input.bytes.length > ATTACHMENT_MAX_BYTES) return { ok: false, error: "file_too_large" };
    if (!(await this.repository.targetExists(principal.userId, vehicleId, input.target)))
      return { ok: false, error: "target_not_found" };
    // Early refusal when the owner is already at the quota; the transaction re-checks exactly.
    const used = await this.repository.usage(principal.userId);
    if (used >= this.options.quotaBytes) return { ok: false, error: "quota_exceeded" };

    // Image-only targets refuse a PDF before any processing or storage (M6 follow-up).
    const detected = detectFileType(input.bytes);
    if (detected.accepted && !targetAcceptsKind(input.target.kind, kindOfDetected(detected.type)))
      return { ok: false, error: "image_required" };

    const processed = await this.processor.process(input.bytes, input.originalName);
    if (!processed.ok) return processed;
    if (!targetAcceptsKind(input.target.kind, processed.value.kind))
      return { ok: false, error: "image_required" };
    if (processed.value.bytes.length > ATTACHMENT_MAX_BYTES)
      return { ok: false, error: "file_too_large" };

    const storageKey = await this.storage.put(processed.value.bytes);
    let result: AttachmentResult<AttachmentRecord>;
    try {
      result = await this.repository.createWithLink(
        principal.userId,
        vehicleId,
        {
          storageKey,
          displayName: processed.value.displayName,
          mediaType: processed.value.mediaType,
          kind: processed.value.kind,
          byteSize: processed.value.bytes.length,
          sha256: processed.value.sha256
        },
        input.target,
        this.options.quotaBytes
      );
    } catch (error) {
      await this.removeStoredFiles([storageKey]);
      throw error;
    }
    if (!result.ok) await this.removeStoredFiles([storageKey]);
    return result;
  }

  /** Attaches an existing file of this vehicle to another record of the same vehicle. */
  async link(
    principal: ApplicationPrincipal,
    vehicleId: string,
    attachmentId: string,
    target: AttachmentTarget
  ): Promise<AttachmentResult<{ record: AttachmentRecord; created: boolean }>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    if (!isPublicTargetKind(target.kind)) return { ok: false, error: "target_not_found" };
    // A file's kind never changes, so checking it before the link is race-free.
    const existing = await this.repository.find(principal.userId, vehicleId, attachmentId);
    if (!existing) return notFound;
    if (!targetAcceptsKind(target.kind, existing.kind))
      return { ok: false, error: "image_required" };
    return this.repository.link(principal.userId, vehicleId, attachmentId, target);
  }

  /**
   * Removes one link. When it is the file's last link the file and its row are deleted, but only
   * with `confirmFileDeletion`; the stored file is removed after the transaction committed.
   */
  async unlink(
    principal: ApplicationPrincipal,
    vehicleId: string,
    attachmentId: string,
    target: AttachmentTarget,
    confirmFileDeletion: boolean
  ): Promise<AttachmentResult<{ fileDeleted: boolean }>> {
    if (!(await this.ownedVehicle(principal, vehicleId, true))) return notFound;
    // The vehicle image is removed through the factory specification, never here.
    if (!isPublicTargetKind(target.kind)) return notFound;
    const result = await this.repository.unlink(
      principal.userId,
      vehicleId,
      attachmentId,
      target,
      confirmFileDeletion
    );
    if (!result.ok) return result;
    if (result.value.deletedStorageKey)
      await this.removeStoredFiles([result.value.deletedStorageKey]);
    return { ok: true, value: { fileDeleted: result.value.fileDeleted } };
  }
}
