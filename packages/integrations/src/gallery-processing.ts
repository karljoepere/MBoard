import { createHash } from "node:crypto";

import {
  GALLERY_THUMBNAIL_LONG_EDGE,
  GALLERY_THUMBNAIL_QUALITY,
  IMAGE_MAX_INPUT_PIXELS,
  IMAGE_MAX_LONG_EDGE,
  captureTimeFromExif,
  detectFileType,
  type GalleryImageProcessorPort,
  type GalleryRejectionCode,
  type ProcessedGalleryPhoto
} from "@mboard/domain";
import exifReader from "exif-reader";
import sharp from "sharp";

// Never keep decoded user images in sharp's operation cache.
sharp.cache(false);

const SHARP_FORMAT = { jpeg: "jpeg", png: "png", webp: "webp" } as const;
const FULL_QUALITY = 82;

/**
 * The capture time from a photo's raw EXIF block: `DateTimeOriginal`, else `DateTimeDigitized`,
 * plausibility-checked. The block is parsed in memory only; every other field (GPS, camera,
 * the file's `DateTime`) is ignored and never stored or logged. Malformed EXIF gives `null`.
 */
export function readCaptureTime(exif: Uint8Array | undefined, now: Date): string | null {
  if (!exif || exif.length === 0) return null;
  try {
    const parsed = exifReader(Buffer.from(exif.buffer, exif.byteOffset, exif.byteLength));
    return captureTimeFromExif(
      {
        dateTimeOriginal: parsed.Photo?.DateTimeOriginal,
        dateTimeDigitized: parsed.Photo?.DateTimeDigitized
      },
      now
    );
  } catch {
    return null;
  }
}

function rejection(error: GalleryRejectionCode): { ok: false; error: GalleryRejectionCode } {
  return { ok: false, error };
}

function bytesOf(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

export type GalleryProcessingOptions = {
  maxInputPixels: number;
  maxLongEdge: number;
  thumbnailLongEdge: number;
  /** "Now" for the capture-time plausibility check (tests pass a fixed clock). */
  now: () => Date;
};

/**
 * Milestone 10b gallery processing. The type comes from magic bytes only: JPEG, PNG and WebP are
 * accepted; HEIC/HEIF (by its `ftyp` brand) and everything else, PDFs included, are refused. The
 * image is decoded once under the pixel limit, EXIF-oriented, converted to 8-bit sRGB and capped
 * at 2560 px; from those pixels a full WebP (quality 82) and a 480 px thumbnail WebP (quality 75)
 * are encoded, neither upscaled, both without any metadata. The original is never kept.
 */
export class SharpGalleryProcessor implements GalleryImageProcessorPort {
  private readonly options: GalleryProcessingOptions;

  constructor(options: Partial<GalleryProcessingOptions> = {}) {
    this.options = {
      maxInputPixels: options.maxInputPixels ?? IMAGE_MAX_INPUT_PIXELS,
      maxLongEdge: options.maxLongEdge ?? IMAGE_MAX_LONG_EDGE,
      thumbnailLongEdge: options.thumbnailLongEdge ?? GALLERY_THUMBNAIL_LONG_EDGE,
      now: options.now ?? (() => new Date())
    };
  }

  async process(
    bytes: Uint8Array
  ): Promise<
    { ok: true; value: ProcessedGalleryPhoto } | { ok: false; error: GalleryRejectionCode }
  > {
    const detected = detectFileType(bytes);
    if (!detected.accepted) {
      if (detected.reason === "empty") return rejection("empty_file");
      if (detected.reason === "heic") return rejection("heic_unsupported");
      return rejection("unsupported_type");
    }
    if (detected.type === "pdf") return rejection("unsupported_type");
    try {
      const image = sharp(bytes, {
        limitInputPixels: this.options.maxInputPixels,
        failOn: "error",
        animated: false
      });
      const metadata = await image.metadata();
      // The decoder must agree with the magic bytes (sharp can also decode SVG, HEIF, TIFF…).
      if (metadata.format !== SHARP_FORMAT[detected.type]) return rejection("invalid_image");
      if (!metadata.width || !metadata.height) return rejection("invalid_image");
      if (metadata.width * metadata.height > this.options.maxInputPixels)
        return rejection("image_dimensions_too_large");
      const takenLocal = readCaptureTime(metadata.exif, this.options.now());

      // Decode once: oriented, 8-bit sRGB, long edge capped (never upscaled).
      const decoded = await image
        .rotate()
        .resize({
          width: this.options.maxLongEdge,
          height: this.options.maxLongEdge,
          fit: "inside",
          withoutEnlargement: true
        })
        .toColourspace("srgb")
        .raw({ depth: "uchar" })
        .toBuffer({ resolveWithObject: true });
      const raw = { width: decoded.info.width, height: decoded.info.height };
      const pixels = () =>
        sharp(decoded.data, { raw: { ...raw, channels: decoded.info.channels } });

      const full = await pixels().webp({ quality: FULL_QUALITY }).toBuffer({
        resolveWithObject: true
      });
      const thumbnail = await pixels()
        .resize({
          width: this.options.thumbnailLongEdge,
          height: this.options.thumbnailLongEdge,
          fit: "inside",
          withoutEnlargement: true
        })
        .webp({ quality: GALLERY_THUMBNAIL_QUALITY })
        .toBuffer({ resolveWithObject: true });
      const fullBytes = bytesOf(full.data);
      return {
        ok: true,
        value: {
          full: { bytes: fullBytes, width: full.info.width, height: full.info.height },
          thumbnail: {
            bytes: bytesOf(thumbnail.data),
            width: thumbnail.info.width,
            height: thumbnail.info.height
          },
          sha256: createHash("sha256").update(fullBytes).digest("hex"),
          takenLocal
        }
      };
    } catch (error) {
      if (error instanceof Error && /pixel limit/i.test(error.message))
        return rejection("image_dimensions_too_large");
      return rejection("invalid_image");
    }
  }
}
