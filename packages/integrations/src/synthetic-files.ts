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

// ---------------------------------------------------------------------------------------------
// Milestone 10a: a synthetic BMW CarData archive (format as described in BMW_INTEGRATION.md).
// Every value is invented: the VIN is not a real vehicle's, the option list mixes catalogue codes
// with invented ones, and the excluded sections carry made-up markers so tests can prove that
// nothing outside the basic data and the image leaves the parser.

/** A syntactically plausible but invented VIN used only in tests. */
export const SYNTHETIC_ARCHIVE_VIN = "WBSYNTH0000000001";
/** Markers inside the excluded sections; they must never appear in a parse result. */
export const SYNTHETIC_EXCLUDED_MARKERS = [
  "59.4370001",
  "24.7535002",
  "SYNTHETIC-FAULT-CODE-4711",
  "Synthetic Service Partner Ltd",
  "SYNTHETIC-CONTRACT-0815"
] as const;

/**
 * A PNG with real transparency: a transparent canvas with an opaque blue block in the middle.
 * The top-left pixel is fully transparent.
 */
export async function syntheticTransparentPng(
  width = 200,
  height = 120,
  colour: { r: number; g: number; b: number } = { r: 20, g: 90, b: 200 }
): Promise<Uint8Array> {
  const block = await sharp({
    create: {
      width: Math.max(1, Math.floor(width / 2)),
      height: Math.max(1, Math.floor(height / 2)),
      channels: 4,
      background: { ...colour, alpha: 1 }
    }
  })
    .png()
    .toBuffer();
  return toBytes(
    await sharp({
      create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
    })
      .composite([{ input: block, gravity: "centre" }])
      .png()
      .toBuffer()
  );
}

/** The synthetic basic values (BMW's names) of the default archive. */
export const SYNTHETIC_ARCHIVE_BASIC_VALUES: ReadonlyArray<readonly [string, string]> = [
  ["Activation status of the installed SIM card", "ACTIVE"],
  ["Brand", "BMW"],
  ["Development series", "F87"],
  ["Series", "2"],
  ["Model name", "M2 Competition"],
  ["Model key", "2U71"],
  ["Body type", "Coupe"],
  ["Number of doors", "2"],
  ["Navigation system", "True"],
  ["Headunit", "NBTEVO"],
  ["Sun roof", "False"],
  ["Country code", "EE"],
  ["Steering", "LL"],
  ["Engine", "S55"],
  ["Drive train", "CONV"],
  ["Propulsion type", "BE"],
  ["Colour description", "LONG BEACH BLUE METALLIC"],
  ["Colour code raw", "C16"],
  ["Construction date", "2020-03-13T00:00:00.000+0000"],
  // Catalogue codes mixed with invented ones (ZZ01, ZZ02).
  ["List of optional equipment", "01CA,02MK,0712,08KA,0760,ZZ01,0674,ZZ02"]
];

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export type SyntheticArchiveOptions = {
  vin?: string;
  basicValues?: ReadonlyArray<readonly [string, string]>;
  /** PNG bytes, `null` for no `<vehicleImage>`, or raw text (for invalid base64). */
  image?: Uint8Array | null | { rawText: string };
  /** Include the excluded telemetry, contract and partner sections (default true). */
  excludedSections?: boolean;
  root?: string;
  withBasicData?: boolean;
  /** Raw text inserted after the XML declaration (for DOCTYPE/ENTITY tests). */
  prolog?: string;
};

/** Builds a synthetic archive XML document. */
export async function syntheticCarDataArchive(
  options: SyntheticArchiveOptions = {}
): Promise<Uint8Array> {
  const vin = options.vin ?? SYNTHETIC_ARCHIVE_VIN;
  const root = options.root ?? "customerArchiveContent";
  const image = options.image === undefined ? await syntheticTransparentPng() : options.image;
  const values = (options.basicValues ?? SYNTHETIC_ARCHIVE_BASIC_VALUES)
    .map(
      ([name, value]) =>
        `    <telematicValue><name>${escapeXml(name)}</name><value>${escapeXml(value)}</value></telematicValue>`
    )
    .join("\n");
  const imageXml =
    image === null
      ? ""
      : "rawText" in image
        ? `  <vehicleImage>${image.rawText}</vehicleImage>\n`
        : `  <vehicleImage>\n${(
            Buffer.from(image)
              .toString("base64")
              .match(/.{1,76}/g) ?? []
          ).join("\n")}\n  </vehicleImage>\n`;
  const excluded =
    options.excludedSections === false
      ? ""
      : [
          "  <casaContractDetailsDataList><contract><id>SYNTHETIC-CONTRACT-0815</id><partner>Synthetic Service Partner Ltd</partner></contract></casaContractDetailsDataList>",
          '  <telematicValueList dataCategory="VEHICLE_STATUS">',
          "    <telematicValue><name>Latitude</name><value>59.4370001</value></telematicValue>",
          "    <telematicValue><name>Longitude</name><value>24.7535002</value></telematicValue>",
          "  </telematicValueList>",
          '  <telematicValueList dataCategory="EVENTS">',
          "    <telematicValue><name>Fault memory</name><value>SYNTHETIC-FAULT-CODE-4711</value></telematicValue>",
          "  </telematicValueList>",
          "  <logoURL>https://example.invalid/logo.png</logoURL>",
          "  <telematicCatalogName>Synthetic catalogue</telematicCatalogName>",
          ""
        ].join("\n");
  const basic =
    options.withBasicData === false
      ? ""
      : `  <basicVehicleData dataCategory="BASIC_DATA">\n${values}\n  </basicVehicleData>\n`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${options.prolog ?? ""}<${root} keyListFileName="BMW-CarData-KeyList_${escapeXml(vin)}_07-12-2026.xml" lang="EN" vin="${escapeXml(vin)}" requestDate="07-12-2026" unitOfLength="km">\n${basic}${excluded}${imageXml}</${root}>\n`;
  return new TextEncoder().encode(xml);
}

/** Test helper: the alpha of the top-left pixel and of the centre pixel, and the format. */
export async function imageAlphaSamples(
  bytes: Uint8Array
): Promise<{ format: string | undefined; corner: number; centre: number }> {
  const format = (await sharp(bytes).metadata()).format;
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const alphaAt = (x: number, y: number) => data[(y * info.width + x) * info.channels + 3] ?? -1;
  return {
    format,
    corner: alphaAt(0, 0),
    centre: alphaAt(Math.floor(info.width / 2), Math.floor(info.height / 2))
  };
}
