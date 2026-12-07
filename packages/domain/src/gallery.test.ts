import { describe, expect, it, vi } from "vitest";

import type { FileStorage } from "./attachments";
import {
  GALLERY_BULK_MAX,
  GALLERY_QUOTA_BYTES,
  albumNameKey,
  albumNameTaken,
  captureTimeFromExif,
  compareGalleryPhotos,
  decodeGalleryCursor,
  encodeGalleryCursor,
  exifWallTime,
  galleryDownloadName,
  galleryPhotoDate,
  galleryQuotaDecision,
  gallerySortTime,
  normalizeAlbumName,
  normalizeCaption,
  normalizePhotoIds,
  plausibleCaptureTime,
  resolveAlbumCover,
  zonedWallTime
} from "./gallery";
import {
  GalleryService,
  type GalleryImageProcessorPort,
  type GalleryPhotoRecord,
  type GalleryRepositoryPort
} from "./gallery-service";
import type { ApplicationPrincipal, GarageRepositoryPort } from "./vehicle-service";

const NOW = new Date("2026-12-07T12:00:00Z");
/** exif-reader builds dates from the camera's wall-clock fields with Date.UTC. */
const exif = (wall: string) => new Date(`${wall}Z`);

describe("capture time", () => {
  it("reads the wall-clock fields without applying a time zone", () => {
    expect(exifWallTime(exif("2025-07-12T14:03:22"))).toBe("2025-07-12T14:03:22");
    expect(exifWallTime(new Date(Number.NaN))).toBeNull();
    expect(exifWallTime("2025:07:12 14:03:22")).toBeNull();
    expect(exifWallTime(undefined)).toBeNull();
  });

  it("prefers DateTimeOriginal, falls back to DateTimeDigitized and never uses anything else", () => {
    expect(
      captureTimeFromExif(
        {
          dateTimeOriginal: exif("2025-07-12T14:03:22"),
          dateTimeDigitized: exif("2025-07-13T09:00:00")
        },
        NOW
      )
    ).toBe("2025-07-12T14:03:22");
    expect(captureTimeFromExif({ dateTimeDigitized: exif("2024-05-06T07:08:09") }, NOW)).toBe(
      "2024-05-06T07:08:09"
    );
    expect(captureTimeFromExif({}, NOW)).toBeNull();
  });

  it("rejects times before 1990 or more than one day ahead, falling back when the original is implausible", () => {
    expect(captureTimeFromExif({ dateTimeOriginal: exif("1989-12-31T23:59:59") }, NOW)).toBeNull();
    expect(captureTimeFromExif({ dateTimeOriginal: exif("1990-01-01T00:00:00") }, NOW)).toBe(
      "1990-01-01T00:00:00"
    );
    // Up to a day ahead is accepted (any camera time zone); later is not.
    expect(captureTimeFromExif({ dateTimeOriginal: exif("2026-12-08T11:59:59") }, NOW)).toBe(
      "2026-12-08T11:59:59"
    );
    expect(captureTimeFromExif({ dateTimeOriginal: exif("2026-12-08T12:00:01") }, NOW)).toBeNull();
    expect(
      captureTimeFromExif(
        {
          dateTimeOriginal: exif("1980-01-01T00:00:00"),
          dateTimeDigitized: exif("2025-01-02T03:04:05")
        },
        NOW
      )
    ).toBe("2025-01-02T03:04:05");
  });

  it("accepts only real calendar wall times", () => {
    expect(plausibleCaptureTime("2025-02-29T10:00:00", NOW)).toBe(false);
    expect(plausibleCaptureTime("2024-02-29T10:00:00", NOW)).toBe(true);
    expect(plausibleCaptureTime("2025-13-01T10:00:00", NOW)).toBe(false);
    expect(plausibleCaptureTime("2025-01-01T24:00:00", NOW)).toBe(false);
    expect(plausibleCaptureTime("2025-01-01 10:00:00", NOW)).toBe(false);
  });
});

describe("ordering", () => {
  const photo = (id: string, takenLocal: string | null, createdAt: string) => ({
    id,
    takenLocal,
    createdAt: new Date(createdAt)
  });

  it("sorts by capture time, else the Tallinn time it was added, newest first", () => {
    // Added 2026-07-01 00:30 Tallinn (UTC+3) = 2026-06-30T21:30Z.
    const added = photo("a", null, "2026-06-30T21:30:00Z");
    expect(gallerySortTime(added)).toBe("2026-07-01T00:30:00");
    const takenBefore = photo("b", "2026-07-01T00:00:00", "2026-12-01T10:00:00Z");
    const takenAfter = photo("c", "2026-07-01T01:00:00", "2026-01-01T10:00:00Z");
    expect([takenBefore, added, takenAfter].sort(compareGalleryPhotos).map((p) => p.id)).toEqual([
      "c",
      "a",
      "b"
    ]);
  });

  it("breaks ties by the newer created time, then by descending id", () => {
    const same = "2025-05-05T05:05:05";
    const older = photo("1", same, "2026-01-01T00:00:00Z");
    const newerLowId = photo("2", same, "2026-01-02T00:00:00Z");
    const newerHighId = photo("3", same, "2026-01-02T00:00:00Z");
    expect([older, newerLowId, newerHighId].sort(compareGalleryPhotos).map((p) => p.id)).toEqual([
      "3",
      "2",
      "1"
    ]);
  });

  it("formats wall times in the gallery time zone across daylight saving", () => {
    expect(zonedWallTime(new Date("2026-01-15T10:00:00Z"))).toBe("2026-01-15T12:00:00");
    expect(zonedWallTime(new Date("2026-07-15T10:00:00Z"))).toBe("2026-07-15T13:00:00");
  });
});

describe("cursor", () => {
  const cursor = {
    sortTime: "2025-07-12T14:03:22.000000",
    createdAt: "2026-12-07T10:00:00.123456Z",
    id: "0b9d8f4e-7a6c-4c1e-9a8b-0123456789ab"
  };

  it("round-trips and stays URL-safe", () => {
    const text = encodeGalleryCursor(cursor);
    expect(text).toMatch(/^[A-Za-z0-9_.:-]+$/);
    expect(decodeGalleryCursor(text)).toEqual(cursor);
  });

  it("rejects malformed or impossible cursors", () => {
    expect(decodeGalleryCursor("")).toBeNull();
    expect(decodeGalleryCursor("not-a-cursor")).toBeNull();
    expect(decodeGalleryCursor(encodeGalleryCursor({ ...cursor, id: "x" }))).toBeNull();
    expect(
      decodeGalleryCursor(
        encodeGalleryCursor({ ...cursor, sortTime: "2025-02-30T00:00:00.000000" })
      )
    ).toBeNull();
    expect(
      decodeGalleryCursor(encodeGalleryCursor({ ...cursor, createdAt: "2026-12-07T10:00:00Z" }))
    ).toBeNull();
  });
});

describe("albums", () => {
  it("shows the chosen cover while it is in the album, else the newest photo, else none", () => {
    expect(resolveAlbumCover("b", ["a", "b"])).toBe("b");
    expect(resolveAlbumCover("x", ["a", "b"])).toBe("a");
    expect(resolveAlbumCover(null, ["a", "b"])).toBe("a");
    expect(resolveAlbumCover(null, [])).toBeNull();
    expect(resolveAlbumCover("x", [])).toBeNull();
  });

  it("trims names to 1–60 characters on one line", () => {
    expect(normalizeAlbumName("  Track day 2025 ")).toBe("Track day 2025");
    expect(normalizeAlbumName("")).toBeNull();
    expect(normalizeAlbumName("   ")).toBeNull();
    expect(normalizeAlbumName("x".repeat(60))).toBe("x".repeat(60));
    expect(normalizeAlbumName("x".repeat(61))).toBeNull();
    // Characters, not UTF-16 units: 60 emoji fit.
    expect(normalizeAlbumName("🚗".repeat(60))).toBe("🚗".repeat(60));
    for (const control of ["a\nb", "a\tb", "a\u0085b", "a b"])
      expect(normalizeAlbumName(control)).toBeNull();
  });

  it("compares names ignoring case and surrounding space", () => {
    expect(albumNameKey(" Summer ")).toBe("summer");
    const existing = [{ id: "1", name: "Summer" }];
    expect(albumNameTaken("SUMMER", existing)).toBe(true);
    expect(albumNameTaken("summer", existing, "1")).toBe(false);
    expect(albumNameTaken("Winter", existing)).toBe(false);
  });
});

describe("captions, bulk limits, quota and naming", () => {
  it("clears blank captions and refuses long or multi-line ones", () => {
    expect(normalizeCaption(null)).toBeNull();
    expect(normalizeCaption("   ")).toBeNull();
    expect(normalizeCaption("  Fresh wax ")).toBe("Fresh wax");
    expect(normalizeCaption("x".repeat(200))).toBe("x".repeat(200));
    expect(normalizeCaption("x".repeat(201))).toBeUndefined();
    expect(normalizeCaption("one\ntwo")).toBeUndefined();
  });

  it("accepts 1–100 photo IDs and collapses duplicates", () => {
    expect(normalizePhotoIds([])).toEqual({ ok: false, error: "no_photos" });
    expect(normalizePhotoIds(["a", "b", "a"])).toEqual({ ok: true, ids: ["a", "b"] });
    const max = Array.from({ length: GALLERY_BULK_MAX }, (_, index) => String(index));
    expect(normalizePhotoIds(max)).toMatchObject({ ok: true });
    expect(normalizePhotoIds([...max, "x"])).toEqual({ ok: false, error: "too_many_photos" });
  });

  it("counts the full image and the thumbnail against 500 MB, inclusive at the boundary", () => {
    expect(GALLERY_QUOTA_BYTES).toBe(500 * 1024 * 1024);
    expect(galleryQuotaDecision(GALLERY_QUOTA_BYTES - 30, 20, 10, GALLERY_QUOTA_BYTES)).toEqual({
      ok: true,
      usedAfter: GALLERY_QUOTA_BYTES
    });
    expect(galleryQuotaDecision(GALLERY_QUOTA_BYTES - 30, 21, 10, GALLERY_QUOTA_BYTES)).toEqual({
      ok: false,
      usedBytes: GALLERY_QUOTA_BYTES - 30,
      quotaBytes: GALLERY_QUOTA_BYTES
    });
  });

  it("names downloads by the capture date, else the Tallinn date it was added", () => {
    const createdAt = new Date("2026-12-06T22:30:00Z"); // 7 Dec 00:30 in Tallinn
    expect(galleryPhotoDate({ takenLocal: "2025-07-12T14:03:22", createdAt })).toEqual({
      kind: "taken",
      date: "2025-07-12"
    });
    expect(galleryPhotoDate({ takenLocal: null, createdAt })).toEqual({
      kind: "added",
      date: "2026-12-07"
    });
    expect(galleryDownloadName({ takenLocal: "2025-07-12T14:03:22", createdAt })).toBe(
      "MBoard photo 2025-07-12.webp"
    );
    expect(galleryDownloadName({ takenLocal: null, createdAt })).toBe(
      "MBoard photo 2026-12-07.webp"
    );
  });
});

describe("GalleryService", () => {
  const principal: ApplicationPrincipal = {
    userId: "owner-1",
    role: "member",
    email: "owner@example.invalid"
  };
  const record = { id: "photo-1" } as GalleryPhotoRecord;

  function setup(options: {
    createPhoto?: GalleryRepositoryPort["createPhoto"];
    deletePhotos?: GalleryRepositoryPort["deletePhotos"];
    vehicleOwner?: string;
    used?: number;
    place?: { name: string; countryCode: string } | null;
  }) {
    const events: string[] = [];
    const garage = {
      find: vi.fn(async () => ({
        id: "vehicle-1",
        ownerId: options.vehicleOwner ?? "owner-1",
        archivedAt: null
      }))
    } as unknown as GarageRepositoryPort;
    let next = 0;
    const storage = {
      put: vi.fn(async () => {
        next += 1;
        events.push(`put:${next}`);
        return `key-${next}`;
      }),
      delete: vi.fn(async (key: string) => {
        events.push(`remove:${key}`);
      })
    } as unknown as FileStorage;
    const processor: GalleryImageProcessorPort = {
      process: vi.fn(async () => ({
        ok: true as const,
        value: {
          full: { bytes: new Uint8Array(20), width: 4, height: 3 },
          thumbnail: { bytes: new Uint8Array(10), width: 4, height: 3 },
          sha256: "a".repeat(64),
          takenLocal: null,
          place: options.place ?? null
        }
      }))
    };
    const repository = {
      usage: vi.fn(async () => options.used ?? 0),
      findAlbum: vi.fn(async () => null),
      createPhoto: vi.fn(
        options.createPhoto ??
          (async () => {
            events.push("createPhoto");
            return { ok: true as const, value: record };
          })
      ),
      deletePhotos: vi.fn(
        options.deletePhotos ??
          (async () => {
            events.push("commit");
            return { ok: true as const, value: { deleted: 1, storageKeys: ["k1", "k2"] } };
          })
      )
    } as unknown as GalleryRepositoryPort;
    const service = new GalleryService(garage, repository, storage, processor, {
      quotaBytes: 100,
      log: vi.fn()
    });
    return { service, events, processor, storage, repository };
  }

  it("writes both files before the row and removes them when the transaction refuses", async () => {
    const { service, events } = setup({
      createPhoto: async () => ({ ok: false, error: "gallery_quota_exceeded" })
    });
    const result = await service.upload(principal, "vehicle-1", {
      bytes: new Uint8Array([1]),
      albumId: null
    });
    expect(result).toEqual({ ok: false, error: "gallery_quota_exceeded" });
    expect(events).toEqual(["put:1", "put:2", "remove:key-1", "remove:key-2"]);
  });

  it("removes written files when the transaction throws", async () => {
    const { service, events } = setup({
      createPhoto: async () => {
        throw new Error("database unavailable");
      }
    });
    await expect(
      service.upload(principal, "vehicle-1", { bytes: new Uint8Array([1]), albumId: null })
    ).rejects.toThrow("database unavailable");
    expect(events).toEqual(["put:1", "put:2", "remove:key-1", "remove:key-2"]);
  });

  it("refuses at the quota and for another owner's vehicle before processing", async () => {
    const full = setup({ used: 100 });
    expect(
      await full.service.upload(principal, "vehicle-1", {
        bytes: new Uint8Array([1]),
        albumId: null
      })
    ).toEqual({ ok: false, error: "gallery_quota_exceeded" });
    expect(full.processor.process).not.toHaveBeenCalled();
    const foreign = setup({ vehicleOwner: "owner-2" });
    expect(
      await foreign.service.upload(principal, "vehicle-1", {
        bytes: new Uint8Array([1]),
        albumId: null
      })
    ).toEqual({ ok: false, error: "not_found" });
    expect(foreign.processor.process).not.toHaveBeenCalled();
  });

  it("refuses an unknown album before processing", async () => {
    const { service, processor } = setup({});
    expect(
      await service.upload(principal, "vehicle-1", {
        bytes: new Uint8Array([1]),
        albumId: "album-x"
      })
    ).toEqual({ ok: false, error: "invalid_album" });
    expect(processor.process).not.toHaveBeenCalled();
  });

  it("stores the processed place as both columns, and neither without a valid place", async () => {
    for (const [place, expected] of [
      [
        { name: "Tartu", countryCode: "EE" },
        { placeName: "Tartu", placeCountryCode: "EE" }
      ],
      [null, { placeName: null, placeCountryCode: null }],
      [
        { name: "Tartu", countryCode: "ee" },
        { placeName: null, placeCountryCode: null }
      ],
      [
        { name: " ", countryCode: "EE" },
        { placeName: null, placeCountryCode: null }
      ]
    ] as const) {
      const { service, repository } = setup({ place });
      await service.upload(principal, "vehicle-1", { bytes: new Uint8Array([1]), albumId: null });
      const input = vi.mocked(repository.createPhoto).mock.calls[0]?.[2];
      expect(input).toMatchObject(expected);
      // Nothing but the two place columns: no coordinate reaches the repository.
      expect(Object.keys(input ?? {}).sort()).toEqual(
        [
          "byteSize",
          "height",
          "placeCountryCode",
          "placeName",
          "sha256",
          "storageKey",
          "takenLocal",
          "thumbnailByteSize",
          "thumbnailHeight",
          "thumbnailStorageKey",
          "thumbnailWidth",
          "width"
        ].sort()
      );
    }
  });

  it("deletes files only after the transaction committed, and none when it refuses", async () => {
    const ok = setup({});
    expect(await ok.service.deletePhotos(principal, "vehicle-1", ["p1", "p1"])).toEqual({
      ok: true,
      value: { deleted: 1 }
    });
    expect(ok.events).toEqual(["commit", "remove:k1", "remove:k2"]);
    expect(ok.repository.deletePhotos).toHaveBeenCalledWith("owner-1", "vehicle-1", ["p1"]);
    const refused = setup({ deletePhotos: async () => ({ ok: false, error: "invalid_photos" }) });
    expect(await refused.service.deletePhotos(principal, "vehicle-1", ["p1"])).toEqual({
      ok: false,
      error: "invalid_photos"
    });
    expect(refused.storage.delete).not.toHaveBeenCalled();
    expect(await refused.service.deletePhotos(principal, "vehicle-1", [])).toEqual({
      ok: false,
      error: "no_photos"
    });
  });
});
