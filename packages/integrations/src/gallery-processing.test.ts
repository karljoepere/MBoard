import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";

import { PlaceIndex } from "@mboard/domain";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import { SharpGalleryProcessor, readCaptureTime, readPhotoDetails } from "./gallery-processing";
import { readPlaceIndex } from "./place-list";
import {
  SYNTHETIC_EXIF_MARKER,
  fakePdfHeader,
  imageMetadataPresence,
  imageSize,
  syntheticHeicHeader,
  syntheticGpsFields,
  syntheticJpegWithExifDates,
  syntheticPdf,
  syntheticPng,
  syntheticPngWithIcc,
  syntheticWebp
} from "./synthetic-files";

const NOW = new Date("2026-12-07T12:00:00Z");
// A tiny injected place list (public town-centre coordinates only); the shipped list is tested below.
const TINY_INDEX = new PlaceIndex([
  { name: "Tartu", countryCode: "EE", latitude: 58.381, longitude: 26.725 },
  { name: "Tallinn", countryCode: "EE", latitude: 59.437, longitude: 24.754 },
  { name: "Ushuaia", countryCode: "AR", latitude: -54.8, longitude: -68.3 }
]);
const tinyPlaces = async () => TINY_INDEX;
const processor = new SharpGalleryProcessor({ now: () => NOW, places: tinyPlaces });
/** Synthetic public positions: Tartu town hall and the town centre of Ushuaia. */
const TARTU_TOWN_HALL = { latitude: 58.38, longitude: 26.722 };
const USHUAIA = { latitude: -54.807, longitude: -68.307 };

async function processed(bytes: Uint8Array) {
  const result = await processor.process(bytes);
  if (!result.ok) throw new Error(`Unexpected rejection: ${result.error}`);
  return result.value;
}

async function exifOf(bytes: Uint8Array): Promise<Uint8Array | undefined> {
  return (await sharp(bytes).metadata()).exif;
}

describe("readCaptureTime", () => {
  it("reads DateTimeOriginal, else DateTimeDigitized, never the file's DateTime", async () => {
    const both = await syntheticJpegWithExifDates({
      dateTimeOriginal: "2025:07:12 14:03:22",
      dateTimeDigitized: "2025:07:13 09:00:00",
      dateTime: "2026:01:01 08:00:00"
    });
    expect(readCaptureTime(await exifOf(both), NOW)).toBe("2025-07-12T14:03:22");
    const digitized = await syntheticJpegWithExifDates({
      dateTimeDigitized: "2024:05:06 07:08:09"
    });
    expect(readCaptureTime(await exifOf(digitized), NOW)).toBe("2024-05-06T07:08:09");
    const modifiedOnly = await syntheticJpegWithExifDates({ dateTime: "2024:05:06 07:08:09" });
    expect(readCaptureTime(await exifOf(modifiedOnly), NOW)).toBeNull();
  });

  it("gives null for implausible dates, missing EXIF and malformed EXIF", async () => {
    const future = await syntheticJpegWithExifDates({ dateTimeOriginal: "2027:01:01 00:00:00" });
    expect(readCaptureTime(await exifOf(future), NOW)).toBeNull();
    const old = await syntheticJpegWithExifDates({ dateTimeOriginal: "1980:01:01 00:00:00" });
    expect(readCaptureTime(await exifOf(old), NOW)).toBeNull();
    const zeroed = await syntheticJpegWithExifDates({ dateTimeOriginal: "0000:00:00 00:00:00" });
    expect(readCaptureTime(await exifOf(zeroed), NOW)).toBeNull();
    expect(readCaptureTime(undefined, NOW)).toBeNull();
    expect(readCaptureTime(new Uint8Array(0), NOW)).toBeNull();
    expect(readCaptureTime(new TextEncoder().encode("Exif\0\0garbage"), NOW)).toBeNull();
    expect(readCaptureTime(new Uint8Array([0x4d, 0x4d, 0x00, 0x2a, 0xff, 0xff]), NOW)).toBeNull();
  });
});

describe("readPhotoDetails (town from EXIF GPS)", () => {
  it("names the nearest town, for N/E and S/W references", async () => {
    const tartu = await exifOf(await syntheticJpegWithExifDates({ gps: TARTU_TOWN_HALL }));
    expect(await readPhotoDetails(tartu, NOW, tinyPlaces)).toEqual({
      takenLocal: null,
      place: { name: "Tartu", countryCode: "EE" }
    });
    const south = await exifOf(await syntheticJpegWithExifDates({ gps: USHUAIA }));
    expect((await readPhotoDetails(south, NOW, tinyPlaces)).place).toEqual({
      name: "Ushuaia",
      countryCode: "AR"
    });
  });

  it("gives no place without GPS, at 0, 0, far from any town or for malformed values", async () => {
    const places = vi.fn(tinyPlaces);
    for (const gps of [
      false,
      { latitude: 0, longitude: 0 },
      { fields: { GPSLatitudeRef: "N", GPSLatitude: "58/1 22/1 48/1" } },
      { fields: { ...syntheticGpsFields(TARTU_TOWN_HALL), GPSLatitudeRef: "X" } },
      { fields: { ...syntheticGpsFields(TARTU_TOWN_HALL), GPSLatitude: "91/1 0/1 0/1" } },
      { fields: { ...syntheticGpsFields(TARTU_TOWN_HALL), GPSLongitude: "26/1 75/1 0/1" } },
      { fields: { ...syntheticGpsFields(TARTU_TOWN_HALL), GPSLatitude: "58/0 22/1 48/1" } }
    ] as const) {
      const exif = await exifOf(await syntheticJpegWithExifDates({ gps }));
      expect((await readPhotoDetails(exif, NOW, places)).place, JSON.stringify(gps)).toBeNull();
    }
    // The place list is not even loaded for a photo without a usable position.
    expect(places).not.toHaveBeenCalled();
    const farAway = await exifOf(
      await syntheticJpegWithExifDates({ gps: { latitude: 30, longitude: -40 } })
    );
    expect((await readPhotoDetails(farAway, NOW, places)).place).toBeNull();
    expect(places).toHaveBeenCalledTimes(1);
    expect(await readPhotoDetails(undefined, NOW, places)).toEqual({
      takenLocal: null,
      place: null
    });
  });

  it("keeps the capture time when the place list fails, and never returns coordinates", async () => {
    const exif = await exifOf(
      await syntheticJpegWithExifDates({
        dateTimeOriginal: "2025:07:12 14:03:22",
        gps: TARTU_TOWN_HALL
      })
    );
    expect(
      await readPhotoDetails(exif, NOW, async () => {
        throw new Error("unreadable list");
      })
    ).toEqual({ takenLocal: "2025-07-12T14:03:22", place: null });
    expect(await readPhotoDetails(exif, NOW, async () => null)).toEqual({
      takenLocal: "2025-07-12T14:03:22",
      place: null
    });
    const details = await readPhotoDetails(exif, NOW, tinyPlaces);
    expect(Object.keys(details).sort()).toEqual(["place", "takenLocal"]);
    expect(Object.keys(details.place ?? {}).sort()).toEqual(["countryCode", "name"]);
    expect(JSON.stringify(details)).not.toMatch(/58\.3|26\.7|"lat|"lon|gps/i);
  });
});

describe("shipped place list (GeoNames cities1000)", () => {
  it("is at most 4 MB, loads and names public town centres", async () => {
    const { size } = await stat(new URL("../data/places-cities1000.tsv.gz", import.meta.url));
    expect(size).toBeLessThanOrEqual(4 * 1024 * 1024);
    const index = await readPlaceIndex();
    expect(index.size).toBeGreaterThan(100_000);
    expect(index.nearest(TARTU_TOWN_HALL)).toEqual({ name: "Tartu", countryCode: "EE" });
    expect(index.nearest({ latitude: 58.385, longitude: 24.497 })).toEqual({
      name: "Pärnu",
      countryCode: "EE"
    });
    // Mid-Atlantic: nothing within 30 km.
    expect(index.nearest({ latitude: 30, longitude: -40 })).toBeNull();
  });
});

describe("SharpGalleryProcessor", () => {
  it("encodes a JPEG as a metadata-free WebP and a 480 px thumbnail, keeping only the date and town", async () => {
    const input = await syntheticJpegWithExifDates({
      dateTimeOriginal: "2025:07:12 14:03:22",
      gps: TARTU_TOWN_HALL,
      width: 1600,
      height: 1200
    });
    const value = await processed(input);
    expect(value.takenLocal).toBe("2025-07-12T14:03:22");
    expect(value.place).toEqual({ name: "Tartu", countryCode: "EE" });
    expect(Object.keys(value).sort()).toEqual([
      "full",
      "place",
      "sha256",
      "takenLocal",
      "thumbnail"
    ]);
    expect(value.full).toMatchObject({ width: 1600, height: 1200 });
    expect(value.thumbnail).toMatchObject({ width: 480, height: 360 });
    for (const file of [value.full, value.thumbnail]) {
      expect(await imageMetadataPresence(file.bytes)).toEqual({
        format: "webp",
        exif: false,
        xmp: false,
        icc: false,
        iptc: false
      });
      expect(Buffer.from(file.bytes).includes(SYNTHETIC_EXIF_MARKER)).toBe(false);
      expect(await imageSize(file.bytes)).toMatchObject({ width: file.width, height: file.height });
    }
    expect(value.sha256).toBe(createHash("sha256").update(value.full.bytes).digest("hex"));
    expect(value.thumbnail.bytes.length).toBeLessThan(value.full.bytes.length);
  });

  it("stores a photo without a place when the place list cannot be read", async () => {
    const failing = new SharpGalleryProcessor({
      now: () => NOW,
      places: async () => {
        throw new Error("unreadable list");
      }
    });
    const result = await failing.process(
      await syntheticJpegWithExifDates({ gps: TARTU_TOWN_HALL })
    );
    expect(result).toMatchObject({ ok: true, value: { place: null } });
  });

  it("applies the EXIF orientation before sizing", async () => {
    // Orientation 6 (rotate 90°): a 640×480 sensor image is a 480×640 portrait.
    const value = await processed(
      await syntheticJpegWithExifDates({ width: 640, height: 480, orientation: 6 })
    );
    expect(value.full).toMatchObject({ width: 480, height: 640 });
    expect(value.thumbnail).toMatchObject({ width: 360, height: 480 });
  });

  it("caps the long edge at 2560 px and never upscales", async () => {
    const wide = await processed(await syntheticPng(3000, 1000));
    expect(wide.full).toMatchObject({ width: 2560, height: 853 });
    expect(wide.thumbnail).toMatchObject({ width: 480, height: 160 });
    expect(wide.takenLocal).toBeNull();
    const small = await processed(await syntheticWebp(120, 90));
    expect(small.full).toMatchObject({ width: 120, height: 90 });
    expect(small.thumbnail).toMatchObject({ width: 120, height: 90 });
  });

  it("drops an embedded ICC profile", async () => {
    const value = await processed(await syntheticPngWithIcc());
    expect((await imageMetadataPresence(value.full.bytes)).icc).toBe(false);
  });

  it("refuses HEIC with its own code and everything else, PDFs included, as unsupported", async () => {
    expect(await processor.process(syntheticHeicHeader())).toEqual({
      ok: false,
      error: "heic_unsupported"
    });
    expect(await processor.process(syntheticPdf())).toEqual({
      ok: false,
      error: "unsupported_type"
    });
    expect(await processor.process(fakePdfHeader())).toEqual({
      ok: false,
      error: "unsupported_type"
    });
    expect(await processor.process(new TextEncoder().encode("<svg></svg>"))).toEqual({
      ok: false,
      error: "unsupported_type"
    });
    expect(await processor.process(new Uint8Array(0))).toEqual({ ok: false, error: "empty_file" });
  });

  it("refuses a truncated image and one past the pixel limit", async () => {
    const jpeg = await syntheticJpegWithExifDates({});
    expect(await processor.process(jpeg.subarray(0, 64))).toEqual({
      ok: false,
      error: "invalid_image"
    });
    const limited = new SharpGalleryProcessor({ maxInputPixels: 100 * 100, now: () => NOW });
    expect(await limited.process(await syntheticPng(101, 100))).toEqual({
      ok: false,
      error: "image_dimensions_too_large"
    });
  });
});
