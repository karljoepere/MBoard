import { describe, expect, it } from "vitest";

import {
  FACTORY_OPTION_CATALOGUE,
  FACTORY_OPTION_GROUPS,
  catalogueEntry,
  cataloguePosition
} from "./factory-options-catalogue";
import {
  archiveDatePart,
  customLabelValid,
  factCodeValid,
  factDisplayValue,
  factValueValid,
  factoryFactGroups,
  factoryHeroSummary,
  factoryOptionView,
  groupFactoryOptions,
  importPlanCounts,
  mapCarDataArchive,
  normalizeOptionCode,
  normalizeOptionInput,
  normalizeOptionInputs,
  normalizeTypedOptionCode,
  optionMatchesQuery,
  paintDisplayName,
  planCarDataImport,
  planFactEdits,
  readOptionCodes,
  sameVin,
  vehicleImageAlt,
  vehicleImageMirrored,
  type CarDataBasicValue,
  type FactEdit,
  type FactoryFactRecord,
  type FactoryOptionRecord,
  type FactorySource,
  type FactoryState
} from "./factory";

const BASIC: CarDataBasicValue[] = [
  { name: "Activation status of the installed SIM card", value: "ACTIVE" },
  { name: "Brand", value: "BMW" },
  { name: "Development series", value: "F87" },
  { name: "Model name", value: "M2 Competition" },
  { name: "Model key", value: "2U71" },
  { name: "Body type", value: "Coupe" },
  { name: "Number of doors", value: "2" },
  { name: "Navigation system", value: "True" },
  { name: "Headunit", value: "NBTEVO" },
  { name: "Sun roof", value: "False" },
  { name: "Country code", value: "EE" },
  { name: "Steering", value: "LL" },
  { name: "Engine", value: "S55" },
  { name: "Drive train", value: "CONV" },
  { name: "Propulsion type", value: "BE" },
  { name: "Colour description", value: "LONG BEACH BLUE METALLIC" },
  { name: "Colour code raw", value: "C16" },
  { name: "Construction date", value: "2020-03-13T00:00:00.000+0000" },
  { name: "List of optional equipment", value: "01CA,02MK, 0712,08ka,0760,ZZ01,0674,ZZ02,TOO-LONG" }
];

let sequence = 0;
const at = new Date("2026-12-01T10:00:00Z");

function fact(
  key: FactoryFactRecord["key"],
  value: string,
  source: FactorySource = "cardata_archive",
  extra: Partial<FactoryFactRecord> = {}
): FactoryFactRecord {
  sequence += 1;
  return {
    id: `fact-${sequence}`,
    ownerId: "owner",
    vehicleId: "vehicle",
    key,
    label: null,
    value,
    code: null,
    rawValue: source === "cardata_archive" ? value : null,
    source,
    createdAt: new Date(at.getTime() + sequence),
    updatedAt: at,
    ...extra
  };
}

function option(code: string, source: FactorySource = "cardata_archive"): FactoryOptionRecord {
  sequence += 1;
  return {
    id: `option-${sequence}`,
    ownerId: "owner",
    vehicleId: "vehicle",
    code,
    nameOverride: null,
    source,
    createdAt: at,
    updatedAt: at
  };
}

/** The state after applying an archive plan (as the repository would store it). */
function stateAfter(
  mapped: ReturnType<typeof mapCarDataArchive>,
  sha: string | null
): FactoryState {
  return {
    facts: mapped.facts.map((entry) =>
      fact(entry.key, entry.value, "cardata_archive", {
        code: entry.code,
        rawValue: entry.rawValue
      })
    ),
    options: mapped.optionCodes.map((code) => option(code)),
    image: sha
      ? { attachmentId: "image", sha256: sha, linkCount: 1, source: "cardata_archive" }
      : null
  };
}

const EMPTY: FactoryState = { facts: [], options: [], image: null };

describe("archive value mapping", () => {
  const mapped = mapCarDataArchive({ basicData: BASIC });
  const valueOf = (key: string) => mapped.facts.find((entry) => entry.key === key);

  it("maps each documented code and keeps BMW's text as the raw value", () => {
    expect(valueOf("steering")).toMatchObject({ value: "Left-hand drive", rawValue: "LL" });
    expect(valueOf("head_unit")).toMatchObject({ value: "NBT Evo", rawValue: "NBTEVO" });
    expect(valueOf("navigation")?.value).toBe("Yes");
    expect(valueOf("sunroof")?.value).toBe("No");
    expect(valueOf("fuel")).toMatchObject({ value: "Petrol", rawValue: "BE" });
    expect(valueOf("powertrain")).toMatchObject({ value: "Combustion", rawValue: "CONV" });
    expect(valueOf("brand")?.value).toBe("BMW");
    expect(valueOf("model")?.value).toBe("M2 Competition");
    expect(valueOf("series")?.value).toBe("F87");
    expect(valueOf("type_code")?.value).toBe("2U71");
    expect(valueOf("body")?.value).toBe("Coupe");
    expect(valueOf("doors")?.value).toBe("2");
    expect(valueOf("engine")?.value).toBe("S55");
  });

  it("formats the paint, takes its code and keeps the date part of the construction date", () => {
    expect(valueOf("paint")).toEqual({
      key: "paint",
      value: "Long Beach Blue metallic",
      code: "C16",
      rawValue: "LONG BEACH BLUE METALLIC"
    });
    expect(valueOf("production_date")).toMatchObject({
      value: "2020-03-13",
      rawValue: "2020-03-13T00:00:00.000+0000"
    });
  });

  it("ignores the country code and SIM status and lists facts in definition order", () => {
    expect(mapped.facts.map((entry) => entry.key)).toEqual([
      "brand",
      "model",
      "series",
      "type_code",
      "body",
      "doors",
      "steering",
      "head_unit",
      "navigation",
      "sunroof",
      "engine",
      "fuel",
      "powertrain",
      "paint",
      "production_date"
    ]);
    expect(JSON.stringify(mapped)).not.toContain("EE");
    expect(JSON.stringify(mapped)).not.toContain("ACTIVE");
  });

  it("keeps unmapped values exactly as BMW wrote them", () => {
    const other = mapCarDataArchive({
      basicData: [
        { name: "Steering", value: "XX" },
        { name: "Propulsion type", value: "PHEV" },
        { name: "Headunit", value: "MGU" },
        { name: "Drive train", value: "HYBRID" },
        { name: "Navigation system", value: "Maybe" }
      ]
    });
    expect(other.facts.map((entry) => [entry.key, entry.value, entry.rawValue])).toEqual([
      ["steering", "XX", "XX"],
      ["head_unit", "MGU", "MGU"],
      ["navigation", "Maybe", "Maybe"],
      ["fuel", "PHEV", "PHEV"],
      ["powertrain", "HYBRID", "HYBRID"]
    ]);
  });

  it("splits the option list, upper-cases and de-duplicates codes, and counts other tokens", () => {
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
    expect(mapped.ignoredOptionTokens).toBe(1);
  });

  it("skips a value that does not fit its fact", () => {
    const bad = mapCarDataArchive({
      basicData: [
        { name: "Construction date", value: "13.03.2020" },
        { name: "Number of doors", value: "two" }
      ]
    });
    expect(bad.facts).toEqual([]);
    expect(bad.skippedValues).toBe(2);
  });

  it("formats paint names and dates", () => {
    expect(paintDisplayName("LONG BEACH BLUE METALLIC")).toBe("Long Beach Blue metallic");
    expect(paintDisplayName("alpine white")).toBe("Alpine White");
    expect(paintDisplayName("SAPPHIRE BLACK-METALLIC")).toBe("Sapphire Black-Metallic");
    expect(archiveDatePart("2020-03-13T00:00:00.000+0000")).toBe("2020-03-13");
    expect(archiveDatePart("2020-03-13")).toBe("2020-03-13");
    expect(archiveDatePart("March 2020")).toBe("March 2020");
  });

  it("compares VINs trimmed and case-insensitively", () => {
    expect(sameVin(" wbsynth0000000001 ", "WBSYNTH0000000001")).toBe(true);
    expect(sameVin("WBSYNTH0000000001", "WBSYNTH0000000002")).toBe(false);
  });
});

describe("option catalogue", () => {
  it("has exactly the 82 approved entries, unique codes and known groups", () => {
    expect(FACTORY_OPTION_CATALOGUE).toHaveLength(82);
    const codes = FACTORY_OPTION_CATALOGUE.map((entry) => entry.code);
    expect(new Set(codes).size).toBe(82);
    for (const entry of FACTORY_OPTION_CATALOGUE) {
      expect(entry.code).toMatch(/^[0-9A-Z]{4}$/);
      expect(FACTORY_OPTION_GROUPS).toContain(entry.group);
      expect(entry.group).not.toBe("other");
    }
  });

  it("adds the names for older cars after the earlier entries of their group (M12i)", () => {
    const added = FACTORY_OPTION_CATALOGUE.filter(({ code }) =>
      "0338 0716 0788 0438 0441 0464 0473 0481 0710 0775 0415 0502 0520 0522 0785 0896 0210 0470 0550 0672 0832 0842 0863 0885"
        .split(" ")
        .includes(code)
    );
    expect(added).toHaveLength(24);
    expect(catalogueEntry("0210")).toEqual({
      code: "0210",
      name: "Dynamic Stability Control (DSC)",
      group: "assistance_safety"
    });
    for (const group of new Set(added.map((entry) => entry.group))) {
      const codes = FACTORY_OPTION_CATALOGUE.filter((entry) => entry.group === group);
      const first = codes.findIndex((entry) => added.includes(entry));
      expect(codes.slice(first).every((entry) => added.includes(entry))).toBe(true);
    }
    // A name typed by the user still wins.
    expect(
      factoryOptionView({ code: "0210", nameOverride: "Own name", source: "owner" }).name
    ).toBe("Own name");
  });

  it("uses the tidied name and keeps BMW's wording searchable", () => {
    expect(catalogueEntry("02MK")).toMatchObject({
      name: "M twin-clutch transmission with Drivelogic",
      bmwName: "M twin-clutch transm. with Drivelogic",
      group: "drivetrain"
    });
    expect(catalogueEntry("0230")?.bmwName).toBe("Extra package, EU-speciifc");
    expect(catalogueEntry("0712")?.bmwName).toBeUndefined();
    const view = factoryOptionView({ code: "02MK", nameOverride: null, source: "cardata_archive" });
    expect(optionMatchesQuery(view, "transm.")).toBe(true);
    expect(optionMatchesQuery(view, "drivelogic")).toBe(true);
    expect(optionMatchesQuery(view, "02mk")).toBe(true);
    expect(optionMatchesQuery(view, "sunroof")).toBe(false);
  });

  it("shows an unknown code as 'Name not known' in Other options until named", () => {
    const unknown = factoryOptionView({
      code: "ZZ01",
      nameOverride: null,
      source: "cardata_archive"
    });
    expect(unknown).toMatchObject({ name: null, catalogueName: null, group: "other" });
    const named = factoryOptionView({ code: "ZZ01", nameOverride: "Track pack", source: "owner" });
    expect(named.name).toBe("Track pack");
    expect(optionMatchesQuery(named, "track")).toBe(true);
  });

  it("lets a name override win over the catalogue", () => {
    const view = factoryOptionView({ code: "0712", nameOverride: "Bucket seats", source: "owner" });
    expect(view).toMatchObject({ name: "Bucket seats", catalogueName: "M Sports seat" });
  });

  it("groups options in the fixed order, catalogue order then code order", () => {
    const views = ["ZZ02", "08KA", "0674", "ZZ01", "0760", "02VZ", "0712"].map((code) =>
      factoryOptionView({ code, nameOverride: null, source: "cardata_archive" })
    );
    const grouped = groupFactoryOptions(views);
    expect(grouped.map((group) => group.group)).toEqual([
      "exterior_wheels",
      "interior_seats",
      "infotainment_connectivity",
      "other",
      "technical_market"
    ]);
    expect(grouped[0]?.options.map((entry) => entry.code)).toEqual(["02VZ", "0760"]);
    expect(grouped[3]?.options.map((entry) => entry.code)).toEqual(["ZZ01", "ZZ02"]);
    expect(cataloguePosition("02VZ")).toBeLessThan(cataloguePosition("0760") ?? 0);
  });

  it("validates option codes and hand-added options", () => {
    expect(normalizeOptionCode(" 0712 ")).toBe("0712");
    expect(normalizeOptionCode("08ka")).toBe("08KA");
    expect(normalizeOptionCode("071")).toBeNull();
    expect(normalizeOptionCode("07-2")).toBeNull();
    expect(normalizeOptionCode("07122")).toBeNull();
    expect(normalizeOptionInput({ code: "ZZ09", name: null, source: "owner" })).toEqual({
      ok: false,
      error: "option_name_required"
    });
    expect(normalizeOptionInput({ code: "0712", name: "M Sports seat", source: "owner" })).toEqual({
      ok: true,
      value: { code: "0712", name: null, source: "owner" }
    });
    expect(normalizeOptionInput({ code: "xx", name: "A", source: "owner" })).toEqual({
      ok: false,
      error: "invalid_option_code"
    });
    expect(normalizeOptionInput({ code: "ZZ09", name: "x".repeat(121), source: "owner" })).toEqual({
      ok: false,
      error: "invalid_option_name"
    });
  });
});

describe("import plan", () => {
  const mapped = mapCarDataArchive({ basicData: BASIC });

  it("sets every fact, adds every option and the image on the first import", () => {
    const plan = planCarDataImport(mapped, EMPTY, "sha-1");
    expect(plan.facts.every((change) => change.kind === "set")).toBe(true);
    expect(plan.facts).toHaveLength(mapped.facts.length);
    expect(plan.options.added).toEqual(mapped.optionCodes);
    expect(plan.image).toBe("new");
    expect(plan.changes).toBe(true);
    expect(importPlanCounts(plan)).toMatchObject({
      factsSet: 15,
      factsChanged: 0,
      factsKept: 0,
      optionsAdded: 8,
      optionsRemoved: 0,
      image: "new"
    });
  });

  it("plans no change when the same archive is applied again", () => {
    const plan = planCarDataImport(mapped, stateAfter(mapped, "sha-1"), "sha-1");
    expect(plan.facts).toEqual([]);
    expect(plan.unchangedFacts).toBe(15);
    expect(plan.options).toMatchObject({ added: [], removed: [], unchanged: 8 });
    expect(plan.image).toBe("unchanged");
    expect(plan.changes).toBe(false);
  });

  it("updates a changed CarData value and replaces a different image", () => {
    const state = stateAfter(mapped, "sha-1");
    const engine = state.facts.find((entry) => entry.key === "engine");
    if (engine) engine.value = "N55";
    const plan = planCarDataImport(mapped, state, "sha-2");
    expect(plan.facts).toEqual([
      expect.objectContaining({
        kind: "changed",
        key: "engine",
        before: { value: "N55", code: null },
        after: { value: "S55", code: null }
      })
    ]);
    expect(plan.image).toBe("replaced");
  });

  it("never overwrites a fact entered by hand and lists it as kept", () => {
    const state = stateAfter(mapped, null);
    state.facts = state.facts.map((entry) =>
      entry.key === "paint"
        ? { ...entry, value: "Long Beach Blue", code: "C16", source: "air_report", rawValue: null }
        : entry
    );
    const plan = planCarDataImport(mapped, state, null);
    expect(plan.facts).toEqual([
      {
        kind: "kept",
        key: "paint",
        label: "Paint",
        current: { value: "Long Beach Blue", code: "C16", source: "air_report" },
        archive: { value: "Long Beach Blue metallic", code: "C16" }
      }
    ]);
    expect(importPlanCounts(plan).factsKept).toBe(1);
  });

  it("removes CarData options no longer in the archive and leaves hand-entered ones", () => {
    const state = stateAfter(mapped, null);
    state.options.push(option("0302"), option("0322", "owner"), option("A080", "air_report"));
    state.options = state.options.map((entry) =>
      entry.code === "0712" ? { ...entry, source: "owner" } : entry
    );
    const plan = planCarDataImport(mapped, state, null);
    expect(plan.options.removed).toEqual(["0302"]);
    expect(plan.options.added).toEqual([]);
    expect(plan.options.keptManual).toBe(1);
    expect(plan.options.unchanged).toBe(7);
    expect(plan.image).toBe("not_in_archive");
  });

  it("keeps the current image when the archive has none", () => {
    const plan = planCarDataImport(mapped, stateAfter(mapped, "sha-1"), null);
    expect(plan.image).toBe("not_in_archive");
    expect(plan.changes).toBe(false);
  });
});

describe("option codes from a pasted list (M12i)", () => {
  const codes = (text: string) => {
    const result = readOptionCodes(text);
    return result.ok ? result.codes : result.error;
  };

  it("adds the leading zero of older cars and upper-cases", () => {
    expect(codes("210 0522 02mk s1a")).toEqual(["0210", "0522", "02MK", "0S1A"]);
    expect(normalizeTypedOptionCode(" 210 ")).toBe("0210");
    expect(normalizeTypedOptionCode("lede")).toBe("LEDE");
    for (const text of ["abc", "21", "02100", "2-10", ""])
      expect(normalizeTypedOptionCode(text)).toBeNull();
  });

  it("splits at spaces, commas, semicolons, tabs and new lines", () => {
    expect(codes("210,240;245\t249\r\n255 , ;  0302\n")).toEqual([
      "0210",
      "0240",
      "0245",
      "0249",
      "0255",
      "0302"
    ]);
  });

  it("reads a list with names in two languages and keeps each code once", () => {
    expect(
      codes(
        "210 210 Dynamic Stability Control (dsc) Dünaamiline stabiilsuskontroll\n" +
          "0415 415 Sunblind for rear window Tagaklaasi päikesekardin\n" +
          "0502 502 Headlight washer system Esitulede pesurid"
      )
    ).toEqual(["0210", "0415", "0502"]);
  });

  it("ignores words without a digit and longer or shorter words", () => {
    expect(codes("LEDE Test dsc M3 12345 (210) 210/240 ÕÄ12")).toEqual([]);
    expect(codes("")).toEqual([]);
  });

  it("refuses more than 100 codes or 20,000 characters", () => {
    const list = (count: number) =>
      Array.from({ length: count }, (_, index) => String(1000 + index)).join(" ");
    expect(codes(list(100))).toHaveLength(100);
    expect(codes(list(101))).toBe("too_many_codes");
    expect(codes(`210${" ".repeat(19_997)}`)).toEqual(["0210"]);
    expect(codes(`210${" ".repeat(19_998)}`)).toBe("too_long");
  });

  it("validates a whole list by the rules of a single option", () => {
    const owner = { source: "owner" as const };
    expect(
      normalizeOptionInputs([
        { code: "210", name: null, ...owner },
        { code: "0210", name: "Second", ...owner },
        { code: "zz9", name: " Own  name ", ...owner }
      ])
    ).toEqual({
      ok: true,
      value: [
        { code: "0210", name: null, source: "owner" },
        { code: "0ZZ9", name: "Own name", source: "owner" }
      ]
    });
    expect(normalizeOptionInputs([{ code: "0ZZ9", name: null, ...owner }])).toEqual({
      ok: false,
      error: "option_name_required"
    });
    expect(
      normalizeOptionInputs(
        Array.from({ length: 101 }, () => ({ code: "0210", name: null, ...owner }))
      )
    ).toEqual({ ok: false, error: "too_many_options" });
  });
});

describe("the car's picture (M12i)", () => {
  it("mirrors only BMW's picture, and never on the Factory page", () => {
    for (const view of ["overview", "garage", "guest", "factory"] as const) {
      expect(vehicleImageMirrored("cardata_archive", view)).toBe(view !== "factory");
      expect(vehicleImageMirrored("owner", view)).toBe(false);
    }
  });

  it("names the picture by where it came from and who looks", () => {
    expect(vehicleImageAlt("cardata_archive", "overview", "M2")).toBe("BMW image of your M2");
    expect(vehicleImageAlt("owner", "factory", "M2")).toBe("Your picture of the M2");
    expect(vehicleImageAlt("cardata_archive", "guest", "M2")).toBe("BMW image of the M2");
    expect(vehicleImageAlt("owner", "guest", "M2")).toBe("Picture of the M2");
  });

  it("keeps the owner's own picture through an import", () => {
    const archive = mapCarDataArchive({ basicData: BASIC });
    const state: FactoryState = {
      ...stateAfter(archive, null),
      image: { attachmentId: "image", sha256: "own", linkCount: 1, source: "owner" }
    };
    for (const sha of ["archive", "own", null]) {
      const plan = planCarDataImport(archive, state, sha);
      expect(plan.image).toBe("kept_own");
      expect(plan.changes).toBe(false);
    }
  });
});

describe("hero summary", () => {
  it("summarizes a full specification", () => {
    const facts = [
      fact("brand", "BMW"),
      fact("model", "M2 Competition"),
      fact("series", "F87"),
      fact("type_code", "2U71"),
      fact("engine", "S55"),
      fact("power_kw", "302", "air_report"),
      fact("paint", "Long Beach Blue metallic", "cardata_archive", { code: "C16" }),
      fact("production_date", "2020-03-13"),
      fact("plant", "Leipzig", "owner")
    ];
    expect(factoryHeroSummary(facts, "M2")).toEqual({
      title: "BMW M2 Competition",
      meta: "F87 · 2U71 · S55 · 302 kW",
      paint: { value: "Long Beach Blue metallic", code: "C16" },
      built: "Built 13 Mar 2020 in Leipzig"
    });
  });

  it("shows only known parts of a partial specification", () => {
    expect(factoryHeroSummary([fact("engine", "S55"), fact("plant", "Leipzig")], "M2")).toEqual({
      title: "M2",
      meta: "S55",
      paint: null,
      built: "Built in Leipzig"
    });
    expect(factoryHeroSummary([fact("production_date", "2020-03-13")], "M2").built).toBe(
      "Built 13 Mar 2020"
    );
  });

  it("falls back to the vehicle's model without facts", () => {
    expect(factoryHeroSummary([], "M2 Competition")).toEqual({
      title: "M2 Competition",
      meta: null,
      paint: null,
      built: null
    });
  });
});

describe("fact validation and edits", () => {
  it("validates dates, whole numbers, text and codes", () => {
    expect(factValueValid("production_date", "2020-03-13")).toBe(true);
    expect(factValueValid("production_date", "2020-02-30")).toBe(false);
    expect(factValueValid("production_date", "13.03.2020")).toBe(false);
    expect(factValueValid("power_kw", "302")).toBe(true);
    expect(factValueValid("power_kw", "0")).toBe(false);
    expect(factValueValid("power_kw", "302.5")).toBe(false);
    expect(factValueValid("doors", "-2")).toBe(false);
    expect(factValueValid("plant", "x".repeat(120))).toBe(true);
    expect(factValueValid("plant", "x".repeat(121))).toBe(false);
    expect(factValueValid("plant", "")).toBe(false);
    expect(factCodeValid("C16")).toBe(true);
    expect(factCodeValid("x".repeat(11))).toBe(false);
    expect(customLabelValid("Key count")).toBe(true);
    expect(customLabelValid("x".repeat(41))).toBe(false);
    expect(customLabelValid("")).toBe(false);
  });

  it("shows power in kW and dates as day month year", () => {
    expect(factDisplayValue({ key: "power_kw", value: "302" })).toBe("302 kW");
    expect(factDisplayValue({ key: "warranty_start", value: "2020-05-04" })).toBe("4 May 2020");
  });

  const edit = (partial: Partial<FactEdit> & Pick<FactEdit, "key">): FactEdit => ({
    label: null,
    value: null,
    code: null,
    source: "owner",
    ...partial
  });

  it("replaces a CarData fact with the chosen source and deletes a cleared fact", () => {
    const paint = fact("paint", "Long Beach Blue metallic", "cardata_archive", { code: "C16" });
    const plant = fact("plant", "Leipzig", "owner");
    const result = planFactEdits(
      [paint, plant],
      [
        edit({ key: "paint", value: "Long Beach Blue", code: "C16", source: "air_report" }),
        edit({ key: "plant", value: null })
      ]
    );
    expect(result).toEqual({
      ok: true,
      value: {
        upserts: [
          {
            existingId: paint.id,
            key: "paint",
            label: null,
            value: "Long Beach Blue",
            code: "C16",
            source: "air_report"
          }
        ],
        deleteIds: [plant.id]
      }
    });
  });

  it("refuses duplicate custom labels, an eleventh custom fact and invalid values", () => {
    const customs = Array.from({ length: 10 }, (_, index) =>
      fact("custom", `Value ${index}`, "owner", { label: `Field ${index}` })
    );
    expect(
      planFactEdits(customs, [edit({ key: "custom", label: "Field 11", value: "x" })])
    ).toEqual({ ok: false, error: "too_many_custom_facts" });
    expect(
      planFactEdits(
        [],
        [
          edit({ key: "custom", label: "Keys", value: "2" }),
          edit({ key: "custom", label: "KEYS", value: "3" })
        ]
      )
    ).toEqual({ ok: false, error: "duplicate_fact_edit" });
    // A rename in one request: the old label is deleted, the new one added (still ten).
    const renamed = planFactEdits(customs, [
      edit({ key: "custom", label: "Field 0", value: null }),
      edit({ key: "custom", label: "Field X", value: "Value 0" })
    ]);
    expect(renamed.ok).toBe(true);
    expect(planFactEdits([], [edit({ key: "doors", value: "two" })])).toEqual({
      ok: false,
      error: "invalid_fact_value"
    });
    expect(planFactEdits([], [edit({ key: "custom", label: null, value: "x" })])).toEqual({
      ok: false,
      error: "invalid_custom_label"
    });
    expect(
      planFactEdits(
        [],
        [edit({ key: "plant", value: "Leipzig", source: "cardata_archive" as never })]
      )
    ).toEqual({ ok: false, error: "invalid_source" });
  });

  it("matches a custom fact by label ignoring case and changes nothing for identical edits", () => {
    const keys = fact("custom", "2", "owner", { label: "Keys" });
    expect(planFactEdits([keys], [edit({ key: "custom", label: "Keys", value: "2" })])).toEqual({
      ok: true,
      value: { upserts: [], deleteIds: [] }
    });
    const result = planFactEdits([keys], [edit({ key: "custom", label: "keys", value: "3" })]);
    expect(result.ok && result.value.upserts[0]?.existingId).toBe(keys.id);
  });

  it("builds the page groups with the VIN in Identification and hides empty groups", () => {
    const groups = factoryFactGroups(
      [
        fact("engine", "S55"),
        fact("custom", "2", "owner", { label: "Keys" }),
        fact("engine_number", "12345678", "air_report")
      ],
      "WBSYNTH0000000001"
    );
    expect(groups.map((group) => group.group)).toEqual([
      "engine_drivetrain",
      "identification",
      "other"
    ]);
    expect(groups[1]?.rows).toEqual([
      { key: "vin", label: "VIN", value: "WBSYNTH0000000001", code: null, source: null },
      {
        key: "engine_number",
        label: "Engine number",
        value: "12345678",
        code: null,
        source: "air_report"
      }
    ]);
    expect(groups[2]?.rows[0]).toMatchObject({ label: "Keys", value: "2", source: "owner" });
  });
});
