import { createHash } from "node:crypto";

import {
  IMAGE_MAX_INPUT_PIXELS,
  IMAGE_MAX_LONG_EDGE,
  detectFileType,
  hasPdfStructure,
  sanitizeDisplayName,
  type DetectedFileType,
  type ProcessUploadOptions,
  type ProcessedUpload,
  type UploadProcessorPort,
  type UploadRejectionCode
} from "@mboard/domain";
import sharp, { type Sharp } from "sharp";

// Never keep decoded user images in sharp's operation cache.
sharp.cache(false);

type Rejection = { ok: false; error: UploadRejectionCode };

function rejection(reason: Extract<DetectedFileType, { accepted: false }>["reason"]): Rejection {
  if (reason === "empty") return { ok: false, error: "empty_file" };
  if (reason === "heic") return { ok: false, error: "heic_not_supported" };
  return { ok: false, error: "unsupported_file_type" };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const SHARP_FORMAT = { jpeg: "jpeg", png: "png", webp: "webp" } as const;

const WEBP_QUALITY = 82;

export type UploadProcessingOptions = { maxInputPixels: number; maxLongEdge: number };

/** The transparent border kept around the trimmed content (M10a follow-up). */
export const TRIM_PADDING_PX = 1;

export type PixelBox = { left: number; top: number; width: number; height: number };

/**
 * The bounding box of every pixel that is not fully transparent (alpha > 0), so faint ground
 * shadows count as content; colour is ignored. `null` when every pixel is transparent.
 * `data` is raw interleaved pixels with the alpha in the last of `channels` channels.
 */
export function nonTransparentBounds(
  data: Uint8Array,
  width: number,
  height: number,
  channels: number
): PixelBox | null {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * channels + channels - 1;
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * channels] === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return null;
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** Whether any pixel is fully transparent; `data` as in `nonTransparentBounds`. */
export function hasTransparentPixel(data: Uint8Array, channels: number): boolean {
  for (let alpha = channels - 1; alpha < data.length; alpha += channels)
    if (data[alpha] === 0) return true;
  return false;
}

/** Grows a box by `padding` on every side, clamped to the image. */
export function padBox(box: PixelBox, padding: number, width: number, height: number): PixelBox {
  const left = Math.max(0, box.left - padding);
  const top = Math.max(0, box.top - padding);
  const right = Math.min(width, box.left + box.width + padding);
  const bottom = Math.min(height, box.top + box.height + padding);
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Server-side upload processing. The type comes from magic bytes only. PDFs are checked
 * structurally and stored unchanged. JPEG/PNG/WebP images are decoded under a pixel limit,
 * EXIF-oriented, stripped of all metadata (EXIF, GPS, XMP, IPTC, ICC — output is sRGB) and
 * re-encoded as WebP with the long edge capped and never upscaled; the original is discarded.
 */
export class SharpUploadProcessor implements UploadProcessorPort {
  constructor(
    private readonly options: UploadProcessingOptions = {
      maxInputPixels: IMAGE_MAX_INPUT_PIXELS,
      maxLongEdge: IMAGE_MAX_LONG_EDGE
    }
  ) {}

  async process(
    bytes: Uint8Array,
    originalName: string,
    options: ProcessUploadOptions = {}
  ): Promise<{ ok: true; value: ProcessedUpload } | Rejection> {
    const detected = detectFileType(bytes);
    if (!detected.accepted) return rejection(detected.reason);
    if (detected.type === "pdf") {
      if (!hasPdfStructure(bytes)) return { ok: false, error: "invalid_pdf" };
      return {
        ok: true,
        value: {
          kind: "document",
          mediaType: "application/pdf",
          bytes,
          displayName: sanitizeDisplayName(originalName, "document"),
          sha256: sha256(bytes)
        }
      };
    }
    try {
      const image = sharp(bytes, {
        limitInputPixels: this.options.maxInputPixels,
        failOn: "error",
        sequentialRead: true,
        animated: false
      });
      const metadata = await image.metadata();
      // The decoder must agree with the magic bytes (sharp can also decode SVG, HEIF, TIFF…).
      if (metadata.format !== SHARP_FORMAT[detected.type])
        return { ok: false, error: "invalid_image" };
      if (!metadata.width || !metadata.height) return { ok: false, error: "invalid_image" };
      if (metadata.width * metadata.height > this.options.maxInputPixels)
        return { ok: false, error: "image_dimensions_too_large" };
      const resized = image.rotate().resize({
        width: this.options.maxLongEdge,
        height: this.options.maxLongEdge,
        fit: "inside",
        withoutEnlargement: true
      });
      if (options.requireTransparency && !metadata.hasAlpha)
        return { ok: false, error: "image_not_transparent" };
      const output =
        metadata.hasAlpha && (options.trimTransparentEdges || options.requireTransparency)
          ? await trimmedWebp(resized, options.requireTransparency === true)
          : await resized.webp({ quality: WEBP_QUALITY }).toBuffer();
      if (!output) return { ok: false, error: "image_not_transparent" };
      const processed = new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
      return {
        ok: true,
        value: {
          kind: "image",
          mediaType: "image/webp",
          bytes: processed,
          displayName: sanitizeDisplayName(originalName, "image"),
          sha256: sha256(processed)
        }
      };
    } catch (error) {
      if (error instanceof Error && /pixel limit/i.test(error.message))
        return { ok: false, error: "image_dimensions_too_large" };
      return { ok: false, error: "invalid_image" };
    }
  }
}

/**
 * M10a follow-up: decodes the processed pixels, crops fully transparent edges by alpha (keeping
 * a 1 px transparent border) and encodes WebP with alpha. A fully transparent image is kept
 * whole. Deterministic: the same input gives the same bytes. With `requireTransparency` an image
 * without a fully transparent pixel gives `null`: an alpha channel alone isn't a transparent
 * background (M12i).
 */
async function trimmedWebp(pipeline: Sharp, requireTransparency: boolean): Promise<Buffer | null> {
  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (requireTransparency && !hasTransparentPixel(data, info.channels)) return null;
  const raw = sharp(data, {
    raw: { width: info.width, height: info.height, channels: info.channels }
  });
  const bounds = nonTransparentBounds(data, info.width, info.height, info.channels);
  const cropped = bounds
    ? raw.extract(padBox(bounds, TRIM_PADDING_PX, info.width, info.height))
    : raw;
  return cropped.webp({ quality: WEBP_QUALITY }).toBuffer();
}
