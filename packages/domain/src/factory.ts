/**
 * Milestone 10a — factory specification (ADR-022). Pure rules: the fact keys and their groups,
 * per-key validation, the BMW CarData archive value mapping, the import plan (preview and apply
 * share it), manual fact edits, the option code catalogue views and the hero summary. Nothing
 * here performs I/O.
 */
import {
  FACTORY_OPTION_GROUPS,
  FACTORY_OPTION_GROUP_LABELS,
  catalogueEntry,
  cataloguePosition,
  type FactoryOptionGroup
} from "./factory-options-catalogue";
import { isCalendarDate } from "./maintenance";
import { formatModificationDate } from "./modifications";

// ---------------------------------------------------------------------------------------------
// Sources, keys and groups

export const FACTORY_SOURCES = ["cardata_archive", "air_report", "owner"] as const;
export type FactorySource = (typeof FACTORY_SOURCES)[number];

/** The sources a user can choose for a fact or option entered by hand. */
export const MANUAL_FACTORY_SOURCES = ["air_report", "owner"] as const;
export type ManualFactorySource = (typeof MANUAL_FACTORY_SOURCES)[number];

/** Short source labels shown next to each row. */
export const FACTORY_SOURCE_LABELS: Record<FactorySource, string> = {
  cardata_archive: "CarData",
  air_report: "AIR",
  owner: "Own entry"
};

/** Source names in forms. */
export const FACTORY_SOURCE_NAMES: Record<FactorySource, string> = {
  cardata_archive: "BMW CarData archive",
  air_report: "BMW AIR report",
  owner: "Own entry"
};

export const FACTORY_FACT_KEYS = [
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
  "power_kw",
  "transmission",
  "drive",
  "fuel",
  "powertrain",
  "paint",
  "upholstery",
  "production_date",
  "plant",
  "first_delivery_date",
  "first_delivery_to",
  "warranty_start",
  "market_version",
  "engine_number",
  "transmission_number",
  /** A fact with the user's own label (Other group, at most 10 per vehicle). */
  "custom"
] as const;
export type FactoryFactKey = (typeof FACTORY_FACT_KEYS)[number];
export type StandardFactKey = Exclude<FactoryFactKey, "custom">;

export const FACTORY_FACT_GROUPS = [
  "vehicle",
  "engine_drivetrain",
  "colour_trim",
  "production",
  "identification",
  "other"
] as const;
export type FactoryFactGroup = (typeof FACTORY_FACT_GROUPS)[number];

export const FACTORY_FACT_GROUP_LABELS: Record<FactoryFactGroup, string> = {
  vehicle: "Vehicle",
  engine_drivetrain: "Engine and drivetrain",
  colour_trim: "Colour and trim",
  production: "Production",
  identification: "Identification",
  other: "Other"
};

type FactKind = "text" | "date" | "positive_integer";

export type FactoryFactDefinition = {
  key: StandardFactKey;
  label: string;
  group: FactoryFactGroup;
  kind: FactKind;
  /** The edit dialog offers a code field (paint and upholstery). */
  hasCode: boolean;
};

function definition(
  key: StandardFactKey,
  label: string,
  group: FactoryFactGroup,
  kind: FactKind = "text",
  hasCode = false
): FactoryFactDefinition {
  return { key, label, group, kind, hasCode };
}

/** Every standard fact in display order. */
export const FACTORY_FACT_DEFINITIONS: readonly FactoryFactDefinition[] = [
  definition("brand", "Brand", "vehicle"),
  definition("model", "Model", "vehicle"),
  definition("series", "Development series", "vehicle"),
  definition("type_code", "Type code", "vehicle"),
  definition("body", "Body", "vehicle"),
  definition("doors", "Doors", "vehicle", "positive_integer"),
  definition("steering", "Steering", "vehicle"),
  definition("head_unit", "Head unit", "vehicle"),
  definition("navigation", "Navigation", "vehicle"),
  definition("sunroof", "Sunroof", "vehicle"),
  definition("engine", "Engine", "engine_drivetrain"),
  definition("power_kw", "Power", "engine_drivetrain", "positive_integer"),
  definition("transmission", "Transmission", "engine_drivetrain"),
  definition("drive", "Drive", "engine_drivetrain"),
  definition("fuel", "Fuel", "engine_drivetrain"),
  definition("powertrain", "Powertrain", "engine_drivetrain"),
  definition("paint", "Paint", "colour_trim", "text", true),
  definition("upholstery", "Upholstery", "colour_trim", "text", true),
  definition("production_date", "Production date", "production", "date"),
  definition("plant", "Plant", "production"),
  definition("first_delivery_date", "First delivery", "production", "date"),
  definition("first_delivery_to", "Delivered to", "production"),
  definition("warranty_start", "Warranty start", "production", "date"),
  definition("market_version", "Market version", "production"),
  definition("engine_number", "Engine number", "identification"),
  definition("transmission_number", "Transmission number", "identification")
];

const DEFINITIONS = new Map(FACTORY_FACT_DEFINITIONS.map((entry) => [entry.key, entry]));

export function factDefinition(key: StandardFactKey): FactoryFactDefinition {
  const found = DEFINITIONS.get(key);
  if (!found) throw new Error(`Unknown factory fact key: ${key}`);
  return found;
}

export function isFactoryFactKey(value: string): value is FactoryFactKey {
  return (FACTORY_FACT_KEYS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// Limits and records

export const FACT_VALUE_MAX_LENGTH = 120;
export const FACT_CODE_MAX_LENGTH = 10;
export const FACT_RAW_VALUE_MAX_LENGTH = 200;
export const CUSTOM_FACT_LABEL_MAX_LENGTH = 40;
export const CUSTOM_FACTS_MAX = 10;
export const OPTION_NAME_MAX_LENGTH = 120;
/** The CarData archive upload limit, enforced while the request body streams. */
export const CARDATA_ARCHIVE_MAX_BYTES = 5 * 1024 * 1024;
export const OPTION_CODE_PATTERN = /^[0-9A-Z]{4}$/;

export type FactoryFactRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  key: FactoryFactKey;
  /** Only custom facts have a label. */
  label: string | null;
  /** Display text as stored (a date is YYYY-MM-DD, power and doors a whole number). */
  value: string;
  code: string | null;
  /** The source's original text (imports only). */
  rawValue: string | null;
  source: FactorySource;
  createdAt: Date;
  updatedAt: Date;
};

export type FactoryOptionRecord = {
  id: string;
  ownerId: string;
  vehicleId: string;
  code: string;
  nameOverride: string | null;
  source: FactorySource;
  createdAt: Date;
  updatedAt: Date;
};

/** Where the car's picture came from: BMW's CarData archive, or the owner's own upload (M12i). */
export const VEHICLE_IMAGE_SOURCES = ["cardata_archive", "owner"] as const;
export type VehicleImageSource = (typeof VEHICLE_IMAGE_SOURCES)[number];

/** The vehicle image link, if any: the attachment, its checksum and how many links it has. */
export type FactoryImageInfo = {
  attachmentId: string;
  sha256: string;
  linkCount: number;
  source: VehicleImageSource;
};

export type FactoryState = {
  facts: FactoryFactRecord[];
  options: FactoryOptionRecord[];
  image: FactoryImageInfo | null;
};

export type FactoryFieldError =
  | "invalid_fact_key"
  | "invalid_fact_value"
  | "invalid_fact_code"
  | "invalid_custom_label"
  | "duplicate_custom_label"
  | "duplicate_fact_edit"
  | "too_many_custom_facts"
  | "invalid_source"
  | "invalid_option_code"
  | "invalid_option_name"
  | "too_many_options"
  | "option_name_required";

// ---------------------------------------------------------------------------------------------
// Text rules

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/** Collapses whitespace runs to one space and trims; `null` for nothing. */
export function cleanFactoryText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned === "" ? null : cleaned;
}

function characters(value: string): number {
  return [...value].length;
}

function boundedText(value: string, maximum: number): boolean {
  return (
    characters(value) >= 1 &&
    characters(value) <= maximum &&
    value === value.trim() &&
    !CONTROL_CHARACTERS.test(value)
  );
}

/** Whether a value is valid for the fact key: dates are YYYY-MM-DD, power and doors positive. */
export function factValueValid(key: FactoryFactKey, value: string): boolean {
  if (!boundedText(value, FACT_VALUE_MAX_LENGTH)) return false;
  if (key === "custom") return true;
  const kind = factDefinition(key).kind;
  if (kind === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value) && isCalendarDate(value);
  if (kind === "positive_integer") return /^[1-9]\d{0,5}$/.test(value);
  return true;
}

export function factCodeValid(code: string): boolean {
  return boundedText(code, FACT_CODE_MAX_LENGTH);
}

export function customLabelValid(label: string): boolean {
  return boundedText(label, CUSTOM_FACT_LABEL_MAX_LENGTH);
}

/** Upper-cases and trims an option code; `null` when it is not four characters 0–9/A–Z. */
export function normalizeOptionCode(input: string): string | null {
  const code = input.trim().toUpperCase();
  return OPTION_CODE_PATTERN.test(code) ? code : null;
}

/**
 * An option code as a person types or pastes it (M12i): older build sheets leave out the leading
 * zero, so "210" is 0210. Three letters without a digit are a word, not a code.
 */
export function normalizeTypedOptionCode(input: string): string | null {
  const code = input.trim().toUpperCase();
  return normalizeOptionCode(/^[0-9A-Z]{3}$/.test(code) && /\d/.test(code) ? `0${code}` : code);
}

export const OPTION_LIST_MAX_CODES = 100;
export const OPTION_LIST_MAX_CHARACTERS = 20_000;

export type OptionListResult =
  { ok: true; codes: string[] } | { ok: false; error: "too_long" | "too_many_codes" };

/**
 * The option codes in a pasted text (M12i), each once and in the text's order: every word of three
 * or four letters or digits with at least one digit. All other words are ignored, so a list copied
 * from a website with names in any language works.
 */
export function readOptionCodes(text: string): OptionListResult {
  if (text.length > OPTION_LIST_MAX_CHARACTERS) return { ok: false, error: "too_long" };
  const codes = new Set<string>();
  for (const word of text.split(/[\s,;]+/)) {
    const code = /\d/.test(word) ? normalizeTypedOptionCode(word) : null;
    if (code) codes.add(code);
  }
  if (codes.size > OPTION_LIST_MAX_CODES) return { ok: false, error: "too_many_codes" };
  return { ok: true, codes: [...codes] };
}

export function optionNameValid(name: string): boolean {
  return boundedText(name, OPTION_NAME_MAX_LENGTH);
}

// ---------------------------------------------------------------------------------------------
// Display

/** "302 kW" for power, "13 Mar 2020" for dates, the stored text otherwise. */
export function factDisplayValue(fact: Pick<FactoryFactRecord, "key" | "value">): string {
  if (fact.key === "custom") return fact.value;
  const kind = factDefinition(fact.key).kind;
  if (fact.key === "power_kw") return `${fact.value} kW`;
  if (kind === "date" && isCalendarDate(fact.value))
    return formatModificationDate(fact.value, "exact");
  return fact.value;
}

export function factLabel(fact: Pick<FactoryFactRecord, "key" | "label">): string {
  return fact.key === "custom" ? (fact.label ?? "") : factDefinition(fact.key).label;
}

export type FactoryFactRow = {
  key: FactoryFactKey | "vin";
  label: string;
  /** Display text ("302 kW", "13 Mar 2020"). */
  value: string;
  code: string | null;
  /** `null` for the VIN, which comes from My Garage. */
  source: FactorySource | null;
};

export type FactoryFactGroupView = {
  group: FactoryFactGroup;
  label: string;
  rows: FactoryFactRow[];
};

/**
 * The page's fact cards in order; empty groups are omitted and unknown facts are not listed.
 * Identification also shows the vehicle's VIN (read-only, not a fact). Custom facts keep their
 * creation order.
 */
export function factoryFactGroups(
  facts: readonly FactoryFactRecord[],
  vin: string | null
): FactoryFactGroupView[] {
  const byKey = new Map(facts.filter((fact) => fact.key !== "custom").map((f) => [f.key, f]));
  const customs = facts
    .filter((fact) => fact.key === "custom")
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const row = (fact: FactoryFactRecord): FactoryFactRow => ({
    key: fact.key,
    label: factLabel(fact),
    value: factDisplayValue(fact),
    code: fact.code,
    source: fact.source
  });
  return FACTORY_FACT_GROUPS.map((group) => {
    const rows: FactoryFactRow[] = [];
    if (group === "identification" && vin)
      rows.push({ key: "vin", label: "VIN", value: vin, code: null, source: null });
    if (group === "other") rows.push(...customs.map(row));
    else
      for (const entry of FACTORY_FACT_DEFINITIONS) {
        const fact = entry.group === group ? byKey.get(entry.key) : undefined;
        if (fact) rows.push(row(fact));
      }
    return { group, label: FACTORY_FACT_GROUP_LABELS[group], rows };
  }).filter((group) => group.rows.length > 0);
}

// ---------------------------------------------------------------------------------------------
// Option codes

export type FactoryOptionView = {
  code: string;
  /** The shown name: the override, else the catalogue name; `null` = "Name not known". */
  name: string | null;
  catalogueName: string | null;
  /** BMW's verbatim wording when the catalogue tidies it. */
  bmwName: string | null;
  nameOverride: string | null;
  group: FactoryOptionGroup;
  source: FactorySource;
};

export function factoryOptionView(
  record: Pick<FactoryOptionRecord, "code" | "nameOverride" | "source">
): FactoryOptionView {
  const entry = catalogueEntry(record.code);
  return {
    code: record.code,
    name: record.nameOverride ?? entry?.name ?? null,
    catalogueName: entry?.name ?? null,
    bmwName: entry?.bmwName ?? null,
    nameOverride: record.nameOverride,
    group: entry?.group ?? "other",
    source: record.source
  };
}

export type FactoryOptionGroupView = {
  group: FactoryOptionGroup;
  label: string;
  options: FactoryOptionView[];
};

/**
 * Options grouped in the page order; within a group catalogue order, then unknown codes by code.
 * Empty groups are omitted.
 */
export function groupFactoryOptions(
  options: readonly FactoryOptionView[]
): FactoryOptionGroupView[] {
  const order = (option: FactoryOptionView) => cataloguePosition(option.code) ?? Infinity;
  return FACTORY_OPTION_GROUPS.map((group) => ({
    group,
    label: FACTORY_OPTION_GROUP_LABELS[group],
    options: options
      .filter((option) => option.group === group)
      .sort((a, b) => order(a) - order(b) || a.code.localeCompare(b.code))
  })).filter((group) => group.options.length > 0);
}

/** Case-insensitive search over the code, the shown name, the catalogue name and BMW's wording. */
export function optionMatchesQuery(option: FactoryOptionView, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase("en");
  if (needle === "") return true;
  return [option.code, option.name, option.catalogueName, option.bmwName].some(
    (text) => text !== null && text.toLocaleLowerCase("en").includes(needle)
  );
}

export type OptionInput = { code: string; name: string | null; source: ManualFactorySource };

/**
 * Validates a hand-added option: a code (three characters get a leading zero), and a name that is
 * required only for a code outside the catalogue. A name equal to the catalogue name is stored as
 * no override.
 */
export function normalizeOptionInput(
  input: OptionInput
): { ok: true; value: OptionInput } | { ok: false; error: FactoryFieldError } {
  const code = normalizeTypedOptionCode(input.code);
  if (!code) return { ok: false, error: "invalid_option_code" };
  if (!(MANUAL_FACTORY_SOURCES as readonly string[]).includes(input.source))
    return { ok: false, error: "invalid_source" };
  const name = cleanFactoryText(input.name);
  if (name !== null && !optionNameValid(name)) return { ok: false, error: "invalid_option_name" };
  const entry = catalogueEntry(code);
  if (!entry && name === null) return { ok: false, error: "option_name_required" };
  return {
    ok: true,
    value: { code, name: entry && name === entry.name ? null : name, source: input.source }
  };
}

/**
 * Validates a list of hand-added options (M12i) by the same rules. A code that comes twice counts
 * once, with its first name.
 */
export function normalizeOptionInputs(
  inputs: readonly OptionInput[]
): { ok: true; value: OptionInput[] } | { ok: false; error: FactoryFieldError } {
  if (inputs.length > OPTION_LIST_MAX_CODES) return { ok: false, error: "too_many_options" };
  const byCode = new Map<string, OptionInput>();
  for (const input of inputs) {
    const option = normalizeOptionInput(input);
    if (!option.ok) return option;
    if (!byCode.has(option.value.code)) byCode.set(option.value.code, option.value);
  }
  return { ok: true, value: [...byCode.values()] };
}

// ---------------------------------------------------------------------------------------------
// The car's picture (M12i, ADR-033)

/** Where the picture is shown: the Overview, My Garage (and Data), a guest page, or this page. */
export type VehicleImageView = "overview" | "garage" | "guest" | "factory";

/**
 * Whether a view mirrors the picture. BMW's picture has the nose on the right and is turned around
 * everywhere but on the Factory page (owner decision, M10a). An own picture never is: its plate and
 * badges would read backwards.
 */
export function vehicleImageMirrored(source: VehicleImageSource, view: VehicleImageView): boolean {
  return source === "cardata_archive" && view !== "factory";
}

/** The picture's alternative text; a guest isn't the car's owner. */
export function vehicleImageAlt(
  source: VehicleImageSource,
  view: VehicleImageView,
  model: string
): string {
  if (view === "guest")
    return source === "owner" ? `Picture of the ${model}` : `BMW image of the ${model}`;
  return source === "owner" ? `Your picture of the ${model}` : `BMW image of your ${model}`;
}

// ---------------------------------------------------------------------------------------------
// Manual fact edits

export type FactEdit = {
  key: FactoryFactKey;
  /** Required for custom facts (identifies them, case-insensitively); ignored otherwise. */
  label: string | null;
  /** `null` deletes the fact. */
  value: string | null;
  code: string | null;
  source: ManualFactorySource;
};

export function normalizeFactEdit(edit: FactEdit): FactEdit {
  return {
    key: edit.key,
    label: edit.key === "custom" ? cleanFactoryText(edit.label) : null,
    value: cleanFactoryText(edit.value),
    code: cleanFactoryText(edit.code),
    source: edit.source
  };
}

/** Field rules of a batch of (normalized) edits, before they meet the stored facts. */
export function factEditsError(edits: readonly FactEdit[]): FactoryFieldError | null {
  const seen = new Set<string>();
  for (const edit of edits) {
    if (!isFactoryFactKey(edit.key)) return "invalid_fact_key";
    if (!(MANUAL_FACTORY_SOURCES as readonly string[]).includes(edit.source))
      return "invalid_source";
    if (edit.key === "custom" && (edit.label === null || !customLabelValid(edit.label)))
      return "invalid_custom_label";
    const identity =
      edit.key === "custom" ? `custom:${(edit.label ?? "").toLocaleLowerCase("en")}` : edit.key;
    if (seen.has(identity)) return "duplicate_fact_edit";
    seen.add(identity);
    if (edit.value !== null && !factValueValid(edit.key, edit.value)) return "invalid_fact_value";
    if (edit.code !== null && !factCodeValid(edit.code)) return "invalid_fact_code";
  }
  return null;
}

export type FactUpsert = {
  /** The stored fact this edit replaces, or `null` for a new fact. */
  existingId: string | null;
  key: FactoryFactKey;
  label: string | null;
  value: string;
  code: string | null;
  source: ManualFactorySource;
};

export type FactEditPlan = { upserts: FactUpsert[]; deleteIds: string[] };

function sameLabel(a: string | null, b: string | null): boolean {
  return (a ?? "").toLocaleLowerCase("en") === (b ?? "").toLocaleLowerCase("en");
}

/**
 * Applies validated edits to the stored facts: a value replaces the fact (its source becomes
 * the chosen manual source and the import text is dropped), `null` deletes it, and an edit
 * identical to the stored fact changes nothing. Custom facts are matched by label ignoring case;
 * at most 10 may remain.
 */
export function planFactEdits(
  current: readonly FactoryFactRecord[],
  edits: readonly FactEdit[]
): { ok: true; value: FactEditPlan } | { ok: false; error: FactoryFieldError } {
  const fieldError = factEditsError(edits);
  if (fieldError) return { ok: false, error: fieldError };
  const upserts: FactUpsert[] = [];
  const deleteIds: string[] = [];
  for (const edit of edits) {
    const existing = current.find((fact) =>
      edit.key === "custom"
        ? fact.key === "custom" && sameLabel(fact.label, edit.label)
        : fact.key === edit.key
    );
    if (edit.value === null) {
      if (existing) deleteIds.push(existing.id);
      continue;
    }
    if (
      existing &&
      existing.value === edit.value &&
      existing.code === edit.code &&
      existing.source === edit.source &&
      (edit.key !== "custom" || existing.label === edit.label)
    )
      continue;
    upserts.push({
      existingId: existing?.id ?? null,
      key: edit.key,
      label: edit.key === "custom" ? edit.label : null,
      value: edit.value,
      code: edit.code,
      source: edit.source
    });
  }
  const customsAfter =
    current.filter((fact) => fact.key === "custom" && !deleteIds.includes(fact.id)).length +
    upserts.filter((upsert) => upsert.key === "custom" && upsert.existingId === null).length;
  if (customsAfter > CUSTOM_FACTS_MAX) return { ok: false, error: "too_many_custom_facts" };
  return { ok: true, value: { upserts, deleteIds } };
}

// ---------------------------------------------------------------------------------------------
// BMW CarData archive

/** One `<telematicValue>` of `basicVehicleData`. */
export type CarDataBasicValue = { name: string; value: string };

/**
 * What the parser returns: only the root VIN, the basic vehicle data and the decoded vehicle
 * image. Nothing else of the archive (location, fault memory, contracts…) ever leaves the parser.
 */
export type ParsedCarDataArchive = {
  vin: string;
  basicData: CarDataBasicValue[];
  image: Uint8Array | null;
};

export type CarDataArchiveParseResult =
  { ok: true; value: ParsedCarDataArchive } | { ok: false; error: "invalid_archive" };

export interface CarDataArchiveParserPort {
  parse(bytes: Uint8Array): CarDataArchiveParseResult;
}

export type ArchiveFact = {
  key: StandardFactKey;
  value: string;
  code: string | null;
  /** BMW's original text. */
  rawValue: string;
};

export type MappedCarDataArchive = {
  facts: ArchiveFact[];
  /** Upper-case, unique, in archive order. */
  optionCodes: string[];
  /** Tokens of the option list that are not four-character codes. */
  ignoredOptionTokens: number;
  /** Mapped values that do not fit their fact (for example a malformed date). */
  skippedValues: number;
};

function lookup(map: Record<string, string>): (raw: string) => string {
  return (raw) => map[raw] ?? raw;
}

function yesNo(raw: string): string {
  const lower = raw.toLowerCase();
  return lower === "true" ? "Yes" : lower === "false" ? "No" : raw;
}

/** The date part of "2020-03-13T00:00:00.000+0000" (or a bare date); unparseable stays raw. */
export function archiveDatePart(raw: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(raw);
  return match?.[1] ?? raw;
}

/** "LONG BEACH BLUE METALLIC" → "Long Beach Blue metallic". */
export function paintDisplayName(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((word) =>
      word.toLowerCase() === "metallic"
        ? "metallic"
        : word
            .toLowerCase()
            .split("-")
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join("-")
    )
    .join(" ");
}

/**
 * The basic-data names MBoard reads, with the only value mappings it applies (owner decision).
 * Any other value is stored as BMW wrote it. "Country code" (the current market, not a factory
 * fact) and the SIM activation status are deliberately ignored.
 */
const ARCHIVE_FACT_MAPPINGS: ReadonlyArray<{
  name: string;
  key: StandardFactKey;
  map?: (raw: string) => string;
}> = [
  { name: "Brand", key: "brand" },
  { name: "Model name", key: "model" },
  { name: "Development series", key: "series" },
  { name: "Model key", key: "type_code" },
  { name: "Body type", key: "body" },
  { name: "Number of doors", key: "doors" },
  {
    name: "Steering",
    key: "steering",
    map: lookup({ LL: "Left-hand drive", RL: "Right-hand drive" })
  },
  { name: "Headunit", key: "head_unit", map: lookup({ NBTEVO: "NBT Evo" }) },
  { name: "Navigation system", key: "navigation", map: yesNo },
  { name: "Sun roof", key: "sunroof", map: yesNo },
  { name: "Engine", key: "engine" },
  { name: "Propulsion type", key: "fuel", map: lookup({ BE: "Petrol" }) },
  { name: "Drive train", key: "powertrain", map: lookup({ CONV: "Combustion" }) },
  { name: "Construction date", key: "production_date", map: archiveDatePart }
];

const OPTION_LIST_NAME = "List of optional equipment";
const PAINT_NAME = "Colour description";
const PAINT_CODE_NAME = "Colour code raw";

function basicValue(values: readonly CarDataBasicValue[], name: string): string | null {
  const wanted = name.toLowerCase();
  const found = values.find((entry) => entry.name.trim().toLowerCase() === wanted);
  return cleanFactoryText(found?.value);
}

/** Maps the parsed basic vehicle data to facts and option codes. */
export function mapCarDataArchive(
  parsed: Pick<ParsedCarDataArchive, "basicData">
): MappedCarDataArchive {
  const facts: ArchiveFact[] = [];
  let skippedValues = 0;
  const add = (key: StandardFactKey, value: string, code: string | null, rawValue: string) => {
    if (
      factValueValid(key, value) &&
      (code === null || factCodeValid(code)) &&
      characters(rawValue) <= FACT_RAW_VALUE_MAX_LENGTH
    )
      facts.push({ key, value, code, rawValue });
    else skippedValues += 1;
  };
  for (const mapping of ARCHIVE_FACT_MAPPINGS) {
    const raw = basicValue(parsed.basicData, mapping.name);
    if (raw !== null) add(mapping.key, mapping.map ? mapping.map(raw) : raw, null, raw);
  }
  const paint = basicValue(parsed.basicData, PAINT_NAME);
  if (paint !== null)
    add("paint", paintDisplayName(paint), basicValue(parsed.basicData, PAINT_CODE_NAME), paint);

  const optionCodes: string[] = [];
  let ignoredOptionTokens = 0;
  const list = basicValue(parsed.basicData, OPTION_LIST_NAME);
  for (const token of list ? list.split(/[\s,;]+/) : []) {
    if (token === "") continue;
    const code = normalizeOptionCode(token);
    if (!code) ignoredOptionTokens += 1;
    else if (!optionCodes.includes(code)) optionCodes.push(code);
  }
  const order = (fact: ArchiveFact) =>
    FACTORY_FACT_DEFINITIONS.findIndex((d) => d.key === fact.key);
  facts.sort((a, b) => order(a) - order(b));
  return { facts, optionCodes, ignoredOptionTokens, skippedValues };
}

/** VINs compare trimmed and case-insensitively. */
export function sameVin(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

// ---------------------------------------------------------------------------------------------
// Import plan (preview and apply share it)

export type PlannedFactValue = { value: string; code: string | null };

export type ImportFactChange =
  | { kind: "set"; key: StandardFactKey; label: string; after: PlannedFactValue; rawValue: string }
  | {
      kind: "changed";
      key: StandardFactKey;
      label: string;
      before: PlannedFactValue;
      after: PlannedFactValue;
      rawValue: string;
    }
  | {
      /** The user's own entry stays; the archive value is only shown. */
      kind: "kept";
      key: StandardFactKey;
      label: string;
      current: PlannedFactValue & { source: ManualFactorySource };
      archive: PlannedFactValue;
    };

export type ImportImageChange =
  | "new"
  | "replaced"
  | "unchanged"
  | "not_in_archive"
  /** The owner's own picture stays, as facts entered by hand do (M12i). */
  | "kept_own";

export type ImportPlan = {
  facts: ImportFactChange[];
  /** Archive facts already stored with the same CarData value. */
  unchangedFacts: number;
  skippedValues: number;
  options: {
    added: string[];
    removed: string[];
    /** Archive codes already stored from an earlier import. */
    unchanged: number;
    /** Archive codes already entered by hand (they keep their source). */
    keptManual: number;
    ignoredTokens: number;
  };
  image: ImportImageChange;
  /** Whether applying changes anything. */
  changes: boolean;
};

function planned(fact: Pick<FactoryFactRecord, "value" | "code">): PlannedFactValue {
  return { value: fact.value, code: fact.code };
}

/**
 * The import plan: archive facts set new or update facts whose current source is the archive;
 * hand-entered facts are kept. Archive codes missing from the options are added and archive
 * options no longer in the archive are removed; hand-entered options are never touched. The
 * image is replaced when its processed checksum differs; without an image the current one stays,
 * and the owner's own picture always does.
 * Applying the same archive again plans no change.
 */
export function planCarDataImport(
  archive: MappedCarDataArchive,
  state: Pick<FactoryState, "facts" | "options"> & {
    image: Pick<FactoryImageInfo, "sha256" | "source"> | null;
  },
  imageSha256: string | null
): ImportPlan {
  const facts: ImportFactChange[] = [];
  let unchangedFacts = 0;
  for (const fact of archive.facts) {
    const label = factDefinition(fact.key).label;
    const after = { value: fact.value, code: fact.code };
    const existing = state.facts.find((stored) => stored.key === fact.key);
    if (!existing)
      facts.push({ kind: "set", key: fact.key, label, after, rawValue: fact.rawValue });
    else if (existing.source !== "cardata_archive")
      facts.push({
        kind: "kept",
        key: fact.key,
        label,
        current: { ...planned(existing), source: existing.source },
        archive: after
      });
    else if (
      existing.value === fact.value &&
      existing.code === fact.code &&
      existing.rawValue === fact.rawValue
    )
      unchangedFacts += 1;
    else
      facts.push({
        kind: "changed",
        key: fact.key,
        label,
        before: planned(existing),
        after,
        rawValue: fact.rawValue
      });
  }

  const codes = new Set(archive.optionCodes);
  const stored = new Map(state.options.map((option) => [option.code, option]));
  const added = archive.optionCodes.filter((code) => !stored.has(code));
  let unchanged = 0;
  let keptManual = 0;
  for (const code of archive.optionCodes) {
    const option = stored.get(code);
    if (option?.source === "cardata_archive") unchanged += 1;
    else if (option) keptManual += 1;
  }
  const removed = state.options
    .filter((option) => option.source === "cardata_archive" && !codes.has(option.code))
    .map((option) => option.code)
    .sort();

  const image: ImportImageChange =
    state.image?.source === "owner"
      ? "kept_own"
      : imageSha256 === null
        ? "not_in_archive"
        : state.image === null
          ? "new"
          : state.image.sha256 === imageSha256
            ? "unchanged"
            : "replaced";

  return {
    facts,
    unchangedFacts,
    skippedValues: archive.skippedValues,
    options: { added, removed, unchanged, keptManual, ignoredTokens: archive.ignoredOptionTokens },
    image,
    changes:
      facts.some((change) => change.kind !== "kept") ||
      added.length > 0 ||
      removed.length > 0 ||
      image === "new" ||
      image === "replaced"
  };
}

/** Counts for audit summaries and the apply result (no names, values or codes). */
export function importPlanCounts(plan: ImportPlan) {
  return {
    factsSet: plan.facts.filter((change) => change.kind === "set").length,
    factsChanged: plan.facts.filter((change) => change.kind === "changed").length,
    factsKept: plan.facts.filter((change) => change.kind === "kept").length,
    optionsAdded: plan.options.added.length,
    optionsRemoved: plan.options.removed.length,
    image: plan.image
  };
}

// ---------------------------------------------------------------------------------------------
// Hero summary (Factory Specification and Overview)

export type FactoryHeroSummary = {
  /** "BMW M2 Competition", or the vehicle's model without a model fact. */
  title: string;
  /** "F87 · 2U71 · S55 · 302 kW" (known parts only). */
  meta: string | null;
  /** The paint as text; there is no colour value (owner decision: no swatch). */
  paint: { value: string; code: string | null } | null;
  /** "Built 13 Mar 2020 in Leipzig", "Built 13 Mar 2020" or "Built in Leipzig". */
  built: string | null;
};

export function factoryHeroSummary(
  facts: ReadonlyArray<Pick<FactoryFactRecord, "key" | "value" | "code">>,
  vehicleModel: string
): FactoryHeroSummary {
  const get = (key: StandardFactKey) => facts.find((fact) => fact.key === key) ?? null;
  const model = get("model")?.value ?? null;
  const brand = get("brand")?.value ?? null;
  const title = model ? [brand, model].filter(Boolean).join(" ") : vehicleModel;
  const power = get("power_kw");
  const metaParts = [
    get("series")?.value,
    get("type_code")?.value,
    get("engine")?.value,
    power ? factDisplayValue(power) : undefined
  ].filter((part): part is string => Boolean(part));
  const paint = get("paint");
  const production = get("production_date")?.value ?? null;
  const date =
    production && isCalendarDate(production) ? formatModificationDate(production, "exact") : null;
  const plant = get("plant")?.value ?? null;
  const built =
    date || plant ? ["Built", date, plant ? `in ${plant}` : null].filter(Boolean).join(" ") : null;
  return {
    title,
    meta: metaParts.length > 0 ? metaParts.join(" · ") : null,
    paint: paint ? { value: paint.value, code: paint.code } : null,
    built
  };
}
