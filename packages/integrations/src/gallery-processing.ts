import { createHash } from "node:crypto";

import {
  GALLERY_THUMBNAIL_LONG_EDGE,
  GALLERY_THUMBNAIL_QUALITY,
  IMAGE_MAX_INPUT_PIXELS,
  IMAGE_MAX_LONG_EDGE,
  captureTimeFromExif,
  detectFileType,
  exifGpsPosition,
  type GalleryImageProcessorPort,
  type GalleryPlace,
  type GalleryRejectionCode,
  type PlaceIndex,
  type ProcessedGalleryPhoto
} from "@mboard/domain";
import exifReader from "exif-reader";
import sharp from "sharp";

import { sharedPlaceIndex } from "./place-list";

// Never keep decoded user images in sharp's operation cache.
sharp.cache(false);

const SHARP_FORMAT = { jpeg: "jpeg", png: "png", webp: "webp" } as const;
const FULL_QUALITY = 82;

type ParsedExif = ReturnType<typeof exifReader>;

function parseExif(exif: Uint8Array | undefined): ParsedExif | null {
  if (!exif || exif.length === 0) return null;
  try {
    return exifReader(Buffer.from(exif.buffer, exif.byteOffset, exif.byteLength));
  } catch {
    return null;
  }
}

function captureTimeOf(parsed: ParsedExif | null, now: Date): string | null {
  if (!parsed) return null;
  return captureTimeFromExif(
    {
      dateTimeOriginal: parsed.Photo?.DateTimeOriginal,
      dateTimeDigitized: parsed.Photo?.DateTimeDigitized
    },
    now
  );
}

/**
 * The capture time from a photo's raw EXIF block: `DateTimeOriginal`, else `DateTimeDigitized`,
 * plausibility-checked. The block is parsed in memory only; the file's `DateTime`, the camera and
 * every other field are ignored and never stored or logged. Malformed EXIF gives `null`.
 */
export function readCaptureTime(exif: Uint8Array | undefined, now: Date): string | null {
  return captureTimeOf(parseExif(exif), now);
}

/**
 * What the gallery keeps from a photo's raw EXIF block: the capture time and the town it was taken
 * in. Of the GPS block only `GPSLatitude`/`GPSLatitudeRef`/`GPSLongitude`/`GPSLongitudeRef` are
 * read, in memory, to find the nearest place within 30 km; the coordinates never leave this
 * function (they are not returned, stored, logged or put into an error). The place list is asked
 * for only when the photo has a usable position. Any failure gives no place and never fails the
 * upload.
 */
export async function readPhotoDetails(
  exif: Uint8Array | undefined,
  now: Date,
  places: () => Promise<PlaceIndex | null>
): Promise<{ takenLocal: string | null; place: GalleryPlace | null }> {
  const parsed = parseExif(exif);
  const takenLocal = captureTimeOf(parsed, now);
  let place: GalleryPlace | null = null;
  const gps = parsed?.GPSInfo;
  if (gps) {
    try {
      const position = exifGpsPosition({
        latitude: gps.GPSLatitude,
        latitudeRef: gps.GPSLatitudeRef,
        longitude: gps.GPSLongitude,
        longitudeRef: gps.GPSLongitudeRef
      });
      // Load the list only for a photo whose position can be used at all.
      if (position) {
        const index = await places();
        place = index ? index.nearest(position) : null;
      }
    } catch {
      place = null;
    }
  }
  return { takenLocal, place };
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
  /** The place index for naming where a photo was taken (tests pass a tiny list). */
  places: () => Promise<PlaceIndex | null>;
};

/**
 * Milestone 10b gallery processing. The type comes from magic bytes only: JPEG, PNG and WebP are
 * accepted; HEIC/HEIF (by its `ftyp` brand) and everything else, PDFs included, are refused. The
 * image is decoded once under the pixel limit, EXIF-oriented, converted to 8-bit sRGB and capped
 * at 2560 px; from those pixels a full WebP (quality 82) and a 480 px thumbnail WebP (quality 75)
 * are encoded, neither upscaled, both without any metadata. The original is never kept. Of the
 * EXIF block only the capture time and the nearest town to the GPS position are kept.
 */
export class SharpGalleryProcessor implements GalleryImageProcessorPort {
  private readonly options: GalleryProcessingOptions;

  constructor(options: Partial<GalleryProcessingOptions> = {}) {
    this.options = {
      maxInputPixels: options.maxInputPixels ?? IMAGE_MAX_INPUT_PIXELS,
      maxLongEdge: options.maxLongEdge ?? IMAGE_MAX_LONG_EDGE,
      thumbnailLongEdge: options.thumbnailLongEdge ?? GALLERY_THUMBNAIL_LONG_EDGE,
      now: options.now ?? (() => new Date()),
      places: options.places ?? sharedPlaceIndex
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
      const { takenLocal, place } = await readPhotoDetails(
        metadata.exif,
        this.options.now(),
        this.options.places
      );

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
          takenLocal,
          place
        }
      };
    } catch (error) {
      if (error instanceof Error && /pixel limit/i.test(error.message))
        return rejection("image_dimensions_too_large");
      return rejection("invalid_image");
    }
  }
}
