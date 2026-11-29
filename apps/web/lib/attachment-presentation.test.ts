import type { AttachmentRecord } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import { attachmentPanel, filesDeletedWith } from "./attachment-context";

import {
  deletedFilesText,
  formatBytes,
  uploadErrorMessage,
  usageLine
} from "./attachment-presentation";
import { precheckFile, uploadOutcome } from "./client/attachment-upload";

const MB = 1024 * 1024;

describe("attachment presentation", () => {
  it("formats sizes and the usage line", () => {
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(900)).toBe("900 bytes");
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(12.4 * MB)).toBe("12.4 MB");
    expect(formatBytes(2 * MB + 300)).toBe("2 MB");
    expect(formatBytes(250 * MB)).toBe("250 MB");
    expect(usageLine(12.4 * MB, 250 * MB)).toBe("12.4 MB of 250 MB used");
    expect(usageLine(0, 250 * MB)).toBe("0 MB of 250 MB used");
  });

  it("states how many files a record deletion removes", () => {
    expect(deletedFilesText(0)).toBeNull();
    expect(deletedFilesText(1)).toBe(
      "1 attached file that is not attached anywhere else will be deleted too."
    );
    expect(deletedFilesText(3)).toBe(
      "3 attached files that are not attached anywhere else will be deleted too."
    );
  });

  it("maps upload errors to clear messages", () => {
    expect(uploadErrorMessage("heic_not_supported", undefined, null)).toBe(
      "HEIC isn't supported — please export the photo as JPEG"
    );
    expect(uploadErrorMessage("file_too_large", undefined, null)).toBe(
      "This file is too large. Files can be at most 20 MB."
    );
    expect(
      uploadErrorMessage("quota_exceeded", undefined, { usedBytes: 2 * MB, quotaBytes: 3 * MB })
    ).toBe("There is not enough storage left for this file (2 MB of 3 MB used).");
    expect(uploadErrorMessage("unsupported_file_type", "server", null)).toBe(
      "This file type isn't supported. Attach a PDF, JPEG, PNG or WebP file."
    );
    expect(uploadErrorMessage("target_not_found", "The record is gone.", null)).toBe(
      "The record is gone."
    );
  });
});

describe("upload client", () => {
  it("refuses empty and over-size files before sending them", () => {
    expect(precheckFile({ size: 0 })).toEqual({ ok: false, code: "empty_file" });
    expect(precheckFile({ size: 20 * MB + 1 })).toEqual({ ok: false, code: "file_too_large" });
    expect(precheckFile({ size: 20 * MB })).toEqual({ ok: true });
  });

  it("interprets the documented responses", () => {
    expect(
      uploadOutcome(201, {
        data: { displayName: "a.pdf" },
        meta: { usedBytes: 10, quotaBytes: 100 }
      })
    ).toEqual({ ok: true, displayName: "a.pdf", usage: { usedBytes: 10, quotaBytes: 100 } });
    expect(uploadOutcome(413, null)).toEqual({ ok: false, code: "file_too_large" });
    expect(uploadOutcome(415, { error: { code: "heic_not_supported", message: "HEIC" } })).toEqual({
      ok: false,
      code: "heic_not_supported",
      message: "HEIC"
    });
    expect(uploadOutcome(500, "not json")).toEqual({ ok: false, code: "error" });
  });
});

describe("attachment panel data", () => {
  it("dates uploads in Europe/Tallinn and counts files a deletion would remove", () => {
    const record = (id: string, links: AttachmentRecord["links"]): AttachmentRecord => ({
      id,
      ownerId: "owner",
      vehicleId: "vehicle",
      storageKey: "key-" + id,
      displayName: id + ".pdf",
      mediaType: "application/pdf",
      kind: "document",
      byteSize: 10,
      sha256: "a".repeat(64),
      // 22:30 UTC on 29 November is already 30 November in Tallinn (UTC+2).
      createdAt: new Date("2026-11-29T22:30:00Z"),
      links
    });
    const files = {
      attachments: [
        record("a", [{ kind: "service_event", id: "e1" }]),
        record("b", [
          { kind: "service_event", id: "e1" },
          { kind: "action_item", id: "i1" }
        ])
      ],
      usage: { usedBytes: 20, quotaBytes: 100 }
    };
    const panel = attachmentPanel(files, { kind: "service_event", id: "e1" });
    expect(panel.attachments.map((item) => [item.id, item.addedOn, item.linkCount])).toEqual([
      ["a", "2026-11-30", 1],
      ["b", "2026-11-30", 2]
    ]);
    expect(panel.available).toEqual([]);
    expect(JSON.stringify(panel)).not.toContain("key-");
    expect(
      attachmentPanel(files, { kind: "action_item", id: "i1" }).available.map((item) => item.id)
    ).toEqual(["a"]);
    expect(filesDeletedWith(files, [{ kind: "service_event", id: "e1" }])).toBe(1);
    expect(filesDeletedWith(files, [{ kind: "action_item", id: "i1" }])).toBe(0);
  });
});
