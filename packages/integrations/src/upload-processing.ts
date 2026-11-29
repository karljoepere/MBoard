import { createHash } from "node:crypto";

import {
  IMAGE_MAX_INPUT_PIXELS,
  IMAGE_MAX_LONG_EDGE,
  detectFileType,
  hasPdfStructure,
  sanitizeDisplayName,
  type DetectedFileType,
  type ProcessedUpload,
  type UploadProcessorPort,
  type UploadRejectionCode
} from "@mboard/domain";
import sharp from "sharp";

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

export type UploadProcessingOptions = { maxInputPixels: number; maxLongEdge: number };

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
    originalName: string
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
      const output = await image
        .rotate()
        .resize({
          width: this.options.maxLongEdge,
          height: this.options.maxLongEdge,
          fit: "inside",
          withoutEnlargement: true
        })
        .webp({ quality: 82 })
        .toBuffer();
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
