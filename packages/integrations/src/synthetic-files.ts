/**
 * Test-only synthetic files for attachment tests (unit, PostgreSQL integration and Playwright).
 * Everything is generated in code: no real invoices, photos or owner data. Never imported by
 * production code.
 */
import sharp from "sharp";

/** A minimal, structurally valid one-page PDF. `padding` bytes grow it to a target size. */
export function syntheticPdf(label = "Synthetic test document", padding = 0): Uint8Array {
  const body = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj",
    `% ${label.replace(/[^A-Za-z0-9 ._-]/g, "")}`,
    padding > 0 ? `% ${"0".repeat(padding)}` : "",
    "trailer << /Root 1 0 R >>",
    "%%EOF",
    ""
  ].join("\n");
  return new TextEncoder().encode(body);
}

/** A marker embedded in synthetic EXIF so tests can prove it is stripped. */
export const SYNTHETIC_EXIF_MARKER = "MBOARD-SYNTHETIC-EXIF-MARKER";

function toBytes(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/**
 * A JPEG with synthetic EXIF (including a GPS IFD and the marker) and an EXIF orientation.
 * Orientation 6 means the stored pixels must be rotated 90° clockwise for display.
 */
export async function syntheticJpegWithGps(
  options: { width?: number; height?: number; orientation?: number } = {}
): Promise<Uint8Array> {
  const { width = 200, height = 100, orientation = 6 } = options;
  return toBytes(
    await sharp({
      create: { width, height, channels: 3, background: { r: 180, g: 30, b: 30 } }
    })
      .jpeg({ quality: 80 })
      .withExif({
        IFD0: { ImageDescription: SYNTHETIC_EXIF_MARKER, Copyright: "Synthetic" },
        IFD3: {
          GPSLatitudeRef: "N",
          GPSLatitude: "10/1 20/1 30/1",
          GPSLongitudeRef: "E",
          GPSLongitude: "40/1 50/1 0/1"
        }
      })
      .withMetadata({ orientation })
      .toBuffer()
  );
}

export async function syntheticPng(width: number, height: number): Promise<Uint8Array> {
  return toBytes(
    await sharp({
      create: { width, height, channels: 4, background: { r: 20, g: 90, b: 160, alpha: 1 } }
    })
      .png()
      .toBuffer()
  );
}

export async function syntheticWebp(width: number, height: number): Promise<Uint8Array> {
  return toBytes(
    await sharp({ create: { width, height, channels: 3, background: { r: 20, g: 160, b: 90 } } })
      .webp()
      .toBuffer()
  );
}

/** A PNG carrying an embedded (non-sRGB) ICC profile. */
export async function syntheticPngWithIcc(): Promise<Uint8Array> {
  return toBytes(
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#336699" } })
      .withIccProfile("p3")
      .png()
      .toBuffer()
  );
}

/** The leading bytes of an HEIC file ("ftyp" box with the heic brand). */
export function syntheticHeicHeader(): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes.set([0x00, 0x00, 0x00, 0x18], 0);
  bytes.set(new TextEncoder().encode("ftypheic"), 4);
  bytes.set(new TextEncoder().encode("mif1heic"), 16);
  return bytes;
}

export const SYNTHETIC_SVG = new TextEncoder().encode(
  '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>'
);

/** A synthetic Windows-executable header ("MZ"), e.g. renamed to `.pdf` by an attacker. */
export function syntheticExecutable(): Uint8Array {
  const bytes = new Uint8Array(256);
  bytes.set([0x4d, 0x5a, 0x90, 0x00], 0);
  return bytes;
}

/** Starts with "%PDF-" but is not a PDF (no version, no trailer). */
export function fakePdfHeader(): Uint8Array {
  const bytes = new Uint8Array(512);
  bytes.set(new TextEncoder().encode("%PDF-"), 0);
  bytes.set([0x4d, 0x5a], 5);
  return bytes;
}

export function syntheticZip(): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes.set([0x50, 0x4b, 0x03, 0x04], 0);
  return bytes;
}
