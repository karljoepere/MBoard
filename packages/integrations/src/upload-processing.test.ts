import { createHash } from "node:crypto";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { SharpUploadProcessor } from "./upload-processing";
import {
  SYNTHETIC_EXIF_MARKER,
  SYNTHETIC_SVG,
  fakePdfHeader,
  syntheticExecutable,
  syntheticHeicHeader,
  syntheticJpegWithGps,
  syntheticPdf,
  syntheticPng,
  syntheticPngWithIcc,
  syntheticTransparentPng,
  syntheticWebp,
  syntheticZip
} from "./synthetic-files";

const processor = new SharpUploadProcessor();

function contains(haystack: Uint8Array, needle: string | readonly number[]): boolean {
  return Buffer.from(haystack).includes(
    typeof needle === "string" ? Buffer.from(needle) : Buffer.from([...needle])
  );
}

async function processed(bytes: Uint8Array, name = "upload") {
  const result = await processor.process(bytes, name);
  if (!result.ok) throw new Error(`Unexpected rejection ${result.error}`);
  return result.value;
}

describe("image processing", () => {
  it("strips EXIF including GPS, applies the orientation and outputs WebP", async () => {
    const input = await syntheticJpegWithGps({ width: 200, height: 100, orientation: 6 });
    const inputMetadata = await sharp(input).metadata();
    // The synthetic input really carries EXIF with a GPS IFD pointer (tag 0x8825) and marker.
    expect(inputMetadata.exif).toBeDefined();
    const exif = inputMetadata.exif as Uint8Array;
    expect(contains(exif, [0x88, 0x25]) || contains(exif, [0x25, 0x88])).toBe(true);
    expect(contains(input, SYNTHETIC_EXIF_MARKER)).toBe(true);
    expect(inputMetadata.orientation).toBe(6);

    const output = await processed(input, "IMG_0001.JPG");
    const metadata = await sharp(output.bytes).metadata();
    expect(metadata.format).toBe("webp");
    expect(output).toMatchObject({
      kind: "image",
      mediaType: "image/webp",
      displayName: "IMG_0001.webp"
    });
    // Orientation 6 rotated the 200×100 stored pixels into a 100×200 upright image.
    expect([metadata.width, metadata.height]).toEqual([100, 200]);
    expect(metadata.orientation).toBeUndefined();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(metadata.iptc).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(contains(output.bytes, SYNTHETIC_EXIF_MARKER)).toBe(false);
    expect(contains(output.bytes, "Exif")).toBe(false);
    expect(contains(output.bytes, "GPS")).toBe(false);
    expect(output.sha256).toBe(createHash("sha256").update(output.bytes).digest("hex"));
  });

  it("drops an embedded ICC profile", async () => {
    const input = await syntheticPngWithIcc();
    expect((await sharp(input).metadata()).icc).toBeDefined();
    const output = await processed(input);
    expect((await sharp(output.bytes).metadata()).icc).toBeUndefined();
    expect(contains(output.bytes, "ICCP")).toBe(false);
  });

  it("caps the long edge at 2560 px and never upscales a small image", async () => {
    const wide = await processed(await syntheticPng(4000, 1000));
    const wideMetadata = await sharp(wide.bytes).metadata();
    expect([wideMetadata.width, wideMetadata.height]).toEqual([2560, 640]);
    const tall = await processed(await syntheticWebp(900, 3000));
    const tallMetadata = await sharp(tall.bytes).metadata();
    expect([tallMetadata.width, tallMetadata.height]).toEqual([768, 2560]);
    const small = await processed(await syntheticPng(300, 200));
    const smallMetadata = await sharp(small.bytes).metadata();
    expect([smallMetadata.width, smallMetadata.height]).toEqual([300, 200]);
  });

  it("keeps transparency: a transparent PNG stays transparent in the stored WebP (M10a)", async () => {
    const input = await syntheticTransparentPng(200, 120);
    const output = await processed(input, "BMW vehicle image.png");
    expect(output.mediaType).toBe("image/webp");
    const { data, info } = await sharp(output.bytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    const alphaAt = (x: number, y: number) => data[(y * info.width + x) * info.channels + 3];
    // The corner is transparent, the centre block opaque: the image was not flattened.
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(Math.floor(info.width / 2), Math.floor(info.height / 2))).toBe(255);
    expect((await sharp(output.bytes).metadata()).hasAlpha).toBe(true);
  });

  it("rejects an image above the pixel limit before decoding it", async () => {
    const limited = new SharpUploadProcessor({ maxInputPixels: 10_000, maxLongEdge: 2560 });
    expect(await limited.process(await syntheticPng(101, 100), "big.png")).toEqual({
      ok: false,
      error: "image_dimensions_too_large"
    });
    expect((await limited.process(await syntheticPng(100, 100), "ok.png")).ok).toBe(true);
  });

  it("rejects a file whose image signature is followed by garbage", async () => {
    const corrupt = new Uint8Array(2048);
    corrupt.set([0xff, 0xd8, 0xff, 0xe0], 0);
    expect(await processor.process(corrupt, "broken.jpg")).toEqual({
      ok: false,
      error: "invalid_image"
    });
  });
});

describe("PDF and rejected types", () => {
  it("stores a structurally valid PDF unchanged", async () => {
    const pdf = syntheticPdf();
    const output = await processed(pdf, "Synthetic invoice.PDF");
    expect(output).toMatchObject({
      kind: "document",
      mediaType: "application/pdf",
      displayName: "Synthetic invoice.pdf"
    });
    expect(Buffer.from(output.bytes).equals(Buffer.from(pdf))).toBe(true);
    expect(output.sha256).toBe(createHash("sha256").update(pdf).digest("hex"));
  });

  it("rejects HEIC with its own reason, SVG, executables, archives and fake PDFs", async () => {
    expect(await processor.process(syntheticHeicHeader(), "IMG_0002.HEIC")).toEqual({
      ok: false,
      error: "heic_not_supported"
    });
    // HEIC renamed to .jpg is still HEIC.
    expect(await processor.process(syntheticHeicHeader(), "IMG_0002.jpg")).toEqual({
      ok: false,
      error: "heic_not_supported"
    });
    expect(await processor.process(SYNTHETIC_SVG, "logo.png")).toEqual({
      ok: false,
      error: "unsupported_file_type"
    });
    // An executable renamed to .pdf is rejected by its magic bytes.
    expect(await processor.process(syntheticExecutable(), "invoice.pdf")).toEqual({
      ok: false,
      error: "unsupported_file_type"
    });
    expect(await processor.process(syntheticZip(), "invoice.pdf")).toEqual({
      ok: false,
      error: "unsupported_file_type"
    });
    // A PDF header on a non-PDF.
    expect(await processor.process(fakePdfHeader(), "invoice.pdf")).toEqual({
      ok: false,
      error: "invalid_pdf"
    });
    expect(await processor.process(new Uint8Array(), "empty.pdf")).toEqual({
      ok: false,
      error: "empty_file"
    });
  });
});
