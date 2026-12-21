import { correction, generate, type Bitmap2D } from "lean-qr";

/**
 * Milestone 12b (ADR-027): the setup QR code, made in the browser with `lean-qr` (no request to
 * any service) and drawn as one inline SVG path, so the page's content security policy stays as
 * it is. Medium error correction (15 %) keeps the code small enough for a phone camera.
 */
export function qrBitmap(text: string): Bitmap2D {
  return generate(text, { minCorrectionLevel: correction.M });
}

/** The quiet zone every QR code needs around it, in modules. */
export const QR_QUIET_ZONE = 4;

/**
 * An SVG path with one 1 × 1 square per dark module, joined into horizontal runs, offset by the
 * quiet zone. With `QR_QUIET_ZONE` the view box is `size + 2 × QR_QUIET_ZONE` wide.
 */
export function qrPath(bitmap: Pick<Bitmap2D, "size" | "get">): string {
  const parts: string[] = [];
  for (let y = 0; y < bitmap.size; y += 1) {
    let x = 0;
    while (x < bitmap.size) {
      if (!bitmap.get(x, y)) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < bitmap.size && bitmap.get(x, y)) x += 1;
      parts.push(`M${start + QR_QUIET_ZONE} ${y + QR_QUIET_ZONE}h${x - start}v1h-${x - start}z`);
    }
  }
  return parts.join("");
}
