/**
 * Browser upload of one attachment with progress. The server stays authoritative for the type
 * (magic bytes), size, processing, quota and ownership; the client only refuses an obviously
 * over-size file before sending 20 MB for nothing.
 */
import { ATTACHMENT_MAX_BYTES, type AttachmentTargetKind } from "@mboard/domain";

export type UploadUsage = { usedBytes: number; quotaBytes: number };

export type UploadOutcome =
  | { ok: true; displayName: string; usage: UploadUsage | null }
  | { ok: false; code: string; message?: string };

/** Accept list for the file picker; it also lets phones offer the camera. */
export const ATTACHMENT_ACCEPT = "application/pdf,.pdf,image/jpeg,image/png,image/webp";

/** Accept list for image-only targets (tire-set photos, M6 follow-up). */
export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";

export function precheckFile(file: { size: number }): { ok: true } | { ok: false; code: string } {
  if (file.size === 0) return { ok: false, code: "empty_file" };
  if (file.size > ATTACHMENT_MAX_BYTES) return { ok: false, code: "file_too_large" };
  return { ok: true };
}

/** Interprets the documented `{ data, meta } | { error }` upload response. */
export function uploadOutcome(status: number, body: unknown): UploadOutcome {
  const payload = (body ?? {}) as {
    data?: { displayName?: string };
    meta?: UploadUsage;
    error?: { code?: string; message?: string };
  };
  if (status === 201 && payload.data?.displayName)
    return {
      ok: true,
      displayName: payload.data.displayName,
      usage:
        payload.meta &&
        typeof payload.meta.usedBytes === "number" &&
        typeof payload.meta.quotaBytes === "number"
          ? { usedBytes: payload.meta.usedBytes, quotaBytes: payload.meta.quotaBytes }
          : null
    };
  if (status === 413) return { ok: false, code: "file_too_large" };
  if (status === 401)
    return { ok: false, code: "unauthorized", message: "Sign in again to continue." };
  return {
    ok: false,
    code: payload.error?.code ?? "error",
    ...(payload.error?.message ? { message: payload.error.message } : {})
  };
}

export function uploadAttachment(
  input: { vehicleId: string; target: AttachmentTargetKind; targetId: string; file: File },
  onProgress: (fraction: number) => void
): Promise<UploadOutcome> {
  const form = new FormData();
  form.set("target", input.target);
  form.set("targetId", input.targetId);
  form.set("file", input.file);
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api/v1/vehicles/${encodeURIComponent(input.vehicleId)}/attachments`);
    request.responseType = "json";
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onload = () => resolve(uploadOutcome(request.status, request.response));
    request.onerror = () => resolve({ ok: false, code: "network" });
    request.onabort = () => resolve({ ok: false, code: "network" });
    request.send(form);
  });
}
