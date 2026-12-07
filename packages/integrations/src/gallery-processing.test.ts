import { createHash } from "node:crypto";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { SharpGalleryProcessor, readCaptureTime } from "./gallery-processing";
import {
  SYNTHETIC_EXIF_MARKER,
  fakePdfHeader,
  imageMetadataPresence,
  imageSize,
  syntheticHeicHeader,
  syntheticJpegWithExifDates,
  syntheticPdf,
  syntheticPng,
  syntheticPngWithIcc,
  syntheticWebp
} from "./synthetic-files";

const NOW = new Date("2026-12-07T12:00:00Z");
const processor = new SharpGalleryProcessor({ now: () => NOW });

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

describe("SharpGalleryProcessor", () => {
  it("encodes a JPEG as a metadata-free WebP and a 480 px thumbnail, keeping only the date", async () => {
    const input = await syntheticJpegWithExifDates({
      dateTimeOriginal: "2025:07:12 14:03:22",
      width: 1600,
      height: 1200
    });
    const value = await processed(input);
    expect(value.takenLocal).toBe("2025-07-12T14:03:22");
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
