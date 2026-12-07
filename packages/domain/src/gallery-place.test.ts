import { describe, expect, it } from "vitest";

import {
  PLACE_MAX_DISTANCE_KM,
  PlaceIndex,
  exifGpsCoordinate,
  exifGpsPosition,
  formatGalleryPlace,
  galleryPlace,
  greatCircleKm,
  isCountryCode,
  normalizePlaceName,
  parsePlaceList,
  placeFromExifGps,
  type PlaceListEntry
} from "./gallery-place";

// Synthetic, public town-centre coordinates only (no real photo positions).
const TINY_LIST: PlaceListEntry[] = [
  { name: "Tartu", countryCode: "EE", latitude: 58.381, longitude: 26.725 },
  { name: "Elva", countryCode: "EE", latitude: 58.222, longitude: 26.421 },
  { name: "Pärnu", countryCode: "EE", latitude: 58.386, longitude: 24.497 },
  { name: "Tallinn", countryCode: "EE", latitude: 59.437, longitude: 24.754 },
  { name: "Sydney", countryCode: "AU", latitude: -33.868, longitude: 151.207 },
  { name: "Ushuaia", countryCode: "AR", latitude: -54.8, longitude: -68.3 },
  { name: "Suva", countryCode: "FJ", latitude: -18.141, longitude: 178.441 },
  { name: "Labasa", countryCode: "FJ", latitude: -16.417, longitude: 179.383 },
  // A synthetic place just west of the antimeridian.
  { name: "Dateline Town", countryCode: "FJ", latitude: -16.8, longitude: 179.95 }
];

describe("EXIF GPS coordinates (M10b photo location)", () => {
  it("converts degrees, minutes and seconds to signed decimal degrees", () => {
    expect(exifGpsCoordinate([58, 22, 48], "N", "latitude")).toBeCloseTo(58.38, 6);
    expect(exifGpsCoordinate([26, 43, 19.2], "E", "longitude")).toBeCloseTo(26.722, 6);
    expect(exifGpsCoordinate([33, 52, 4.8], "S", "latitude")).toBeCloseTo(-33.868, 6);
    expect(exifGpsCoordinate([68, 18, 0], "W", "longitude")).toBeCloseTo(-68.3, 6);
    // Decimal degrees or degrees and decimal minutes, as some cameras write them.
    expect(exifGpsCoordinate([58.38], "N", "latitude")).toBeCloseTo(58.38, 6);
    expect(exifGpsCoordinate([58, 22.8], "n", "latitude")).toBeCloseTo(58.38, 6);
  });

  it("ignores malformed, out-of-range and unreferenced values", () => {
    for (const [value, ref, axis] of [
      [[58, 22, 48], undefined, "latitude"],
      [[58, 22, 48], "E", "latitude"],
      [[26, 43, 19], "N", "longitude"],
      [[58, 22, 48], "", "latitude"],
      [[91, 0, 0], "N", "latitude"],
      [[90, 0, 1], "N", "latitude"],
      [[181, 0, 0], "E", "longitude"],
      [[58, 60, 0], "N", "latitude"],
      [[58, 22, 60], "N", "latitude"],
      [[58, -1, 0], "N", "latitude"],
      [[Number.NaN, 0, 0], "N", "latitude"],
      [[Number.POSITIVE_INFINITY, 0, 0], "N", "latitude"],
      [["58", 22, 48], "N", "latitude"],
      [[], "N", "latitude"],
      [[1, 2, 3, 4], "N", "latitude"],
      ["58.38", "N", "latitude"],
      [null, "N", "latitude"],
      [undefined, "N", "latitude"]
    ] as const)
      expect(exifGpsCoordinate(value, ref, axis), JSON.stringify([value, ref])).toBeNull();
    expect(exifGpsCoordinate([90, 0, 0], "S", "latitude")).toBe(-90);
    expect(exifGpsCoordinate([180, 0, 0], "W", "longitude")).toBe(-180);
  });

  it("reads a position only when both coordinates are valid and not 0, 0", () => {
    expect(
      exifGpsPosition({
        latitude: [58, 22, 48],
        latitudeRef: "N",
        longitude: [26, 43, 19.2],
        longitudeRef: "E"
      })
    ).toEqual({ latitude: expect.closeTo(58.38, 6), longitude: expect.closeTo(26.722, 6) });
    expect(
      exifGpsPosition({
        latitude: [0, 0, 0],
        latitudeRef: "N",
        longitude: [0, 0, 0],
        longitudeRef: "E"
      })
    ).toBeNull();
    expect(
      exifGpsPosition({
        latitude: [0, 0, 0],
        latitudeRef: "S",
        longitude: [0, 0, 0],
        longitudeRef: "W"
      })
    ).toBeNull();
    expect(exifGpsPosition({ latitude: [58, 22, 48], latitudeRef: "N" })).toBeNull();
    expect(exifGpsPosition({})).toBeNull();
    // 0 latitude alone is a real position (on the equator).
    expect(
      exifGpsPosition({
        latitude: [0, 0, 0],
        latitudeRef: "N",
        longitude: [32, 34, 0],
        longitudeRef: "E"
      })
    ).not.toBeNull();
  });
});

describe("nearest place lookup", () => {
  const index = new PlaceIndex(TINY_LIST);

  it("measures great-circle distance", () => {
    expect(greatCircleKm({ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 })).toBeCloseTo(
      111.2,
      1
    );
    // Tartu – Tallinn is about 164 km.
    expect(
      greatCircleKm(
        { latitude: 58.381, longitude: 26.725 },
        { latitude: 59.437, longitude: 24.754 }
      )
    ).toBeGreaterThan(160);
  });

  it("finds the nearest town (Tartu town hall → Tartu, EE)", () => {
    expect(index.nearest({ latitude: 58.38, longitude: 26.722 })).toEqual({
      name: "Tartu",
      countryCode: "EE"
    });
    expect(index.nearest({ latitude: 58.25, longitude: 26.45 })).toEqual({
      name: "Elva",
      countryCode: "EE"
    });
    expect(index.nearest({ latitude: -33.86, longitude: 151.21 })).toEqual({
      name: "Sydney",
      countryCode: "AU"
    });
  });

  it("accepts a town only within 30 km", () => {
    expect(PLACE_MAX_DISTANCE_KM).toBe(30);
    // Due north of Tallinn: 0.26° ≈ 28.9 km is accepted, 0.28° ≈ 31.1 km is not.
    expect(index.nearest({ latitude: 59.437 + 0.26, longitude: 24.754 })?.name).toBe("Tallinn");
    expect(index.nearest({ latitude: 59.437 + 0.28, longitude: 24.754 })).toBeNull();
    // Due east of Pärnu at 58.4° N a degree of longitude is ≈ 58 km: 0.5° ≈ 29 km, 0.54° ≈ 31.5 km.
    expect(index.nearest({ latitude: 58.386, longitude: 24.497 + 0.5 })?.name).toBe("Pärnu");
    expect(index.nearest({ latitude: 58.386, longitude: 24.497 + 0.54 })).toBeNull();
    // Far from anything (mid-Atlantic).
    expect(index.nearest({ latitude: 30, longitude: -40 })).toBeNull();
  });

  it("works across the antimeridian and with an empty list", () => {
    // 179.95° E and 179.95° W are 0.1° (≈ 10.7 km) apart across the antimeridian.
    expect(index.nearest({ latitude: -16.8, longitude: -179.95 })?.name).toBe("Dateline Town");
    expect(index.nearest({ latitude: -16.42, longitude: 179.4 })?.name).toBe("Labasa");
    expect(new PlaceIndex([]).nearest({ latitude: 58.38, longitude: 26.72 })).toBeNull();
  });

  it("returns only a name and a country code, never a coordinate", () => {
    const found = index.nearest({ latitude: 58.38, longitude: 26.722 });
    expect(Object.keys(found ?? {}).sort()).toEqual(["countryCode", "name"]);
    const fromExif = placeFromExifGps(
      { latitude: [58, 22, 48], latitudeRef: "N", longitude: [26, 43, 19.2], longitudeRef: "E" },
      index
    );
    expect(fromExif).toEqual({ name: "Tartu", countryCode: "EE" });
    expect(Object.keys(fromExif ?? {}).sort()).toEqual(["countryCode", "name"]);
    expect(JSON.stringify(fromExif)).not.toMatch(/\d/);
  });

  it("drops invalid list entries and parses the list format", () => {
    const parsed = parsePlaceList(
      "# header line\nTartu\tEE\t58.381\t26.725\n\nBad\tee\t1\t1\nNo coordinates\tEE\t\t\nFar\tEE\t95\t0\n"
    );
    expect(parsed).toHaveLength(3);
    const built = new PlaceIndex(parsed);
    expect(built.size).toBe(1);
    expect(built.nearest({ latitude: 58.38, longitude: 26.72 })?.name).toBe("Tartu");
  });

  it("gives no place for malformed or missing EXIF GPS", () => {
    expect(placeFromExifGps({}, index)).toBeNull();
    expect(
      placeFromExifGps(
        { latitude: [0, 0, 0], latitudeRef: "N", longitude: [0, 0, 0], longitudeRef: "E" },
        index
      )
    ).toBeNull();
  });
});

describe("place names and display", () => {
  it("validates names and country codes like the database", () => {
    expect(normalizePlaceName("  Pärnu ")).toBe("Pärnu");
    expect(normalizePlaceName("")).toBeNull();
    expect(normalizePlaceName("x".repeat(101))).toBeNull();
    expect(normalizePlaceName("x".repeat(100))).toHaveLength(100);
    expect(normalizePlaceName("Tar\ttu")).toBeNull();
    expect(isCountryCode("EE")).toBe(true);
    expect(isCountryCode("ee")).toBe(false);
    expect(isCountryCode("EST")).toBe(false);
    expect(galleryPlace("Tartu", "EE")).toEqual({ name: "Tartu", countryCode: "EE" });
    expect(galleryPlace("Tartu", null)).toBeNull();
    expect(galleryPlace(null, "EE")).toBeNull();
  });

  it("shows the country's English name", () => {
    expect(formatGalleryPlace({ name: "Tartu", countryCode: "EE" })).toBe("Tartu, Estonia");
    expect(formatGalleryPlace({ name: "Pärnu", countryCode: "EE" })).toBe("Pärnu, Estonia");
    expect(formatGalleryPlace({ name: "Munich", countryCode: "DE" })).toBe("Munich, Germany");
    expect(formatGalleryPlace({ name: "Somewhere", countryCode: "ZZ" })).toMatch(/^Somewhere, /);
  });
});
