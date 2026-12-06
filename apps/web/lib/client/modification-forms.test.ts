import { describe, expect, it } from "vitest";

import {
  customFieldsBody,
  emptyModificationDraft,
  markRemovedBody,
  modificationBody,
  modificationDraft,
  pointBody,
  pointLookupDate,
  type ModificationDraft
} from "./modification-forms";

function draft(overrides: Partial<ModificationDraft> = {}): ModificationDraft {
  return {
    ...emptyModificationDraft(),
    name: "Synthetic coilovers",
    category: "suspension",
    ...overrides
  };
}

describe("modification form body", () => {
  it("requires a name and a category", () => {
    expect(modificationBody({ ...draft(), name: "  " })).toEqual({
      ok: false,
      message: "Enter a name."
    });
    expect(modificationBody({ ...draft(), category: "" })).toEqual({
      ok: false,
      message: "Choose a category."
    });
  });

  it("stores empty text as unknown and maps the original part answer", () => {
    const result = modificationBody(draft({ brand: " ", originalPartKept: "no" }));
    expect(result).toMatchObject({
      ok: true,
      value: {
        name: "Synthetic coilovers",
        brand: null,
        url: null,
        originalPartKept: false,
        status: "installed",
        installed: { on: null, precision: null, km: null, kmPrecision: null }
      }
    });
    expect(modificationBody(draft())).toMatchObject({ value: { originalPartKept: null } });
  });

  it("refuses a link that is not http(s)", () => {
    expect(modificationBody(draft({ url: "javascript:alert(1)" }))).toEqual({
      ok: false,
      message: "Enter a link that starts with http:// or https://."
    });
    expect(modificationBody(draft({ url: "https://example.com/p" }))).toMatchObject({
      ok: true,
      value: { url: "https://example.com/p" }
    });
  });

  it("stores a month as its first day and drops the installation when fitted before", () => {
    const month = modificationBody(
      draft({
        installed: { date: "2024-07", monthOnly: true, km: "68500", kmPrecision: "approximate" }
      })
    );
    expect(month).toMatchObject({
      ok: true,
      value: {
        installed: { on: "2024-07-01", precision: "month", km: 68_500, kmPrecision: "approximate" }
      }
    });
    const fitted = modificationBody(
      draft({
        fittedBeforeOwnership: true,
        installed: { date: "2024-07-15", monthOnly: false, km: "1", kmPrecision: "exact" }
      })
    );
    expect(fitted).toMatchObject({
      ok: true,
      value: { fittedBeforeOwnership: true, installed: { on: null, km: null } }
    });
  });

  it("sends removal fields only for a removed modification", () => {
    const removed = { date: "2025-03-03", monthOnly: false, km: "", kmPrecision: "exact" as const };
    expect(modificationBody(draft({ removed }))).toMatchObject({
      value: { removed: { on: null } }
    });
    expect(modificationBody(draft({ status: "removed", removed }))).toMatchObject({
      value: { status: "removed", removed: { on: "2025-03-03", precision: "exact" } }
    });
  });

  it("checks point text", () => {
    expect(
      pointBody({ date: "2024-13", monthOnly: true, km: "", kmPrecision: "exact" }, "removal")
    ).toEqual({ ok: false, message: "Enter the removal month." });
    expect(
      pointBody({ date: "", monthOnly: false, km: "12.5", kmPrecision: "exact" }, "installation")
    ).toEqual({ ok: false, message: "Odometer at installation must be a whole number." });
    expect(
      pointLookupDate({ date: "2024-07", monthOnly: true, km: "", kmPrecision: "exact" })
    ).toBe("2024-07-15");
    expect(
      pointLookupDate({ date: "", monthOnly: false, km: "", kmPrecision: "exact" })
    ).toBeNull();
  });
});

describe("custom fields", () => {
  it("ignores empty rows and refuses half-filled rows and repeated labels", () => {
    expect(
      customFieldsBody([
        { key: "a", label: " Spring rate ", value: " 8 kg/mm " },
        { key: "b", label: "", value: "" }
      ])
    ).toEqual({ ok: true, value: [{ label: "Spring rate", value: "8 kg/mm" }] });
    expect(customFieldsBody([{ key: "a", label: "Label", value: "" }])).toEqual({
      ok: false,
      message: "Enter both a label and a value for each custom field."
    });
    expect(
      customFieldsBody([
        { key: "a", label: "Rate", value: "1" },
        { key: "b", label: "rate", value: "2" }
      ])
    ).toEqual({ ok: false, message: "Each custom field needs its own label." });
    expect(
      customFieldsBody(
        Array.from({ length: 11 }, (_, index) => ({
          key: `${index}`,
          label: `L${index}`,
          value: "v"
        }))
      )
    ).toEqual({ ok: false, message: "Add up to 10 custom fields." });
  });
});

describe("editing and mark as removed", () => {
  const stored = {
    name: "Synthetic exhaust",
    category: "exhaust" as const,
    brand: null,
    partNumber: null,
    url: null,
    notes: "Fitted at a synthetic shop.",
    status: "installed" as const,
    fittedBeforeOwnership: false,
    installed: { on: "2024-07-01", precision: "month" as const, km: null, kmPrecision: null },
    removed: { on: null, precision: null, km: null, kmPrecision: null },
    originalPartKept: true,
    customFields: [{ label: "Sound", value: "Loud" }]
  };

  it("round-trips stored fields through the draft", () => {
    const body = modificationBody(modificationDraft(stored));
    expect(body).toEqual({ ok: true, value: stored });
  });

  it("marks as removed with an optional point and appends the note", () => {
    expect(
      markRemovedBody(stored, {
        removed: { date: "2025-03", monthOnly: true, km: "", kmPrecision: "exact" },
        note: "Too loud."
      })
    ).toMatchObject({
      ok: true,
      value: {
        status: "removed",
        removed: { on: "2025-03-01", precision: "month", km: null },
        notes: "Fitted at a synthetic shop.\n\nToo loud."
      }
    });
    expect(
      markRemovedBody(
        { ...stored, notes: "x".repeat(1995) },
        {
          removed: { date: "", monthOnly: false, km: "", kmPrecision: "exact" },
          note: "Too loud."
        }
      )
    ).toMatchObject({ ok: false });
  });
});
