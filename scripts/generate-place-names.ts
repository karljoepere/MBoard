/**
 * Generates the offline place list used to name where a gallery photo was taken (M10b follow-up,
 * ADR-023): `packages/integrations/data/places-cities1000.tsv.gz`.
 *
 * Source: GeoNames `cities1000` (all populated places with more than 1000 inhabitants or seats of
 * administrative divisions), https://download.geonames.org/export/dump/, licensed CC BY 4.0
 * ("Place names: GeoNames, geonames.org, CC BY 4.0"; see THIRD_PARTY_NOTICES.md).
 *
 * Usage (from the repository root):
 *   node --import tsx scripts/generate-place-names.ts [--zip <path to cities1000.zip>]
 * Without `--zip` the archive is downloaded into a new temporary directory and removed afterwards.
 *
 * The output is a gzip-compressed UTF-8 text file: one comment line starting with `#`, then one
 * line per place, `name<TAB>country code<TAB>latitude<TAB>longitude`, with coordinates rounded to
 * three decimals, sorted by latitude, longitude, country and name, without duplicates. Only the
 * GeoNames `name` (the local spelling, e.g. "Pärnu"), the ISO country code and the rounded
 * coordinates are kept. Sections of places (PPLX) and historical, abandoned or destroyed places
 * (PPLH, PPLQ, PPLW) are left out so that a photo is named after a town, not a city district or
 * a place that no longer exists. The gzip header carries no time stamp and an "unknown" OS byte,
 * so the same input gives the same bytes on every platform. No dependency: Node's zlib only.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, gzipSync, inflateRawSync } from "node:zlib";

const SOURCE_URL = "https://download.geonames.org/export/dump/cities1000.zip";
const ENTRY_NAME = "cities1000.txt";
const OUTPUT = resolve(
  import.meta.dirname,
  "../packages/integrations/data/places-cities1000.tsv.gz"
);
const EXCLUDED_FEATURE_CODES = new Set(["PPLX", "PPLH", "PPLQ", "PPLW"]);
const NAME_MAX = 100;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** The one entry `name` of a ZIP archive, inflated and CRC-checked (stored or deflated only). */
export function readZipEntry(archive: Buffer, name: string): Buffer {
  const EOCD = 0x06054b50;
  let end = -1;
  for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65_557); offset--)
    if (archive.readUInt32LE(offset) === EOCD) {
      end = offset;
      break;
    }
  if (end < 0) throw new Error("Not a ZIP archive (no end of central directory).");
  const entries = archive.readUInt16LE(end + 10);
  let pointer = archive.readUInt32LE(end + 16);
  for (let index = 0; index < entries; index++) {
    if (archive.readUInt32LE(pointer) !== 0x02014b50) throw new Error("Corrupt central directory.");
    const method = archive.readUInt16LE(pointer + 10);
    const crc = archive.readUInt32LE(pointer + 16);
    const compressedSize = archive.readUInt32LE(pointer + 20);
    const nameLength = archive.readUInt16LE(pointer + 28);
    const extraLength = archive.readUInt16LE(pointer + 30);
    const commentLength = archive.readUInt16LE(pointer + 32);
    const localOffset = archive.readUInt32LE(pointer + 42);
    const entryName = archive.toString("utf8", pointer + 46, pointer + 46 + nameLength);
    pointer += 46 + nameLength + extraLength + commentLength;
    if (entryName !== name) continue;
    if (archive.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("Corrupt local header.");
    const dataStart =
      localOffset +
      30 +
      archive.readUInt16LE(localOffset + 26) +
      archive.readUInt16LE(localOffset + 28);
    const raw = archive.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : null;
    if (!data) throw new Error(`Unsupported ZIP compression method ${method}.`);
    if (crc32(data) !== crc) throw new Error("ZIP entry CRC mismatch.");
    return data;
  }
  throw new Error(`${name} not found in the archive.`);
}

function validName(value: string): boolean {
  const length = [...value].length;
  return length >= 1 && length <= NAME_MAX && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

type Place = { name: string; country: string; latitude: number; longitude: number };

/** Parses GeoNames' tab-separated `cities1000.txt` into the kept, rounded, sorted places. */
export function placesFromGeoNames(text: string): Place[] {
  const seen = new Set<string>();
  const places: Place[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const columns = line.split("\t");
    const name = (columns[1] ?? "").normalize("NFC").trim();
    const latitude = Number(columns[4]);
    const longitude = Number(columns[5]);
    const featureClass = columns[6];
    const featureCode = columns[7] ?? "";
    const country = columns[8] ?? "";
    if (featureClass !== "P" || EXCLUDED_FEATURE_CODES.has(featureCode)) continue;
    if (!validName(name) || !/^[A-Z]{2}$/.test(country)) continue;
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90) continue;
    if (!Number.isFinite(longitude) || Math.abs(longitude) > 180) continue;
    const place = {
      name,
      country,
      latitude: Number(latitude.toFixed(3)),
      longitude: Number(longitude.toFixed(3))
    };
    const key = `${place.name}\t${place.country}\t${place.latitude}\t${place.longitude}`;
    if (seen.has(key)) continue;
    seen.add(key);
    places.push(place);
  }
  return places.sort(
    (a, b) =>
      a.latitude - b.latitude ||
      a.longitude - b.longitude ||
      (a.country < b.country ? -1 : a.country > b.country ? 1 : 0) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  );
}

async function main(): Promise<void> {
  const zipIndex = process.argv.indexOf("--zip");
  const zipPath = zipIndex >= 0 ? process.argv[zipIndex + 1] : undefined;
  let archive: Buffer;
  let temporary: string | null = null;
  if (zipPath) {
    archive = await readFile(zipPath);
  } else {
    temporary = await mkdtemp(join(tmpdir(), "mboard-geonames-"));
    process.stdout.write(`Downloading ${SOURCE_URL}\n`);
    const response = await fetch(SOURCE_URL);
    if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}.`);
    archive = Buffer.from(await response.arrayBuffer());
    await writeFile(join(temporary, "cities1000.zip"), archive);
  }
  try {
    const places = placesFromGeoNames(readZipEntry(archive, ENTRY_NAME).toString("utf8"));
    const header =
      "# MBoard place list: GeoNames cities1000 (https://www.geonames.org/), CC BY 4.0. " +
      "Columns: name, ISO country code, latitude, longitude (3 decimals). " +
      "Generated by scripts/generate-place-names.ts.\n";
    const body = places
      .map((p) => `${p.name}\t${p.country}\t${p.latitude.toFixed(3)}\t${p.longitude.toFixed(3)}\n`)
      .join("");
    const compressed = gzipSync(Buffer.from(header + body, "utf8"), { level: 9 });
    compressed[9] = 0xff; // gzip OS byte "unknown": identical bytes on every platform.
    if (compressed.length > MAX_OUTPUT_BYTES)
      throw new Error(`Place list is ${compressed.length} bytes, above the 4 MB budget.`);
    await writeFile(OUTPUT, compressed);
    const { size } = await stat(OUTPUT);
    process.stdout.write(`Wrote ${places.length} places, ${size} bytes, to ${OUTPUT}\n`);
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
