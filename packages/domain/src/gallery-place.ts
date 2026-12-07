/**
 * M10b follow-up — where a gallery photo was taken, as a town name only (ADR-023, owner decision
 * of 8 Dec 2026). The EXIF GPS position is read in memory only to find the nearest town in an
 * offline place list (GeoNames cities1000, CC BY 4.0); the coordinates are never stored, logged,
 * returned or sent anywhere. Every function here is pure; a place is `{ name, countryCode }` and
 * never carries a coordinate.
 */

/** A town is accepted only within this great-circle distance of the photo's position. */
export const PLACE_MAX_DISTANCE_KM = 30;
export const PLACE_NAME_MAX = 100;
/** Mean Earth radius (IUGG), km. */
const EARTH_RADIUS_KM = 6371.0088;

/** The place a photo is shown with: a town name and its ISO 3166-1 alpha-2 country code. */
export type GalleryPlace = { name: string; countryCode: string };

/** One entry of the offline place list (coordinates stay inside the lookup). */
export type PlaceListEntry = {
  name: string;
  countryCode: string;
  latitude: number;
  longitude: number;
};

// ---------------------------------------------------------------------------------------------
// EXIF GPS

type Axis = "latitude" | "longitude";
const AXIS = {
  latitude: { max: 90, positive: "N", negative: "S" },
  longitude: { max: 180, positive: "E", negative: "W" }
} as const;

/**
 * One EXIF GPS coordinate in signed decimal degrees: `[degrees, minutes, seconds]` (the parser's
 * rationals as numbers) and its reference (`N`/`S` or `E`/`W`). Degrees, minutes and seconds must
 * be finite and non-negative, minutes and seconds below 60 and the result within ±90/±180.
 * Anything else, a missing or unknown reference included, gives `null`.
 */
export function exifGpsCoordinate(value: unknown, reference: unknown, axis: Axis): number | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return null;
  const parts = value as unknown[];
  if (!parts.every((part) => typeof part === "number" && Number.isFinite(part) && part >= 0))
    return null;
  const [degrees = 0, minutes = 0, seconds = 0] = parts as number[];
  if (minutes >= 60 || seconds >= 60) return null;
  const { max, positive, negative } = AXIS[axis];
  const ref = typeof reference === "string" ? reference.trim().toUpperCase() : "";
  if (ref !== positive && ref !== negative) return null;
  const magnitude = degrees + minutes / 60 + seconds / 3600;
  if (magnitude > max) return null;
  return ref === negative ? -magnitude : magnitude;
}

/** The four EXIF GPS fields the gallery may read; every other GPS field is ignored. */
export type ExifGpsFields = {
  latitude?: unknown;
  latitudeRef?: unknown;
  longitude?: unknown;
  longitudeRef?: unknown;
};

export type GeoPosition = { latitude: number; longitude: number };

/**
 * The position from EXIF GPS fields, or `null` when either coordinate is missing or malformed or
 * the position is 0, 0 (a common placeholder written by cameras without a fix).
 */
export function exifGpsPosition(fields: ExifGpsFields): GeoPosition | null {
  const latitude = exifGpsCoordinate(fields.latitude, fields.latitudeRef, "latitude");
  const longitude = exifGpsCoordinate(fields.longitude, fields.longitudeRef, "longitude");
  if (latitude === null || longitude === null) return null;
  if (Math.abs(latitude) < 1e-9 && Math.abs(longitude) < 1e-9) return null;
  return { latitude, longitude };
}

// ---------------------------------------------------------------------------------------------
// Nearest place

const RADIANS = Math.PI / 180;

/** Great-circle (haversine) distance in km. */
export function greatCircleKm(a: GeoPosition, b: GeoPosition): number {
  const dLatitude = (b.latitude - a.latitude) * RADIANS;
  const dLongitude = (b.longitude - a.longitude) * RADIANS;
  const h =
    Math.sin(dLatitude / 2) ** 2 +
    Math.cos(a.latitude * RADIANS) * Math.cos(b.latitude * RADIANS) * Math.sin(dLongitude / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** C0/C1 controls and the line/paragraph separators. */
function hasControlCharacter(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029)
      return true;
  }
  return false;
}

/** A trimmed place name of 1–100 characters without control characters, or `null`. */
export function normalizePlaceName(input: string): string | null {
  const value = input.trim();
  const length = [...value].length;
  if (length < 1 || length > PLACE_NAME_MAX || hasControlCharacter(value)) return null;
  return value;
}

export function isCountryCode(value: string): boolean {
  return /^[A-Z]{2}$/.test(value);
}

/** A stored or found place, validated: both parts valid, else `null`. */
export function galleryPlace(name: string | null, countryCode: string | null): GalleryPlace | null {
  if (name === null || countryCode === null || !isCountryCode(countryCode)) return null;
  const normalized = normalizePlaceName(name);
  return normalized === null ? null : { name: normalized, countryCode };
}

/**
 * An immutable nearest-place index over a place list. Entries are kept sorted by latitude so a
 * lookup only measures the places in the latitude band that can lie within the cut-off.
 * Invalid entries (name, country code, coordinates) are dropped when the index is built.
 */
export class PlaceIndex {
  private readonly latitudes: Float64Array;
  private readonly longitudes: Float64Array;
  private readonly places: GalleryPlace[];

  constructor(entries: Iterable<PlaceListEntry>) {
    const valid: PlaceListEntry[] = [];
    for (const entry of entries) {
      const place = galleryPlace(entry.name, entry.countryCode);
      if (!place) continue;
      if (!Number.isFinite(entry.latitude) || Math.abs(entry.latitude) > 90) continue;
      if (!Number.isFinite(entry.longitude) || Math.abs(entry.longitude) > 180) continue;
      valid.push({ ...entry, name: place.name });
    }
    valid.sort((a, b) => a.latitude - b.latitude);
    this.latitudes = Float64Array.from(valid, (entry) => entry.latitude);
    this.longitudes = Float64Array.from(valid, (entry) => entry.longitude);
    this.places = valid.map((entry) => ({ name: entry.name, countryCode: entry.countryCode }));
  }

  get size(): number {
    return this.places.length;
  }

  /** The first index whose latitude is at least `latitude`. */
  private lowerBound(latitude: number): number {
    let low = 0;
    let high = this.latitudes.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((this.latitudes[middle] ?? 0) < latitude) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /**
   * The nearest place within `maxKm` (inclusive) of `position`, or `null`. Ties go to the entry
   * that sorts first. The result is a fresh `{ name, countryCode }` without any coordinate.
   */
  nearest(position: GeoPosition, maxKm = PLACE_MAX_DISTANCE_KM): GalleryPlace | null {
    // A degree of latitude is at least 110.5 km; the band is a little wider than needed.
    const band = maxKm / 110 + 1e-6;
    let best = -1;
    let bestKm = Number.POSITIVE_INFINITY;
    for (
      let index = this.lowerBound(position.latitude - band);
      index < this.latitudes.length && (this.latitudes[index] ?? 0) <= position.latitude + band;
      index++
    ) {
      const km = greatCircleKm(position, {
        latitude: this.latitudes[index] ?? 0,
        longitude: this.longitudes[index] ?? 0
      });
      if (km < bestKm) {
        bestKm = km;
        best = index;
      }
    }
    const place = this.places[best];
    if (!place || bestKm > maxKm) return null;
    return { name: place.name, countryCode: place.countryCode };
  }
}

/**
 * Parses the place list text (`#` comment lines, then `name<TAB>CC<TAB>lat<TAB>lon` lines).
 * Malformed lines are skipped; the index drops invalid entries.
 */
export function parsePlaceList(text: string): PlaceListEntry[] {
  const entries: PlaceListEntry[] = [];
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const [name, countryCode, latitude, longitude] = line.split("\t");
    if (name === undefined || countryCode === undefined || !latitude || !longitude) continue;
    entries.push({ name, countryCode, latitude: Number(latitude), longitude: Number(longitude) });
  }
  return entries;
}

/**
 * The town a photo was taken in, from its EXIF GPS fields: the nearest place within 30 km, else
 * `null`. Only the place leaves this function; the position is never returned.
 */
export function placeFromExifGps(fields: ExifGpsFields, index: PlaceIndex): GalleryPlace | null {
  const position = exifGpsPosition(fields);
  return position ? index.nearest(position) : null;
}

/** "Tartu, Estonia": the country's English name, or its code when the runtime has no name. */
export function formatGalleryPlace(place: GalleryPlace): string {
  let country = place.countryCode;
  try {
    country = new Intl.DisplayNames("en", { type: "region" }).of(place.countryCode) ?? country;
  } catch {
    // Unknown region codes keep the code.
  }
  return `${place.name}, ${country}`;
}
