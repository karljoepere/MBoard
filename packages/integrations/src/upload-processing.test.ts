import { createHash } from "node:crypto";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  SharpUploadProcessor,
  TRIM_PADDING_PX,
  nonTransparentBounds,
  padBox
} from "./upload-processing";
import {
  SYNTHETIC_EXIF_MARKER,
  SYNTHETIC_PADDED_LAYOUT,
  SYNTHETIC_SVG,
  fakePdfHeader,
  imageMetadataPresence,
  syntheticExecutable,
  syntheticHeicHeader,
  syntheticJpegWithGps,
  syntheticOwnCarPicture,
  syntheticPaddedContentBox,
  syntheticPaddedTransparentPng,
  syntheticPaddedVehiclePng,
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

  it("keeps a general upload's transparent margins (no trim unless asked)", async () => {
    const output = await processed(await syntheticPaddedTransparentPng(), "photo.png");
    const metadata = await sharp(output.bytes).metadata();
    expect([metadata.width, metadata.height]).toEqual([
      SYNTHETIC_PADDED_LAYOUT.width,
      SYNTHETIC_PADDED_LAYOUT.height
    ]);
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

describe("the owner's own car picture (M12i)", () => {
  const own = (bytes: Uint8Array) =>
    processor.process(bytes, "Car picture.png", {
      trimTransparentEdges: true,
      requireTransparency: true
    });

  it("accepts PNG and WebP with a transparent background, trimmed and without metadata", async () => {
    for (const format of ["png", "webp"] as const) {
      const input = await syntheticOwnCarPicture(format);
      expect((await imageMetadataPresence(input)).exif).toBe(true);
      const result = await own(input);
      if (!result.ok) throw new Error(`Unexpected rejection ${result.error}`);
      expect(result.value.mediaType).toBe("image/webp");
      expect(await imageMetadataPresence(result.value.bytes)).toEqual({
        format: "webp",
        exif: false,
        xmp: false,
        icc: false,
        iptc: false
      });
      const size = await sharp(result.value.bytes).metadata();
      expect(size.hasAlpha).toBe(true);
      expect(size.width).toBeLessThan(900);
      expect(size.height).toBeLessThan(500);
    }
  });

  it("refuses a picture without a transparent pixel, with or without an alpha channel", async () => {
    const translucent = await sharp({
      create: { width: 40, height: 30, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 0.5 } }
    })
      .png()
      .toBuffer();
    for (const bytes of [
      await syntheticPng(80, 60),
      await syntheticWebp(80, 60),
      new Uint8Array(translucent)
    ])
      expect(await own(bytes)).toEqual({ ok: false, error: "image_not_transparent" });
  });

  it("asks nothing new of other uploads", async () => {
    expect((await processor.process(await syntheticPng(80, 60), "a.png")).ok).toBe(true);
  });
});

describe("transparent edge trimming (M10a follow-up, factory vehicle image only)", () => {
  async function trimmed(bytes: Uint8Array) {
    const result = await processor.process(bytes, "BMW vehicle image.png", {
      trimTransparentEdges: true
    });
    if (!result.ok) throw new Error(`Unexpected rejection ${result.error}`);
    return result.value;
  }

  async function rgba(bytes: Uint8Array) {
    return sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  }

  it("crops to the non-transparent box plus 1 px, keeping the faint shadow and the alpha", async () => {
    const output = await trimmed(await syntheticPaddedTransparentPng());
    expect(output.mediaType).toBe("image/webp");
    const metadata = await sharp(output.bytes).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.hasAlpha).toBe(true);
    // The content box includes the shadow strip (alpha 6), which is wider than the block.
    const content = syntheticPaddedContentBox();
    expect([metadata.width, metadata.height]).toEqual([
      content.width + 2 * TRIM_PADDING_PX,
      content.height + 2 * TRIM_PADDING_PX
    ]);
    const { data, info } = await rgba(output.bytes);
    const alphaAt = (x: number, y: number) => data[(y * info.width + x) * info.channels + 3];
    // The 1 px border is transparent; the block is opaque; the faint shadow survives.
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(info.width - 1, info.height - 1)).toBe(0);
    expect(alphaAt(Math.floor(info.width / 2), Math.floor(info.height / 3))).toBe(255);
    expect(alphaAt(Math.floor(info.width / 2), info.height - 1 - TRIM_PADDING_PX)).toBeGreaterThan(
      0
    );
    expect(alphaAt(Math.floor(info.width / 2), info.height - 1 - TRIM_PADDING_PX)).toBeLessThan(40);
    // Re-measured, the content fills the output except for the 1 px border.
    expect(nonTransparentBounds(data, info.width, info.height, info.channels)).toEqual({
      left: TRIM_PADDING_PX,
      top: TRIM_PADDING_PX,
      width: content.width,
      height: content.height
    });
  });

  it("is deterministic: the same input gives the same bytes and SHA-256", async () => {
    const input = await syntheticPaddedTransparentPng();
    const first = await trimmed(input);
    const second = await trimmed(input);
    expect(Buffer.from(first.bytes).equals(Buffer.from(second.bytes))).toBe(true);
    expect(first.sha256).toBe(second.sha256);
    expect(first.sha256).toBe(createHash("sha256").update(first.bytes).digest("hex"));
  });

  it("trims a car-like image by its own content, with no fixed size", async () => {
    const output = await trimmed(await syntheticPaddedVehiclePng());
    const metadata = await sharp(output.bytes).metadata();
    // The silhouette and its shadow span about 744 × 291 px of the 1000 × 600 canvas.
    expect(metadata.width).toBeGreaterThanOrEqual(744);
    expect(metadata.width).toBeLessThanOrEqual(750);
    expect(metadata.height).toBeGreaterThanOrEqual(291);
    expect(metadata.height).toBeLessThanOrEqual(297);
  });

  it("leaves an image without transparent margins, or without alpha, uncropped", async () => {
    const opaque = await trimmed(await syntheticPng(300, 200));
    const opaqueMetadata = await sharp(opaque.bytes).metadata();
    expect([opaqueMetadata.width, opaqueMetadata.height]).toEqual([300, 200]);
    const edgeToEdge = await trimmed(
      await syntheticPaddedTransparentPng({
        width: 120,
        height: 80,
        block: { left: 0, top: 0, width: 120, height: 80 },
        shadow: { height: 0, overhang: 0, alpha: 0 }
      })
    );
    const edgeMetadata = await sharp(edgeToEdge.bytes).metadata();
    expect([edgeMetadata.width, edgeMetadata.height]).toEqual([120, 80]);
  });

  it("measures bounds by alpha only and clamps the padding to the image", () => {
    // 4 × 3 RGBA: one white pixel with alpha 0 (ignored) and one black pixel with alpha 1.
    const data = new Uint8Array(4 * 3 * 4);
    data.set([255, 255, 255, 0], (0 * 4 + 0) * 4);
    data.set([0, 0, 0, 1], (1 * 4 + 2) * 4);
    expect(nonTransparentBounds(data, 4, 3, 4)).toEqual({ left: 2, top: 1, width: 1, height: 1 });
    expect(nonTransparentBounds(new Uint8Array(4 * 3 * 4), 4, 3, 4)).toBeNull();
    expect(padBox({ left: 0, top: 1, width: 4, height: 1 }, 1, 4, 3)).toEqual({
      left: 0,
      top: 0,
      width: 4,
      height: 3
    });
  });
});
