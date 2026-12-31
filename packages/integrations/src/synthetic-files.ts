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

/** The layout of {@link syntheticPaddedTransparentPng}: canvas, opaque block and faint shadow. */
export type SyntheticPaddedLayout = {
  width: number;
  height: number;
  block: { left: number; top: number; width: number; height: number };
  /** A faint strip under the block, `overhang` px wider on each side, with this alpha. */
  shadow: { height: number; overhang: number; alpha: number };
};

export const SYNTHETIC_PADDED_LAYOUT: SyntheticPaddedLayout = {
  width: 400,
  height: 240,
  block: { left: 70, top: 60, width: 240, height: 90 },
  shadow: { height: 8, overhang: 12, alpha: 6 }
};

/** The content box of a padded layout: every pixel with alpha > 0 (block and shadow). */
export function syntheticPaddedContentBox(
  layout: SyntheticPaddedLayout = SYNTHETIC_PADDED_LAYOUT
): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const { block, shadow } = layout;
  return {
    left: block.left - shadow.overhang,
    top: block.top,
    width: block.width + 2 * shadow.overhang,
    height: block.height + shadow.height
  };
}

/**
 * M10a follow-up: a PNG with large fully transparent margins around an opaque block and a faint
 * (nearly invisible) shadow strip under it, built pixel by pixel so the content box is exact.
 */
export async function syntheticPaddedTransparentPng(
  layout: SyntheticPaddedLayout = SYNTHETIC_PADDED_LAYOUT
): Promise<Uint8Array> {
  const { width, height, block, shadow } = layout;
  const data = new Uint8Array(width * height * 4);
  const paint = (left: number, top: number, w: number, h: number, rgba: number[]) => {
    for (let y = top; y < top + h; y += 1)
      for (let x = left; x < left + w; x += 1) data.set(rgba, (y * width + x) * 4);
  };
  paint(block.left, block.top, block.width, block.height, [20, 90, 200, 255]);
  paint(
    block.left - shadow.overhang,
    block.top + block.height,
    block.width + 2 * shadow.overhang,
    shadow.height,
    [0, 0, 0, shadow.alpha]
  );
  return toBytes(
    await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer()
  );
}

/**
 * M10a follow-up (E2E review screenshots): a 1000 × 600 transparent canvas with a simple,
 * generated car silhouette (nose to the right) and a faint ground shadow, the visible content
 * spanning about x 130–874 and y 205–496, like the margins of BMW's archive image. Not BMW art.
 */
export async function syntheticPaddedVehiclePng(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="600" viewBox="0 0 1000 600">
  <ellipse cx="502" cy="478" rx="372" ry="18" fill="#000" fill-opacity="0.14"/>
  <path d="M150 440 L150 360 Q160 318 230 308 L330 300 L410 216 Q420 205 440 205 L610 205 Q640 205 660 222 L740 296 L820 312 Q850 320 852 356 L852 440 Z" fill="#2a5fb8"/>
  <path d="M352 300 L420 226 L520 226 L520 300 Z M540 226 L615 226 Q632 226 646 240 L700 300 L540 300 Z" fill="#9fc0ea" fill-opacity="0.85"/>
  <rect x="826" y="336" width="24" height="14" rx="4" fill="#f2f6ff"/>
  <rect x="152" y="340" width="18" height="12" rx="4" fill="#c0392b"/>
  <circle cx="290" cy="440" r="48" fill="#15181d"/>
  <circle cx="290" cy="440" r="26" fill="#8d96a3"/>
  <circle cx="712" cy="440" r="48" fill="#15181d"/>
  <circle cx="712" cy="440" r="26" fill="#8d96a3"/>
</svg>`;
  return toBytes(await sharp(Buffer.from(svg)).png().toBuffer());
}

/**
 * An owner's own car picture (M12i): a generated silhouette with the nose pointing left on a
 * transparent canvas, a plate with invented text (so a mirrored picture is easy to see), and
 * synthetic EXIF with a GPS position that processing must remove.
 */
export async function syntheticOwnCarPicture(
  format: "png" | "webp" = "png",
  colour = "#b8542a"
): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500" viewBox="0 0 900 500">
  <path d="M100 360 L104 286 Q110 256 150 248 L250 232 L340 150 Q352 140 372 140 L560 140 Q584 140 600 154 L684 232 L770 244 Q800 252 804 290 L804 360 Z" fill="${colour}"/>
  <path d="M282 232 L352 164 L440 164 L440 232 Z M460 164 L556 164 L632 232 L460 232 Z" fill="#cfd8e3"/>
  <rect x="112" y="300" width="96" height="30" rx="4" fill="#ffffff"/>
  <text x="160" y="322" font-family="sans-serif" font-size="22" text-anchor="middle" fill="#111">TEST 1</text>
  <circle cx="258" cy="360" r="46" fill="#15181d"/>
  <circle cx="660" cy="360" r="46" fill="#15181d"/>
</svg>`;
  const image = sharp(Buffer.from(svg)).withExif({
    IFD0: { ImageDescription: SYNTHETIC_EXIF_MARKER },
    IFD3: {
      GPSLatitudeRef: "N",
      GPSLatitude: "10/1 20/1 30/1",
      GPSLongitudeRef: "E",
      GPSLongitude: "40/1 50/1 0/1"
    }
  });
  return toBytes(await (format === "png" ? image.png() : image.webp()).toBuffer());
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

/** Test helper (M10a follow-up): the pixel size and alpha flag of an encoded image. */
export async function imageSize(
  bytes: Uint8Array
): Promise<{ width: number | undefined; height: number | undefined; hasAlpha: boolean }> {
  const metadata = await sharp(bytes).metadata();
  return { width: metadata.width, height: metadata.height, hasAlpha: metadata.hasAlpha };
}

/** EXIF GPS rationals `"d/1 m/1 s/100"` for the magnitude of decimal degrees. */
function gpsRationals(decimal: number): string {
  const magnitude = Math.abs(decimal);
  const degrees = Math.floor(magnitude);
  const minutesExact = (magnitude - degrees) * 60;
  const minutes = Math.floor(minutesExact);
  const hundredthSeconds = Math.round((minutesExact - minutes) * 6000);
  return `${degrees}/1 ${minutes}/1 ${hundredthSeconds}/100`;
}

/**
 * The EXIF GPS fields for a signed decimal position (synthetic test positions only), e.g.
 * `{ latitude: 58.38, longitude: 26.722 }` → `N 58/1 22/1 4800/100`, `E 26/1 43/1 1920/100`.
 */
export function syntheticGpsFields(position: {
  latitude: number;
  longitude: number;
}): Record<string, string> {
  return {
    GPSLatitudeRef: position.latitude < 0 ? "S" : "N",
    GPSLatitude: gpsRationals(position.latitude),
    GPSLongitudeRef: position.longitude < 0 ? "W" : "E",
    GPSLongitude: gpsRationals(position.longitude)
  };
}

/**
 * M10b: a synthetic JPEG with chosen EXIF date fields (EXIF "YYYY:MM:DD HH:MM:SS" text) and, by
 * default, a GPS block (central Tallinn, 59.433 N 24.75 E) and the EXIF marker, so tests can
 * prove the capture time and the town are read and everything else is stripped. `gps` may be a
 * synthetic position or raw GPS fields (`syntheticGpsFields`, or malformed values). `colour`
 * varies the pixels so files differ.
 */
export async function syntheticJpegWithExifDates(
  options: {
    dateTimeOriginal?: string;
    dateTimeDigitized?: string;
    /** The file's modification time (IFD0 DateTime), which the gallery must ignore. */
    dateTime?: string;
    gps?: boolean | { latitude: number; longitude: number } | { fields: Record<string, string> };
    width?: number;
    height?: number;
    orientation?: number;
    colour?: { r: number; g: number; b: number };
  } = {}
): Promise<Uint8Array> {
  const {
    width = 640,
    height = 480,
    gps = true,
    orientation = 1,
    colour = { r: 40, g: 90, b: 160 }
  } = options;
  const exifIfd: Record<string, string> = {};
  if (options.dateTimeOriginal) exifIfd.DateTimeOriginal = options.dateTimeOriginal;
  if (options.dateTimeDigitized) exifIfd.DateTimeDigitized = options.dateTimeDigitized;
  const ifd0: Record<string, string> = {
    ImageDescription: SYNTHETIC_EXIF_MARKER,
    Make: "Synthetic Camera"
  };
  if (options.dateTime) ifd0.DateTime = options.dateTime;
  const exif: Record<string, Record<string, string>> = { IFD0: ifd0 };
  if (Object.keys(exifIfd).length > 0) exif.IFD2 = exifIfd;
  if (gps === true)
    exif.IFD3 = {
      GPSLatitudeRef: "N",
      GPSLatitude: "59/1 26/1 0/1",
      GPSLongitudeRef: "E",
      GPSLongitude: "24/1 45/1 0/1"
    };
  else if (gps && "fields" in gps) exif.IFD3 = { ...gps.fields };
  else if (gps) exif.IFD3 = syntheticGpsFields(gps);
  return toBytes(
    await sharp({ create: { width, height, channels: 3, background: colour } })
      .jpeg({ quality: 80 })
      .withExif(exif)
      .withMetadata({ orientation })
      .toBuffer()
  );
}

/** M10b test helper: whether an encoded image carries EXIF, XMP, ICC or IPTC metadata. */
export async function imageMetadataPresence(bytes: Uint8Array): Promise<{
  format: string | undefined;
  exif: boolean;
  xmp: boolean;
  icc: boolean;
  iptc: boolean;
}> {
  const metadata = await sharp(bytes).metadata();
  return {
    format: metadata.format,
    exif: Boolean(metadata.exif),
    xmp: Boolean(metadata.xmp),
    icc: Boolean(metadata.icc),
    iptc: Boolean(metadata.iptc)
  };
}
