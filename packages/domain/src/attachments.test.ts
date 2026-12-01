import { describe, expect, it, vi } from "vitest";

import {
  ATTACHMENT_MAX_BYTES,
  AttachmentService,
  DISPLAY_NAME_MAX_LENGTH,
  MEGABYTE,
  detectFileType,
  filesRemovedByDeleting,
  hasPdfStructure,
  quotaDecision,
  sanitizeDisplayName,
  storedFileRemover,
  targetAcceptsKind,
  type AttachmentRecord,
  type AttachmentRepositoryPort,
  type FileStorage,
  type UploadProcessorPort
} from "./attachments";
import type { GarageRepositoryPort, VehicleRecord } from "./vehicle-service";

/** ASCII test strings to bytes (the domain package has no DOM or Node types). */
const text = (value: string) => Uint8Array.from(value, (character) => character.charCodeAt(0));
const bytes = (...values: number[]) => new Uint8Array(values);
const char = (codePoint: number) => String.fromCodePoint(codePoint);

function withAt(length: number, offset: number, content: Uint8Array): Uint8Array {
  const result = new Uint8Array(length);
  result.set(content, offset);
  return result;
}

describe("detectFileType (magic bytes only)", () => {
  it("accepts PDF, JPEG, PNG and WebP by their signatures", () => {
    expect(detectFileType(text("%PDF-1.7\n..."))).toEqual({ accepted: true, type: "pdf" });
    expect(detectFileType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))).toEqual({
      accepted: true,
      type: "jpeg"
    });
    expect(detectFileType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toEqual({
      accepted: true,
      type: "png"
    });
    expect(detectFileType(text("RIFF\0\0\0\0WEBPVP8 "))).toEqual({ accepted: true, type: "webp" });
  });

  it("recognises HEIC by its ftyp brand, including a compatible-brand-only file", () => {
    const heic = withAt(32, 0, bytes(0, 0, 0, 0x18));
    heic.set(text("ftypheic"), 4);
    expect(detectFileType(heic)).toEqual({ accepted: false, reason: "heic" });
    const compatible = withAt(32, 0, bytes(0, 0, 0, 0x18));
    compatible.set(text("ftypXXXX\0\0\0\0mif1"), 4);
    expect(detectFileType(compatible)).toEqual({ accepted: false, reason: "heic" });
    const avif = withAt(32, 0, bytes(0, 0, 0, 0x18));
    avif.set(text("ftypavif"), 4);
    expect(detectFileType(avif)).toEqual({ accepted: false, reason: "unknown" });
  });

  it("rejects SVG and XML markup, with or without a BOM and leading whitespace", () => {
    expect(detectFileType(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toMatchObject({
      reason: "svg"
    });
    expect(detectFileType(text('  \n<?xml version="1.0"?><svg/>'))).toMatchObject({
      reason: "svg"
    });
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...text("<SVG></SVG>")]);
    expect(detectFileType(bom)).toMatchObject({ reason: "svg" });
  });

  it("rejects executables and archives whatever their name", () => {
    for (const executable of [
      bytes(0x4d, 0x5a, 0x90, 0),
      bytes(0x7f, 0x45, 0x4c, 0x46, 2),
      text("#!/bin/sh\n"),
      bytes(0xcf, 0xfa, 0xed, 0xfe)
    ])
      expect(detectFileType(executable)).toEqual({ accepted: false, reason: "executable" });
    for (const archive of [
      bytes(0x50, 0x4b, 0x03, 0x04),
      bytes(0x1f, 0x8b, 8),
      bytes(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c),
      text("Rar!\x1a\x07\x00"),
      withAt(300, 257, text("ustar"))
    ])
      expect(detectFileType(archive)).toEqual({ accepted: false, reason: "archive" });
  });

  it("rejects empty and unrecognised content", () => {
    expect(detectFileType(new Uint8Array())).toEqual({ accepted: false, reason: "empty" });
    expect(detectFileType(text("plain text, not a document"))).toEqual({
      accepted: false,
      reason: "unknown"
    });
    expect(detectFileType(bytes(0xff, 0xd8))).toEqual({ accepted: false, reason: "unknown" });
  });
});

describe("hasPdfStructure", () => {
  it("requires a versioned header and an end-of-file marker", () => {
    expect(hasPdfStructure(text("%PDF-1.4\n1 0 obj\nendobj\ntrailer\n%%EOF\n"))).toBe(true);
    expect(hasPdfStructure(text("%PDF-2.0\n%%EOF"))).toBe(true);
    // A PDF header on a non-PDF (an executable after the magic, no trailer).
    expect(hasPdfStructure(new Uint8Array([...text("%PDF-"), 0x4d, 0x5a, 0, 0]))).toBe(false);
    expect(hasPdfStructure(text("%PDF-1.4\nno trailer here"))).toBe(false);
    expect(hasPdfStructure(text("%PDF-x.y\n%%EOF"))).toBe(false);
  });
});

describe("sanitizeDisplayName", () => {
  it("drops path components and forces the stored extension", () => {
    expect(sanitizeDisplayName("C:\\Users\\someone\\Invoice 2026.pdf", "document")).toBe(
      "Invoice 2026.pdf"
    );
    expect(sanitizeDisplayName("../../etc/passwd", "document")).toBe("passwd.pdf");
    expect(sanitizeDisplayName("tool.exe", "document")).toBe("tool.pdf");
    expect(sanitizeDisplayName("IMG_0001.HEIC.jpg", "image")).toBe("IMG_0001.HEIC.webp");
    expect(sanitizeDisplayName("photo", "image")).toBe("photo.webp");
  });

  it("removes control, zero-width and bidirectional characters and reserved punctuation", () => {
    const spoof = `invoice${char(0x202e)}fdp.exe`;
    expect(sanitizeDisplayName(spoof, "document")).toBe("invoicefdp.pdf");
    expect(sanitizeDisplayName(`a${char(0)}b${char(0x0d)}${char(0x0a)}c.pdf`, "document")).toBe(
      "abc.pdf"
    );
    expect(sanitizeDisplayName(`x${char(0x200b)}y${char(0xfeff)}.pdf`, "document")).toBe("xy.pdf");
    expect(sanitizeDisplayName('re"ce<i>pt|?*.pdf', "document")).toBe("re_ce_i_pt___.pdf");
    expect(sanitizeDisplayName("  many   spaces  .pdf", "document")).toBe("many spaces.pdf");
  });

  it("refuses hidden or empty names and normalizes Unicode", () => {
    expect(sanitizeDisplayName(".htaccess", "document")).toBe("htaccess.pdf");
    expect(sanitizeDisplayName("...", "document")).toBe("document.pdf");
    expect(sanitizeDisplayName("", "image")).toBe("image.webp");
    expect(sanitizeDisplayName(`Ka${char(0x0308)}ru.pdf`, "document")).toBe(`K${char(0xe4)}ru.pdf`);
  });

  it("caps the length, extension included, without splitting code points", () => {
    const long = sanitizeDisplayName(`${"a".repeat(300)}.pdf`, "document");
    expect([...long]).toHaveLength(DISPLAY_NAME_MAX_LENGTH);
    expect(long.endsWith(".pdf")).toBe(true);
    const emoji = sanitizeDisplayName(`${char(0x1f697).repeat(200)}.jpg`, "image");
    expect([...emoji]).toHaveLength(DISPLAY_NAME_MAX_LENGTH);
    expect(emoji.endsWith(".webp")).toBe(true);
  });
});

describe("quotaDecision", () => {
  const quota = 250 * MEGABYTE;
  it("allows an upload that reaches the quota exactly and refuses one byte more", () => {
    expect(quotaDecision(quota - 10, 10, quota)).toEqual({ ok: true, usedAfter: quota });
    expect(quotaDecision(quota - 10, 11, quota)).toEqual({
      ok: false,
      usedBytes: quota - 10,
      quotaBytes: quota
    });
    expect(quotaDecision(0, ATTACHMENT_MAX_BYTES, quota)).toEqual({
      ok: true,
      usedAfter: ATTACHMENT_MAX_BYTES
    });
    expect(quotaDecision(quota, 1, quota).ok).toBe(false);
  });

  it("rejects invalid arithmetic inputs", () => {
    expect(() => quotaDecision(-1, 1, quota)).toThrow();
    expect(() => quotaDecision(0, 0, quota)).toThrow();
    expect(() => quotaDecision(0.5, 1, quota)).toThrow();
  });
});

function record(id: string, links: AttachmentRecord["links"]): AttachmentRecord {
  return {
    id,
    ownerId: "owner-a",
    vehicleId: "vehicle-a",
    storageKey: `key-${id}`,
    displayName: `${id}.pdf`,
    mediaType: "application/pdf",
    kind: "document",
    byteSize: 100,
    sha256: "0".repeat(64),
    createdAt: new Date("2026-06-01T10:00:00Z"),
    links
  };
}

describe("filesRemovedByDeleting", () => {
  it("returns only files whose every link is being deleted", () => {
    const onlyEvent = record("a", [{ kind: "service_event", id: "e1" }]);
    const eventAndExpense = record("b", [
      { kind: "service_event", id: "e1" },
      { kind: "expense", id: "x1" }
    ]);
    const shared = record("c", [
      { kind: "service_event", id: "e1" },
      { kind: "action_item", id: "i1" }
    ]);
    const other = record("d", [{ kind: "action_item", id: "i1" }]);
    const all = [onlyEvent, eventAndExpense, shared, other];
    expect(filesRemovedByDeleting(all, [{ kind: "service_event", id: "e1" }])).toEqual([onlyEvent]);
    expect(
      filesRemovedByDeleting(all, [
        { kind: "service_event", id: "e1" },
        { kind: "expense", id: "x1" }
      ])
    ).toEqual([onlyEvent, eventAndExpense]);
    // The same id under another kind is a different record.
    expect(filesRemovedByDeleting(all, [{ kind: "expense", id: "e1" }])).toEqual([]);
  });
});

describe("storedFileRemover", () => {
  it("continues after a failed delete and logs only an event name and error code", async () => {
    const deleted: string[] = [];
    const storage = {
      delete: vi.fn(async (key: string) => {
        if (key === "bad") throw Object.assign(new Error("C:\\private\\path"), { code: "EPERM" });
        deleted.push(key);
      })
    } as unknown as FileStorage;
    const log = vi.fn();
    await storedFileRemover(storage, log)(["one", "bad", "two"]);
    expect(deleted).toEqual(["one", "two"]);
    expect(log).toHaveBeenCalledWith("attachment.storage_delete_failed", { code: "EPERM" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });
});

const principal = { userId: "owner-a", role: "member" as const, email: "a@example.invalid" };

function vehicle(overrides: Partial<VehicleRecord> = {}): VehicleRecord {
  return {
    id: "vehicle-a",
    ownerId: "owner-a",
    registrationNumber: null,
    vin: null,
    model: "Synthetic",
    chassis: null,
    modelYear: null,
    engine: null,
    fuelType: null,
    preferredFuelGrade: null,
    fuelTankLiters: null,
    acquiredOn: null,
    acquisitionKm: null,
    acquisitionPriceEurCents: null,
    archivedAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides
  } as VehicleRecord;
}

function setup(options: {
  vehicle?: VehicleRecord;
  create?: AttachmentRepositoryPort["createWithLink"];
  processed?: Awaited<ReturnType<UploadProcessorPort["process"]>>;
  used?: number;
}) {
  const garage = {
    find: vi.fn(async () => options.vehicle ?? vehicle())
  } as unknown as GarageRepositoryPort;
  const stored = new Set<string>();
  const storage: FileStorage = {
    put: vi.fn(async () => {
      stored.add("new-key");
      return "new-key";
    }),
    readStream: vi.fn(async () => null),
    delete: vi.fn(async (key: string) => {
      stored.delete(key);
    }),
    exists: vi.fn(async (key: string) => stored.has(key)),
    entries: async function* () {}
  };
  const repository = {
    usage: vi.fn(async () => options.used ?? 0),
    targetExists: vi.fn(async () => true),
    createWithLink:
      options.create ??
      vi.fn(async (_owner, _vehicle, input) => ({
        ok: true as const,
        value: { ...record("new", [{ kind: "service_event", id: "e1" }]), ...input }
      })),
    link: vi.fn(),
    unlink: vi.fn(async () => ({
      ok: true as const,
      value: { fileDeleted: true, deletedStorageKey: "new-key" }
    })),
    listVehicle: vi.fn(async () => []),
    find: vi.fn(async () => null)
  } as unknown as AttachmentRepositoryPort;
  const processor: UploadProcessorPort = {
    process: vi.fn(
      async () =>
        options.processed ?? {
          ok: true as const,
          value: {
            kind: "document" as const,
            mediaType: "application/pdf" as const,
            bytes: text("%PDF-1.4\n%%EOF"),
            displayName: "doc.pdf",
            sha256: "a".repeat(64)
          }
        }
    )
  };
  const log = vi.fn();
  const service = new AttachmentService(garage, repository, storage, processor, {
    quotaBytes: 1000,
    log
  });
  return { service, storage, repository, processor, stored, log, garage };
}

const upload = {
  target: { kind: "service_event" as const, id: "e1" },
  originalName: "doc.pdf",
  bytes: text("%PDF-1.4\n%%EOF")
};

describe("AttachmentService", () => {
  it("writes the file before the row and keeps both on success", async () => {
    const { service, stored, repository } = setup({});
    const result = await service.upload(principal, "vehicle-a", upload);
    expect(result).toMatchObject({ ok: true, value: { storageKey: "new-key" } });
    expect(stored.has("new-key")).toBe(true);
    expect(repository.createWithLink).toHaveBeenCalledWith(
      "owner-a",
      "vehicle-a",
      expect.objectContaining({ storageKey: "new-key", byteSize: upload.bytes.length }),
      upload.target,
      1000
    );
  });

  it("deletes the stored file when the transaction refuses or fails", async () => {
    const refused = setup({
      create: vi.fn(async () => ({ ok: false as const, error: "quota_exceeded" as const }))
    });
    expect(await refused.service.upload(principal, "vehicle-a", upload)).toEqual({
      ok: false,
      error: "quota_exceeded"
    });
    expect(refused.stored.size).toBe(0);
    const failed = setup({
      create: vi.fn(async () => {
        throw new Error("database unavailable");
      })
    });
    await expect(failed.service.upload(principal, "vehicle-a", upload)).rejects.toThrow(
      "database unavailable"
    );
    expect(failed.stored.size).toBe(0);
  });

  it("stores nothing for a foreign vehicle, a rejected file, an over-size body or a full quota", async () => {
    const foreign = setup({ vehicle: vehicle({ ownerId: "owner-b" }) });
    expect(await foreign.service.upload(principal, "vehicle-a", upload)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(foreign.processor.process).not.toHaveBeenCalled();
    const rejected = setup({ processed: { ok: false, error: "heic_not_supported" } });
    expect(await rejected.service.upload(principal, "vehicle-a", upload)).toEqual({
      ok: false,
      error: "heic_not_supported"
    });
    expect(rejected.storage.put).not.toHaveBeenCalled();
    const large = setup({});
    expect(
      await large.service.upload(principal, "vehicle-a", {
        ...upload,
        bytes: new Uint8Array(ATTACHMENT_MAX_BYTES + 1)
      })
    ).toEqual({ ok: false, error: "file_too_large" });
    expect(large.processor.process).not.toHaveBeenCalled();
    const full = setup({ used: 1000 });
    expect(await full.service.upload(principal, "vehicle-a", upload)).toEqual({
      ok: false,
      error: "quota_exceeded"
    });
    expect(full.processor.process).not.toHaveBeenCalled();
  });

  it("removes the stored file only after a confirmed last-link unlink committed", async () => {
    const { service, storage, repository } = setup({});
    expect(
      await service.unlink(principal, "vehicle-a", "att", { kind: "expense", id: "x" }, true)
    ).toEqual({ ok: true, value: { fileDeleted: true } });
    expect(repository.unlink).toHaveBeenCalledWith(
      "owner-a",
      "vehicle-a",
      "att",
      { kind: "expense", id: "x" },
      true
    );
    expect(storage.delete).toHaveBeenCalledWith("new-key");
  });

  it("reports a missing stored file as unavailable and logs it safely", async () => {
    const { service, repository, log } = setup({});
    vi.mocked(repository.find).mockResolvedValue(record("a", []));
    expect(await service.open(principal, "vehicle-a", "a")).toBeNull();
    expect(log).toHaveBeenCalledWith("attachment.file_missing");
  });
});

describe("image-only targets (M6 follow-up: tire-set photos)", () => {
  const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10);
  const photo = {
    kind: "image" as const,
    mediaType: "image/webp" as const,
    bytes: text("RIFF0000WEBP"),
    displayName: "photo.webp",
    sha256: "b".repeat(64)
  };

  it("accepts images on every target and PDFs everywhere except tire sets", () => {
    for (const kind of ["service_event", "expense", "action_item", "tire_set"] as const)
      expect(targetAcceptsKind(kind, "image")).toBe(true);
    expect(targetAcceptsKind("service_event", "document")).toBe(true);
    expect(targetAcceptsKind("expense", "document")).toBe(true);
    expect(targetAcceptsKind("action_item", "document")).toBe(true);
    expect(targetAcceptsKind("tire_set", "document")).toBe(false);
  });

  it("refuses a PDF upload for a tire set before processing or storage", async () => {
    const { service, processor, storage } = setup({});
    expect(
      await service.upload(principal, "vehicle-a", {
        ...upload,
        target: { kind: "tire_set", id: "t1" }
      })
    ).toEqual({ ok: false, error: "image_required" });
    expect(processor.process).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("still accepts a PDF for the M5b targets and an image for a tire set", async () => {
    for (const kind of ["service_event", "expense", "action_item"] as const) {
      const { service } = setup({});
      expect(
        (await service.upload(principal, "vehicle-a", { ...upload, target: { kind, id: "r1" } })).ok
      ).toBe(true);
    }
    const images = setup({ processed: { ok: true, value: photo } });
    const result = await images.service.upload(principal, "vehicle-a", {
      target: { kind: "tire_set", id: "t1" },
      originalName: "photo.jpg",
      bytes: jpeg
    });
    expect(result.ok).toBe(true);
  });

  it("refuses linking an existing PDF to a tire set and allows an existing image", async () => {
    const { service, repository } = setup({});
    vi.mocked(repository.find).mockResolvedValueOnce(record("pdf", []));
    expect(
      await service.link(principal, "vehicle-a", "pdf", { kind: "tire_set", id: "t1" })
    ).toEqual({ ok: false, error: "image_required" });
    expect(repository.link).not.toHaveBeenCalled();
    vi.mocked(repository.find).mockResolvedValueOnce({
      ...record("img", []),
      kind: "image",
      mediaType: "image/webp"
    });
    vi.mocked(repository.link).mockResolvedValueOnce({
      ok: true,
      value: { record: record("img", []), created: true }
    });
    expect(
      (await service.link(principal, "vehicle-a", "img", { kind: "tire_set", id: "t1" })).ok
    ).toBe(true);
    // A PDF may still be linked to the other targets.
    vi.mocked(repository.find).mockResolvedValueOnce(record("pdf", []));
    vi.mocked(repository.link).mockResolvedValueOnce({
      ok: true,
      value: { record: record("pdf", []), created: true }
    });
    expect(
      (await service.link(principal, "vehicle-a", "pdf", { kind: "expense", id: "x1" })).ok
    ).toBe(true);
  });
});
