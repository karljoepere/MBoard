import { CARDATA_ARCHIVE_MAX_BYTES, mapCarDataArchive } from "@mboard/domain";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { CarDataArchiveParser, decodeArchiveImage, decodeBuiltInEntities } from "./cardata-archive";
import {
  SYNTHETIC_ARCHIVE_VIN,
  SYNTHETIC_EXCLUDED_MARKERS,
  syntheticCarDataArchive,
  syntheticTransparentPng
} from "./synthetic-files";

const parser = new CarDataArchiveParser();

async function parsed(options: Parameters<typeof syntheticCarDataArchive>[0] = {}) {
  const result = parser.parse(await syntheticCarDataArchive(options));
  if (!result.ok) throw new Error(`Unexpected rejection ${result.error}`);
  return result.value;
}

async function rejected(bytes: Uint8Array | Promise<Uint8Array>) {
  const result = parser.parse(await bytes);
  expect(result).toEqual({ ok: false, error: "invalid_archive" });
}

describe("CarData archive parser", () => {
  it("reads the root VIN, the basic data and the image of a valid archive", async () => {
    const png = await syntheticTransparentPng();
    const archive = await parsed({ image: png });
    expect(archive.vin).toBe(SYNTHETIC_ARCHIVE_VIN);
    expect(archive.basicData).toContainEqual({ name: "Model name", value: "M2 Competition" });
    expect(archive.basicData).toContainEqual({
      name: "Colour description",
      value: "LONG BEACH BLUE METALLIC"
    });
    expect(archive.basicData).toHaveLength(20);
    expect(Buffer.from(archive.image ?? []).equals(Buffer.from(png))).toBe(true);
    const metadata = await sharp(archive.image ?? new Uint8Array()).metadata();
    expect(metadata.format).toBe("png");
    expect(metadata.hasAlpha).toBe(true);
  });

  it("returns nothing of the excluded sections (position, fault memory, contracts, partner)", async () => {
    const result = parser.parse(await syntheticCarDataArchive());
    const serialized = JSON.stringify(result, (_, value: unknown) =>
      value instanceof Uint8Array ? `[${value.length} bytes]` : value
    );
    for (const marker of SYNTHETIC_EXCLUDED_MARKERS) expect(serialized).not.toContain(marker);
    expect(serialized).not.toContain("example.invalid");
    expect(serialized).not.toContain("Synthetic catalogue");
    expect(Object.keys(result.ok ? result.value : {}).sort()).toEqual([
      "basicData",
      "image",
      "vin"
    ]);
  });

  it("keeps the current image when the archive has none", async () => {
    expect((await parsed({ image: null })).image).toBeNull();
  });

  it("refuses a wrong root element", async () => {
    await rejected(syntheticCarDataArchive({ root: "somethingElse" }));
  });

  it("refuses an archive without basicVehicleData", async () => {
    await rejected(syntheticCarDataArchive({ withBasicData: false }));
  });

  it("refuses a DOCTYPE or ENTITY declaration before parsing", async () => {
    await rejected(
      syntheticCarDataArchive({ prolog: '<!DOCTYPE customerArchiveContent [<!ENTITY x "y">]>\n' })
    );
    await rejected(syntheticCarDataArchive({ prolog: "<!doctype customerArchiveContent>\n" }));
    // An external entity declaration anywhere in the text is refused as well.
    const withEntity = new TextEncoder().encode(
      new TextDecoder()
        .decode(await syntheticCarDataArchive({ image: null }))
        .replace(
          "</customerArchiveContent>",
          '<!ENTITY xxe SYSTEM "file:///etc/passwd"></customerArchiveContent>'
        )
    );
    await rejected(withEntity);
  });

  it("refuses invalid UTF-8 and malformed XML", async () => {
    const bytes = await syntheticCarDataArchive({ image: null });
    const broken = new Uint8Array([...bytes.slice(0, 60), 0xc3, 0x28, ...bytes.slice(60)]);
    await rejected(broken);
    await rejected(new TextEncoder().encode("<customerArchiveContent vin='X'><basicVehicleData>"));
  });

  it("refuses an oversize or empty file", async () => {
    await rejected(new Uint8Array(0));
    await rejected(new Uint8Array(CARDATA_ARCHIVE_MAX_BYTES + 1).fill(0x20));
  });

  it("refuses an invalid base64 image", async () => {
    await rejected(syntheticCarDataArchive({ image: { rawText: "not*base64!" } }));
    await rejected(syntheticCarDataArchive({ image: { rawText: "abc" } }));
  });

  it("does not expand entities beyond the five XML built-ins", async () => {
    const archive = await parsed({
      image: null,
      basicValues: [
        ["Brand", "B&M <W>"],
        ["Model name", "M2 &#67;ompetition"]
      ]
    });
    expect(archive.basicData).toContainEqual({ name: "Brand", value: "B&M <W>" });
    // Numeric character references stay literal text.
    expect(archive.basicData).toContainEqual({ name: "Model name", value: "M2 &#67;ompetition" });
  });

  it("maps the synthetic archive to factory facts and option codes", async () => {
    const mapped = mapCarDataArchive(await parsed({ image: null }));
    const value = (key: string) => mapped.facts.find((fact) => fact.key === key);
    expect(value("steering")?.value).toBe("Left-hand drive");
    expect(value("paint")).toMatchObject({ value: "Long Beach Blue metallic", code: "C16" });
    expect(value("production_date")?.value).toBe("2020-03-13");
    expect(mapped.optionCodes).toEqual([
      "01CA",
      "02MK",
      "0712",
      "08KA",
      "0760",
      "ZZ01",
      "0674",
      "ZZ02"
    ]);
  });
});

describe("archive helpers", () => {
  it("decodes only the five built-in entities", () => {
    expect(decodeBuiltInEntities("&lt;&gt;&amp;&apos;&quot;")).toBe("<>&'\"");
    expect(decodeBuiltInEntities("&amp;lt;")).toBe("&lt;");
    expect(decodeBuiltInEntities("&nbsp;&#65;")).toBe("&nbsp;&#65;");
  });

  it("decodes wrapped base64 strictly", () => {
    expect(decodeArchiveImage("  \n ")).toBeNull();
    expect(decodeArchiveImage("QUJD\nREVG")).toEqual(new TextEncoder().encode("ABCDEF"));
    expect(decodeArchiveImage("QUJ")).toBe("invalid");
    expect(decodeArchiveImage("QU=D")).toBe("invalid");
  });
});
