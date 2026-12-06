/**
 * Request shaping for the Modifications forms. The server stays authoritative for validation,
 * ownership, idempotency and constraints; these helpers turn form text into the documented API
 * bodies with friendly messages.
 */
import {
  CUSTOM_FIELDS_MAX,
  CUSTOM_FIELD_LABEL_MAX_LENGTH,
  CUSTOM_FIELD_VALUE_MAX_LENGTH,
  EMPTY_MODIFICATION_POINT,
  MODIFICATION_BRAND_MAX_LENGTH,
  MODIFICATION_NAME_MAX_LENGTH,
  MODIFICATION_NOTES_MAX_LENGTH,
  MODIFICATION_PART_NUMBER_MAX_LENGTH,
  isCalendarDate,
  isValidModificationUrl,
  markRemovedFields,
  type CustomField,
  type ModificationCategory,
  type ModificationFields,
  type ModificationPoint,
  type ModificationStatus,
  type RecordPrecision
} from "@mboard/domain";

import { optionalText, parseOptionalWhole, type Parsed } from "./maintenance-forms";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** An optional date (exact day, or month only) and an optional odometer. */
export type PointDraft = {
  /** `YYYY-MM-DD`, `YYYY-MM` when `monthOnly`, or empty (unknown). */
  date: string;
  monthOnly: boolean;
  km: string;
  kmPrecision: RecordPrecision;
};

export const emptyPointDraft = (): PointDraft => ({
  date: "",
  monthOnly: false,
  km: "",
  kmPrecision: "exact"
});

export type OriginalPartChoice = "unknown" | "yes" | "no";

export type CustomFieldDraft = { key: string; label: string; value: string };

export type ModificationDraft = {
  name: string;
  /** Empty until chosen. */
  category: ModificationCategory | "";
  brand: string;
  partNumber: string;
  url: string;
  notes: string;
  status: ModificationStatus;
  fittedBeforeOwnership: boolean;
  installed: PointDraft;
  removed: PointDraft;
  originalPartKept: OriginalPartChoice;
  customFields: CustomFieldDraft[];
};

let fieldKey = 0;
/** A stable React key for a custom field row. */
export function newCustomFieldKey(): string {
  fieldKey += 1;
  return `field-${fieldKey}`;
}

export function emptyModificationDraft(): ModificationDraft {
  return {
    name: "",
    category: "",
    brand: "",
    partNumber: "",
    url: "",
    notes: "",
    status: "installed",
    fittedBeforeOwnership: false,
    installed: emptyPointDraft(),
    removed: emptyPointDraft(),
    originalPartKept: "unknown",
    customFields: []
  };
}

/** A point draft from a stored point, for editing. */
export function pointDraft(point: ModificationPoint): PointDraft {
  return {
    date: point.on === null ? "" : point.precision === "month" ? point.on.slice(0, 7) : point.on,
    monthOnly: point.precision === "month",
    km: point.km === null ? "" : String(point.km),
    kmPrecision: point.kmPrecision ?? "exact"
  };
}

/** A draft from stored fields, for editing. */
export function modificationDraft(fields: ModificationFields): ModificationDraft {
  return {
    name: fields.name,
    category: fields.category,
    brand: fields.brand ?? "",
    partNumber: fields.partNumber ?? "",
    url: fields.url ?? "",
    notes: fields.notes ?? "",
    status: fields.status,
    fittedBeforeOwnership: fields.fittedBeforeOwnership,
    installed: pointDraft(fields.installed),
    removed: pointDraft(fields.removed),
    originalPartKept:
      fields.originalPartKept === null ? "unknown" : fields.originalPartKept ? "yes" : "no",
    customFields: fields.customFields.map((field) => ({ key: newCustomFieldKey(), ...field }))
  };
}

/** The date a point draft refers to, for the nearest-reading lookup (`null` when incomplete). */
export function pointLookupDate(draft: PointDraft): string | null {
  const date = draft.date.trim();
  if (draft.monthOnly) return MONTH_PATTERN.test(date) ? `${date}-15` : null;
  return DATE_PATTERN.test(date) ? date : null;
}

/** An optional point: an empty date is unknown; the km is optional either way. */
export function pointBody(draft: PointDraft, label: string): Parsed<ModificationPoint> {
  const date = draft.date.trim();
  let on: string | null = null;
  if (date !== "") {
    if (draft.monthOnly) {
      const month = DATE_PATTERN.test(date) ? date.slice(0, 7) : date;
      if (!MONTH_PATTERN.test(month)) return { ok: false, message: `Enter the ${label} month.` };
      on = `${month}-01`;
    } else {
      if (!DATE_PATTERN.test(date) || !isCalendarDate(date))
        return { ok: false, message: `Enter the ${label} date.` };
      on = date;
    }
  }
  const km = parseOptionalWhole(draft.km, `Odometer at ${label}`);
  if (!km.ok) return km;
  return {
    ok: true,
    value: {
      on,
      precision: on === null ? null : draft.monthOnly ? "month" : "exact",
      km: km.value,
      kmPrecision: km.value === null ? null : draft.kmPrecision
    }
  };
}

/** Custom field rows: fully empty rows are ignored; a half-filled row or a repeated label is not. */
export function customFieldsBody(rows: CustomFieldDraft[]): Parsed<CustomField[]> {
  const fields: CustomField[] = [];
  for (const row of rows) {
    const label = row.label.trim();
    const value = row.value.trim();
    if (label === "" && value === "") continue;
    if (label === "" || value === "")
      return { ok: false, message: "Enter both a label and a value for each custom field." };
    if (label.length > CUSTOM_FIELD_LABEL_MAX_LENGTH)
      return {
        ok: false,
        message: `A custom field label can have up to ${CUSTOM_FIELD_LABEL_MAX_LENGTH} characters.`
      };
    if (value.length > CUSTOM_FIELD_VALUE_MAX_LENGTH)
      return {
        ok: false,
        message: `A custom field value can have up to ${CUSTOM_FIELD_VALUE_MAX_LENGTH} characters.`
      };
    fields.push({ label, value });
  }
  if (fields.length > CUSTOM_FIELDS_MAX)
    return { ok: false, message: `Add up to ${CUSTOM_FIELDS_MAX} custom fields.` };
  const labels = new Set(fields.map((field) => field.label.toLocaleLowerCase("en")));
  if (labels.size !== fields.length)
    return { ok: false, message: "Each custom field needs its own label." };
  return { ok: true, value: fields };
}

function tooLong(text: string | null, maximum: number): boolean {
  return text !== null && text.length > maximum;
}

export function modificationBody(draft: ModificationDraft): Parsed<ModificationFields> {
  const name = draft.name.trim();
  if (name === "") return { ok: false, message: "Enter a name." };
  if (name.length > MODIFICATION_NAME_MAX_LENGTH)
    return {
      ok: false,
      message: `The name can have up to ${MODIFICATION_NAME_MAX_LENGTH} characters.`
    };
  if (draft.category === "") return { ok: false, message: "Choose a category." };
  const brand = optionalText(draft.brand);
  if (tooLong(brand, MODIFICATION_BRAND_MAX_LENGTH))
    return {
      ok: false,
      message: `The brand can have up to ${MODIFICATION_BRAND_MAX_LENGTH} characters.`
    };
  const partNumber = optionalText(draft.partNumber);
  if (tooLong(partNumber, MODIFICATION_PART_NUMBER_MAX_LENGTH))
    return {
      ok: false,
      message: `The part number can have up to ${MODIFICATION_PART_NUMBER_MAX_LENGTH} characters.`
    };
  const url = optionalText(draft.url);
  if (url !== null && !isValidModificationUrl(url))
    return { ok: false, message: "Enter a link that starts with http:// or https://." };
  const notes = optionalText(draft.notes);
  if (tooLong(notes, MODIFICATION_NOTES_MAX_LENGTH))
    return {
      ok: false,
      message: `Notes can have up to ${MODIFICATION_NOTES_MAX_LENGTH} characters.`
    };
  const customFields = customFieldsBody(draft.customFields);
  if (!customFields.ok) return customFields;
  const installed = draft.fittedBeforeOwnership
    ? ({ ok: true, value: EMPTY_MODIFICATION_POINT } as const)
    : pointBody(draft.installed, "installation");
  if (!installed.ok) return installed;
  const removed =
    draft.status === "removed"
      ? pointBody(draft.removed, "removal")
      : ({ ok: true, value: EMPTY_MODIFICATION_POINT } as const);
  if (!removed.ok) return removed;
  return {
    ok: true,
    value: {
      name,
      category: draft.category,
      brand,
      partNumber,
      url,
      notes,
      status: draft.status,
      fittedBeforeOwnership: draft.fittedBeforeOwnership,
      installed: installed.value,
      removed: removed.value,
      originalPartKept:
        draft.originalPartKept === "unknown" ? null : draft.originalPartKept === "yes",
      customFields: customFields.value
    }
  };
}

/** "Mark as removed": the stored fields with the removal point and the optional note. */
export function markRemovedBody(
  fields: ModificationFields,
  draft: { removed: PointDraft; note: string }
): Parsed<ModificationFields> {
  const removed = pointBody(draft.removed, "removal");
  if (!removed.ok) return removed;
  const next = markRemovedFields(fields, {
    removed: removed.value,
    note: optionalText(draft.note)
  });
  if (tooLong(next.notes, MODIFICATION_NOTES_MAX_LENGTH))
    return {
      ok: false,
      message: `Notes can have up to ${MODIFICATION_NOTES_MAX_LENGTH} characters; shorten the note.`
    };
  return { ok: true, value: next };
}
