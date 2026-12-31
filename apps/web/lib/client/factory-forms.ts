/**
 * Milestone 10a — request shaping for the Factory Specification dialogs. The server stays
 * authoritative (validation, ownership, protected facts); these helpers turn the edit dialog's
 * drafts into the documented PATCH body and send the archive upload.
 */
import {
  ATTACHMENT_MAX_BYTES,
  FACTORY_FACT_DEFINITIONS,
  OPTION_LIST_MAX_CHARACTERS,
  OPTION_LIST_MAX_CODES,
  catalogueEntry,
  readOptionCodes,
  type FactoryOptionView,
  type FactoryFactKey,
  type FactorySource,
  type ImportPlan,
  type ManualFactorySource,
  type StandardFactKey
} from "@mboard/domain";

import { vehicleApiPath, type Parsed } from "./maintenance-forms";

/** A stored fact as the page passes it to the edit dialog. */
export type FactSnapshot = {
  key: FactoryFactKey;
  label: string | null;
  value: string;
  code: string | null;
  source: FactorySource;
};

export type StandardFactDraft = {
  key: StandardFactKey;
  value: string;
  code: string;
  /** The stored source until the user edits the value; then a manual source. */
  source: FactorySource;
};

export type CustomFactDraft = {
  /** Client-only key for React lists. */
  draftKey: string;
  /** The stored label (identifies the stored fact), or `null` for a new field. */
  originalLabel: string | null;
  label: string;
  value: string;
  source: FactorySource;
};

export type FactsDraft = { standard: StandardFactDraft[]; custom: CustomFactDraft[] };

let customCounter = 0;
export function newCustomDraftKey(): string {
  customCounter += 1;
  return `custom-${customCounter}`;
}

export function factsDraft(facts: readonly FactSnapshot[]): FactsDraft {
  const byKey = new Map(facts.filter((fact) => fact.key !== "custom").map((f) => [f.key, f]));
  return {
    standard: FACTORY_FACT_DEFINITIONS.map((definition) => {
      const stored = byKey.get(definition.key);
      return {
        key: definition.key,
        value: stored?.value ?? "",
        code: stored?.code ?? "",
        source: stored?.source ?? "owner"
      };
    }),
    custom: facts
      .filter((fact) => fact.key === "custom")
      .map((fact) => ({
        draftKey: newCustomDraftKey(),
        originalLabel: fact.label,
        label: fact.label ?? "",
        value: fact.value,
        source: fact.source
      }))
  };
}

/** The source to save with an edited value: a CarData value edited by hand becomes your entry. */
export function sourceAfterEdit(source: FactorySource): FactorySource {
  return source === "cardata_archive" ? "owner" : source;
}

export type FactEditBody = {
  key: FactoryFactKey;
  label?: string;
  value: string | null;
  code?: string | null;
  source: ManualFactorySource;
};

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const orNull = (text: string) => (clean(text) === "" ? null : clean(text));
const manual = (source: FactorySource): ManualFactorySource =>
  source === "air_report" ? "air_report" : "owner";

/**
 * Only changed facts are sent, so unchanged CarData facts keep their source. A cleared value
 * deletes the fact. Own fields are matched by label (case-insensitively): a renamed field is
 * removed and added again, in one request.
 */
export function factEditsBody(
  initial: readonly FactSnapshot[],
  draft: FactsDraft
): Parsed<FactEditBody[]> {
  const edits: FactEditBody[] = [];
  for (const fact of draft.standard) {
    const stored = initial.find((entry) => entry.key === fact.key) ?? null;
    const value = orNull(fact.value);
    const code = orNull(fact.code);
    if (!stored) {
      if (value !== null) edits.push({ key: fact.key, value, code, source: manual(fact.source) });
      continue;
    }
    if (value === null) {
      edits.push({ key: fact.key, value: null, source: manual(stored.source) });
      continue;
    }
    const changed = value !== stored.value || code !== stored.code || fact.source !== stored.source;
    if (changed) edits.push({ key: fact.key, value, code, source: manual(fact.source) });
  }

  const finals = draft.custom
    .map((field) => ({ ...field, label: clean(field.label), value: orNull(field.value) }))
    .filter((field) => field.label !== "" || field.value !== null);
  for (const field of finals) {
    if (field.label === "") return { ok: false, message: "Give each own field a label." };
    if (field.value === null)
      return { ok: false, message: `Enter a value for “${field.label}”, or remove the field.` };
  }
  const seen = new Set<string>();
  for (const field of finals) {
    const lower = field.label.toLocaleLowerCase("en");
    if (seen.has(lower))
      return { ok: false, message: "Two own fields cannot have the same label." };
    seen.add(lower);
  }
  const storedCustom = initial.filter((fact) => fact.key === "custom");
  const finalByLabel = new Map(finals.map((f) => [f.label.toLocaleLowerCase("en"), f]));
  for (const stored of storedCustom) {
    const label = stored.label ?? "";
    const next = finalByLabel.get(label.toLocaleLowerCase("en"));
    if (!next) edits.push({ key: "custom", label, value: null, source: manual(stored.source) });
    else if (next.value !== stored.value || next.source !== stored.source || next.label !== label)
      edits.push({
        key: "custom",
        label: next.label,
        value: next.value,
        source: manual(next.source)
      });
  }
  const storedLabels = new Set(
    storedCustom.map((fact) => (fact.label ?? "").toLocaleLowerCase("en"))
  );
  for (const field of finals)
    if (!storedLabels.has(field.label.toLocaleLowerCase("en")))
      edits.push({
        key: "custom",
        label: field.label,
        value: field.value,
        source: manual(field.source)
      });
  return { ok: true, value: edits };
}

export type ImportResponse = { plan: ImportPlan };

export type ArchiveResult = UploadResult<ImportResponse>;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

type UploadResult<T> =
  { ok: true; data: T } | { ok: false; status: number; code: string; message: string };

/** Sends one file as the multipart field `file` of a factory specification route. */
async function sendFile<T>(
  url: string,
  file: Blob,
  failed: string,
  fetchImplementation: FetchLike
): Promise<UploadResult<T>> {
  const form = new FormData();
  form.set("file", file);
  let response: Response;
  try {
    response = await fetchImplementation(url, { method: "POST", body: form });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network",
      message: "The file could not be sent. Check your connection and try again."
    };
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    error?: { code?: string; message?: string };
  } | null;
  if (!response.ok || !payload?.data)
    return {
      ok: false,
      status: response.status,
      code: payload?.error?.code ?? "error",
      message:
        response.status === 401 ? "Sign in again to continue." : (payload?.error?.message ?? failed)
    };
  return { ok: true, data: payload.data };
}

/** Sends the archive for a preview or to apply it. */
export function sendArchive(
  vehicleId: string,
  file: Blob,
  mode: "preview" | "apply",
  fetchImplementation: FetchLike = fetch
): Promise<ArchiveResult> {
  return sendFile<ImportResponse>(
    `${vehicleApiPath(vehicleId, "factory-specification", "import")}?mode=${mode}`,
    file,
    "The archive could not be read. Try again.",
    fetchImplementation
  );
}

/** Uploads the owner's own car picture (M12i). */
export async function sendPicture(
  vehicleId: string,
  file: Blob,
  fetchImplementation: FetchLike = fetch
): Promise<UploadResult<{ change: "added" | "replaced" | "unchanged" }>> {
  if (file.size > ATTACHMENT_MAX_BYTES)
    return {
      ok: false,
      status: 413,
      code: "picture_too_large",
      message: "The picture can be at most 20 MB."
    };
  return sendFile(
    vehicleApiPath(vehicleId, "factory-specification", "image"),
    file,
    "The picture could not be saved. Try again.",
    fetchImplementation
  );
}

// ---------------------------------------------------------------------------------------------
// Several option codes from a pasted list (M12i)

type NamedCode = { code: string; name: string | null };

export type CheckedOptionList = {
  /** Codes the car already has; they are skipped. */
  listed: NamedCode[];
  /** New codes with a catalogue name. */
  known: NamedCode[];
  /** New codes that need a name, or are no codes at all. */
  unnamed: string[];
};

const count = new Intl.NumberFormat("en-GB");

export function optionCountText(options: number): string {
  return `${count.format(options)} ${options === 1 ? "option" : "options"}`;
}

export function checkOptionList(
  text: string,
  options: ReadonlyArray<Pick<FactoryOptionView, "code" | "name">>
): Parsed<CheckedOptionList> {
  const read = readOptionCodes(text);
  if (!read.ok)
    return {
      ok: false,
      message:
        read.error === "too_long"
          ? `The text can have at most ${count.format(OPTION_LIST_MAX_CHARACTERS)} characters. Paste a part of it.`
          : `At most ${OPTION_LIST_MAX_CODES} option codes can be added at once. Paste a part of the list.`
    };
  if (read.codes.length === 0)
    return {
      ok: false,
      message:
        "No option codes found. A code has three or four letters or digits, at least one of them a digit."
    };
  const names = new Map(options.map((option) => [option.code, option.name]));
  const result: CheckedOptionList = { listed: [], known: [], unnamed: [] };
  for (const code of read.codes) {
    const name = catalogueEntry(code)?.name ?? null;
    if (names.has(code)) result.listed.push({ code, name: names.get(code) ?? null });
    else if (name) result.known.push({ code, name });
    else result.unnamed.push(code);
  }
  return { ok: true, value: result };
}

export type OptionListBody = {
  options: Array<{ code: string; name: string | null }>;
  source: ManualFactorySource;
};

export function optionListBody(
  checked: CheckedOptionList,
  names: Readonly<Record<string, string>>,
  leftOut: ReadonlySet<string>,
  source: ManualFactorySource
): { ok: true; value: OptionListBody } | { ok: false; code: string; message: string } {
  const named: OptionListBody["options"] = [];
  for (const code of checked.unnamed) {
    if (leftOut.has(code)) continue;
    const name = clean(names[code] ?? "");
    if (name === "") return { ok: false, code, message: `Give ${code} a name, or leave it out.` };
    named.push({ code, name });
  }
  // Catalogue names stay in the catalogue; only typed ones are saved.
  const known = checked.known.map(({ code }) => ({ code, name: null }));
  return { ok: true, value: { options: [...known, ...named], source } };
}

export function optionsAddedMessage(added: number, skipped: number): string {
  const already =
    skipped > 0
      ? ` ${optionCountText(skipped)} ${skipped === 1 ? "was" : "were"} already there.`
      : "";
  return `${added === 0 ? "No options" : optionCountText(added)} added.${already}`;
}
