import "server-only";

import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_TARGET_KINDS,
  type AttachmentErrorCode,
  type AttachmentRecord,
  type AttachmentTarget,
  type StorageUsage,
  type UploadRejectionCode
} from "@mboard/domain";
import { z } from "zod";

import { apiError } from "./api";

/** Multipart overhead allowed on top of the 20 MB file (boundaries, part headers, fields). */
export const UPLOAD_BODY_OVERHEAD_BYTES = 64 * 1024;
/** After the limit, the rest of an over-size body is discarded (not buffered) up to this much. */
const DISCARD_ALLOWANCE_BYTES = 32 * 1024 * 1024;

export type BoundedBody =
  { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; reason: "too_large" | "missing" };

/**
 * Reads a request body while counting bytes. Nothing beyond `limit` is ever buffered: an
 * over-size body is reported as soon as the declared or counted length passes the limit; the
 * remainder is discarded up to a bounded allowance (so the client can read the 413) and the
 * stream is then cancelled.
 */
export async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  declaredLength: string | null,
  limit: number
): Promise<BoundedBody> {
  if (!body) return { ok: false, reason: "missing" };
  const reader = body.getReader();
  const declared = declaredLength === null ? Number.NaN : Number(declaredLength);
  let tooLarge = Number.isFinite(declared) && declared > limit;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (!tooLarge && total > limit) {
        tooLarge = true;
        chunks.length = 0;
      }
      if (tooLarge) {
        if (total > limit + DISCARD_ALLOWANCE_BYTES) {
          await reader.cancel();
          break;
        }
        continue;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (tooLarge) return { ok: false, reason: "too_large" };
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

export const attachmentTargetSchema = z
  .object({ kind: z.enum(ATTACHMENT_TARGET_KINDS), id: z.uuid() })
  .strict();

/** Parses `target` and `targetId` from search params or form fields. */
export function parseTarget(
  kind: FormDataEntryValue | string | null,
  id: FormDataEntryValue | string | null
): AttachmentTarget | null {
  const parsed = attachmentTargetSchema.safeParse({ kind, id });
  return parsed.success ? parsed.data : null;
}

export type ParsedUpload =
  | { ok: true; target: AttachmentTarget; originalName: string; bytes: Uint8Array }
  | { ok: false; response: Response };

/** Reads a bounded multipart upload with fields `target`, `targetId` and one `file`. */
export async function parseUpload(request: Request): Promise<ParsedUpload> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType))
    return {
      ok: false,
      response: apiError(400, "invalid_request", "Send the file as multipart form data.")
    };
  const body = await readBoundedBody(
    request.body,
    request.headers.get("content-length"),
    ATTACHMENT_MAX_BYTES + UPLOAD_BODY_OVERHEAD_BYTES
  );
  if (!body.ok)
    return {
      ok: false,
      response:
        body.reason === "too_large"
          ? attachmentErrorResponse("file_too_large")
          : apiError(400, "invalid_request", "A file is required.")
    };
  let form: FormData;
  try {
    form = await new Response(body.bytes, { headers: { "content-type": contentType } }).formData();
  } catch {
    return { ok: false, response: apiError(400, "invalid_request", "The upload was malformed.") };
  }
  const target = parseTarget(form.get("target"), form.get("targetId"));
  const files = form.getAll("file");
  const file = files[0];
  if (!target || files.length !== 1 || !(file instanceof File))
    return {
      ok: false,
      response: apiError(400, "invalid_request", "Send one file with its target record.")
    };
  if (file.size > ATTACHMENT_MAX_BYTES)
    return { ok: false, response: attachmentErrorResponse("file_too_large") };
  return {
    ok: true,
    target,
    originalName: file.name.slice(0, 1024),
    bytes: new Uint8Array(await file.arrayBuffer())
  };
}

const ATTACHMENT_ERRORS: Record<
  AttachmentErrorCode | UploadRejectionCode,
  { status: number; message: string }
> = {
  not_found: { status: 404, message: "Not found." },
  target_not_found: { status: 404, message: "The record is not available for this vehicle." },
  quota_exceeded: { status: 409, message: "There is not enough storage left for this file." },
  file_deletion_confirmation_required: {
    status: 409,
    message: "This file is not attached anywhere else. Confirm that it should be deleted."
  },
  empty_file: { status: 400, message: "The file is empty." },
  file_too_large: { status: 413, message: "Files can be at most 20 MB." },
  heic_not_supported: {
    status: 415,
    message: "HEIC isn't supported — please export the photo as JPEG"
  },
  unsupported_file_type: {
    status: 415,
    message: "Only PDF, JPEG, PNG and WebP files can be attached."
  },
  image_required: {
    status: 415,
    message: "Tire set photos must be JPEG, PNG or WebP images."
  },
  invalid_pdf: { status: 415, message: "The file is not a valid PDF." },
  invalid_image: { status: 415, message: "The image could not be read." },
  image_dimensions_too_large: {
    status: 413,
    message: "The image has too many pixels (at most 80 megapixels)."
  },
  // Only the car picture asks for transparency, and it answers with its own code.
  image_not_transparent: { status: 415, message: "The image has no transparent background." }
};

export function attachmentErrorResponse(code: AttachmentErrorCode | UploadRejectionCode): Response {
  const { status, message } = ATTACHMENT_ERRORS[code];
  return apiError(status, code, message);
}

/** The browser-facing view: never the storage key, owner or checksum. */
export function attachmentView(record: AttachmentRecord) {
  return {
    id: record.id,
    vehicleId: record.vehicleId,
    displayName: record.displayName,
    mediaType: record.mediaType,
    kind: record.kind,
    byteSize: record.byteSize,
    createdAt: record.createdAt.toISOString(),
    links: record.links,
    contentUrl: `/api/v1/vehicles/${record.vehicleId}/attachments/${record.id}/content`
  };
}

export type AttachmentView = ReturnType<typeof attachmentView>;

export function usageView(usage: StorageUsage) {
  return { usedBytes: usage.usedBytes, quotaBytes: usage.quotaBytes };
}

/** RFC 5987 encoding for `filename*`, which also escapes the characters `'()*`. */
function rfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * A Content-Disposition value that cannot inject headers: the quoted fallback is printable
 * ASCII without quotes, backslashes or separators, and the UTF-8 name is percent-encoded.
 */
export function contentDisposition(type: "attachment" | "inline", filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\;,%]/g, "_") || "download";
  return `${type}; filename="${fallback}"; filename*=UTF-8''${rfc5987(filename)}`;
}

/** Hardened headers for every attachment download. */
export function downloadHeaders(record: AttachmentRecord, forceDownload: boolean): Headers {
  const inline = record.kind === "image" && !forceDownload;
  return privateFileHeaders(
    record.mediaType,
    contentDisposition(inline ? "inline" : "attachment", record.displayName)
  );
}

/**
 * The hardened header set of every private file response (attachments and, since M10b, gallery
 * photos): private and never stored, no sniffing, a sandboxing CSP, same-origin only.
 */
export function privateFileHeaders(contentType: string, disposition: string): Headers {
  return new Headers({
    "content-type": contentType,
    "content-disposition": disposition,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy":
      "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow"
  });
}

/** Adapts the storage's async iterable to a web stream that closes the file when cancelled. */
export function streamFrom(content: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = content[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await iterator.return?.();
    }
  });
}
