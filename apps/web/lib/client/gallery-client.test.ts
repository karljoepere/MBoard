import { describe, expect, it } from "vitest";

import {
  GALLERY_ACCEPT,
  GALLERY_BATCH_MESSAGE,
  checkUploadBatch,
  galleryUploadOutcome,
  precheckPhoto
} from "./gallery-client";

describe("gallery upload client", () => {
  it("offers only JPEG, PNG and WebP in the picker", () => {
    expect(GALLERY_ACCEPT).toBe("image/jpeg,image/png,image/webp");
  });

  it("allows 1–20 files per batch", () => {
    expect(checkUploadBatch(0)).toEqual({ ok: false, message: "Choose at least one photo." });
    expect(checkUploadBatch(1)).toEqual({ ok: true });
    expect(checkUploadBatch(20)).toEqual({ ok: true });
    expect(checkUploadBatch(21)).toEqual({ ok: false, message: GALLERY_BATCH_MESSAGE });
    expect(GALLERY_BATCH_MESSAGE).toBe("Choose up to 20 photos at a time.");
  });

  it("refuses empty and over-size files before sending them", () => {
    expect(precheckPhoto({ size: 0 })).toEqual({ ok: false, code: "empty_file" });
    expect(precheckPhoto({ size: 20 * 1024 * 1024 })).toEqual({ ok: true });
    expect(precheckPhoto({ size: 20 * 1024 * 1024 + 1 })).toEqual({
      ok: false,
      code: "file_too_large"
    });
  });

  it("interprets the documented upload responses", () => {
    const photo = { id: "p1" };
    expect(
      galleryUploadOutcome(201, { data: photo, meta: { usedBytes: 10, quotaBytes: 100 } })
    ).toEqual({ ok: true, photo, usage: { usedBytes: 10, quotaBytes: 100 } });
    expect(galleryUploadOutcome(201, { data: photo })).toEqual({ ok: true, photo, usage: null });
    expect(
      galleryUploadOutcome(413, {
        error: { code: "gallery_quota_exceeded", message: "Your gallery is full (500 MB)." }
      })
    ).toEqual({
      ok: false,
      code: "gallery_quota_exceeded",
      message: "Your gallery is full (500 MB)."
    });
    // A 413 from a proxy without a JSON body is still "too large".
    expect(galleryUploadOutcome(413, null)).toEqual({ ok: false, code: "file_too_large" });
    expect(galleryUploadOutcome(415, { error: { code: "heic_unsupported" } })).toEqual({
      ok: false,
      code: "heic_unsupported"
    });
    expect(galleryUploadOutcome(401, null)).toEqual({ ok: false, code: "unauthorized" });
    expect(galleryUploadOutcome(500, null)).toEqual({ ok: false, code: "error" });
  });
});
