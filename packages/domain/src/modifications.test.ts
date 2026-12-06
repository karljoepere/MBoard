import { describe, expect, it } from "vitest";

import type { ExpenseRecord } from "./maintenance";
import {
  EMPTY_MODIFICATION_POINT,
  MODIFICATION_CATEGORIES,
  customFieldsError,
  expenseLinkError,
  formatModificationDate,
  formatModificationKm,
  installedAfterAcquisition,
  installedDateLabel,
  isValidModificationUrl,
  markRemovedFields,
  modificationCategoryLabel,
  modificationCost,
  modificationCounts,
  modificationDeletable,
  modificationFieldsError,
  modificationUrlHost,
  normalizeModificationFields,
  orderModifications,
  parseModificationFilter,
  pointKmLabel,
  removedBeforeInstalled,
  removedLabel,
  type ModificationFields,
  type ModificationPoint,
  type ModificationRecord
} from "./modifications";

const TODAY = "2026-12-06";
const NO_ACQUISITION = { acquiredOn: null, acquisitionKm: null };

const point = (
  on: string | null,
  precision: "exact" | "month" | null = "exact",
  km: number | null = null
): ModificationPoint => ({
  on,
  precision: on === null ? null : precision,
  km,
  kmPrecision: km === null ? null : "exact"
});

function fields(overrides: Partial<ModificationFields> = {}): ModificationFields {
  return {
    name: "Synthetic cat-back exhaust",
    category: "exhaust",
    brand: null,
    partNumber: null,
    url: null,
    notes: null,
    status: "installed",
    fittedBeforeOwnership: false,
    installed: EMPTY_MODIFICATION_POINT,
    removed: EMPTY_MODIFICATION_POINT,
    originalPartKept: null,
    customFields: [],
    ...overrides
  };
}

let sequence = 0;
function record(overrides: Partial<ModificationRecord> = {}): ModificationRecord {
  sequence += 1;
  return {
    ...fields(),
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    ownerId: "owner",
    vehicleId: "vehicle",
    createdAt: new Date(Date.UTC(2026, 0, sequence)),
    updatedAt: new Date(Date.UTC(2026, 0, sequence)),
    ...overrides
  };
}

const expense = (
  amountCents: number | null,
  amountPrecision: "exact" | "approximate" = "exact"
): Pick<ExpenseRecord, "amountCents" | "amountPrecision"> => ({ amountCents, amountPrecision });

describe("categories", () => {
  it("has the nine fixed categories with labels", () => {
    expect(MODIFICATION_CATEGORIES.map((category) => category.label)).toEqual([
      "Exhaust",
      "Suspension",
      "Brakes",
      "Intake and engine",
      "Wheels and hubs",
      "Exterior",
      "Interior",
      "Electronics and coding",
      "Other"
    ]);
    expect(modificationCategoryLabel("electronics_coding")).toBe("Electronics and coding");
  });
});

describe("links", () => {
  it("accepts http and https links only", () => {
    expect(isValidModificationUrl("https://example.com/parts/123?x=1#top")).toBe(true);
    expect(isValidModificationUrl("http://shop.example.co.uk")).toBe(true);
    expect(isValidModificationUrl("HTTPS://EXAMPLE.COM:8443/a")).toBe(true);
    for (const value of [
      "javascript:alert(1)",
      "JavaScript://example.com/%0Aalert(1)",
      "data:text/html,hi",
      "mailto:someone@example.com",
      "ftp://example.com",
      "//example.com",
      "example.com",
      "https://",
      "https://user:secret@example.com",
      "https://example.com@evil.example",
      "https://exa mple.com",
      "https://example.com/\u0000",
      `https://example.com/${"a".repeat(500)}`
    ])
      expect(isValidModificationUrl(value), value).toBe(false);
  });

  it("shows the host name", () => {
    expect(modificationUrlHost("https://www.Example.com/parts?id=1")).toBe("www.example.com");
    expect(modificationUrlHost("javascript:alert(1)")).toBeNull();
  });
});

describe("custom fields", () => {
  it("accepts up to ten unique label and value pairs", () => {
    const ten = Array.from({ length: 10 }, (_, index) => ({ label: `L${index}`, value: "v" }));
    expect(customFieldsError(ten)).toBeNull();
    expect(customFieldsError([...ten, { label: "L10", value: "v" }])).toBe("invalid_custom_fields");
  });

  it("refuses empty, too long, untrimmed and case-insensitively repeated labels", () => {
    expect(customFieldsError([{ label: "", value: "v" }])).toBe("invalid_custom_fields");
    expect(customFieldsError([{ label: "L", value: "" }])).toBe("invalid_custom_fields");
    expect(customFieldsError([{ label: "x".repeat(41), value: "v" }])).toBe(
      "invalid_custom_fields"
    );
    expect(customFieldsError([{ label: "L", value: "x".repeat(201) }])).toBe(
      "invalid_custom_fields"
    );
    expect(customFieldsError([{ label: " L", value: "v" }])).toBe("invalid_custom_fields");
    expect(customFieldsError([{ label: "L", value: "a\nb" }])).toBe("invalid_custom_fields");
    expect(
      customFieldsError([
        { label: "Spring rate", value: "8 kg/mm" },
        { label: "spring RATE", value: "10 kg/mm" }
      ])
    ).toBe("invalid_custom_fields");
    expect(customFieldsError([{ label: "x".repeat(40), value: "y".repeat(200) }])).toBeNull();
  });
});

describe("field rules", () => {
  it("accepts a minimal record and refuses bad text and links", () => {
    expect(modificationFieldsError(fields(), TODAY, NO_ACQUISITION)).toBeNull();
    expect(modificationFieldsError(fields({ name: "" }), TODAY, NO_ACQUISITION)).toBe(
      "invalid_name"
    );
    expect(modificationFieldsError(fields({ name: "x".repeat(121) }), TODAY, NO_ACQUISITION)).toBe(
      "invalid_name"
    );
    expect(modificationFieldsError(fields({ brand: "x".repeat(81) }), TODAY, NO_ACQUISITION)).toBe(
      "invalid_text"
    );
    expect(
      modificationFieldsError(fields({ notes: "x".repeat(2001) }), TODAY, NO_ACQUISITION)
    ).toBe("invalid_text");
    expect(
      modificationFieldsError(fields({ url: "javascript:alert(1)" }), TODAY, NO_ACQUISITION)
    ).toBe("invalid_url");
  });

  it("checks dates, precision and the future", () => {
    expect(
      modificationFieldsError(fields({ installed: point("2026-12-07") }), TODAY, NO_ACQUISITION)
    ).toBe("future_date");
    // The current month is allowed with month precision.
    expect(
      modificationFieldsError(
        fields({ installed: point("2026-12-01", "month") }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBeNull();
    expect(
      modificationFieldsError(
        fields({ installed: point("2024-07-15", "month") }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBe("invalid_date");
    expect(
      modificationFieldsError(
        fields({ installed: { on: "2024-07-15", precision: null, km: null, kmPrecision: null } }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBe("invalid_precision");
    expect(
      modificationFieldsError(
        fields({ installed: { ...EMPTY_MODIFICATION_POINT, km: 100 } }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBe("invalid_precision");
  });

  it("allows removal fields only on a removed modification", () => {
    expect(
      modificationFieldsError(fields({ removed: point("2025-01-01") }), TODAY, NO_ACQUISITION)
    ).toBe("removed_fields_not_allowed");
    expect(
      modificationFieldsError(
        fields({ status: "removed", removed: point("2025-01-01") }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBeNull();
  });

  it("refuses a removal before the installation, month-aware", () => {
    expect(removedBeforeInstalled(point("2024-07-15"), point("2024-07-14"))).toBe(true);
    expect(removedBeforeInstalled(point("2024-07-15"), point("2024-07-15"))).toBe(false);
    // "Jul 2024" may be after 15 Jul 2024.
    expect(removedBeforeInstalled(point("2024-07-15"), point("2024-07-01", "month"))).toBe(false);
    expect(removedBeforeInstalled(point("2024-07-01", "month"), point("2024-06-30"))).toBe(true);
    expect(removedBeforeInstalled(point("2024-07-01", "month"), point("2024-07-01"))).toBe(false);
    expect(removedBeforeInstalled(point(null), point("2020-01-01"))).toBe(false);
    expect(
      modificationFieldsError(
        fields({ status: "removed", installed: point("2024-07-15"), removed: point("2024-07-01") }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBe("invalid_date_range");
  });

  it("refuses a removal km below the installation km", () => {
    expect(
      modificationFieldsError(
        fields({
          status: "removed",
          installed: point(null, null, 68_500),
          removed: point(null, null, 68_000)
        }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBe("invalid_km_range");
    expect(
      modificationFieldsError(
        fields({
          status: "removed",
          installed: point(null, null, 68_500),
          removed: point(null, null, 68_500)
        }),
        TODAY,
        NO_ACQUISITION
      )
    ).toBeNull();
  });

  it("refuses 'fitted before I bought it' with an installation after the acquisition", () => {
    const acquisition = { acquiredOn: "2024-07-08", acquisitionKm: 60_000 };
    expect(installedAfterAcquisition(point("2024-07-09"), acquisition)).toBe(true);
    expect(installedAfterAcquisition(point("2024-07-08"), acquisition)).toBe(false);
    // A month is refused only when its first day is after the acquisition.
    expect(installedAfterAcquisition(point("2024-07-01", "month"), acquisition)).toBe(false);
    expect(installedAfterAcquisition(point("2024-08-01", "month"), acquisition)).toBe(true);
    expect(installedAfterAcquisition(point(null, null, 60_001), acquisition)).toBe(true);
    expect(installedAfterAcquisition(point(null, null, 60_000), acquisition)).toBe(false);
    expect(installedAfterAcquisition(point("2026-01-01", "exact", 99_000), NO_ACQUISITION)).toBe(
      false
    );
    expect(
      modificationFieldsError(
        fields({ fittedBeforeOwnership: true, installed: point("2025-01-01") }),
        TODAY,
        acquisition
      )
    ).toBe("installed_after_acquisition");
    // The same installation without the flag is fine.
    expect(
      modificationFieldsError(fields({ installed: point("2025-01-01") }), TODAY, acquisition)
    ).toBeNull();
  });

  it("clears the removal fields when a removed modification is installed again", () => {
    const removed = fields({ status: "removed", removed: point("2025-01-01", "exact", 70_000) });
    expect(normalizeModificationFields({ ...removed, status: "installed" }).removed).toEqual(
      EMPTY_MODIFICATION_POINT
    );
    expect(normalizeModificationFields(removed).removed.on).toBe("2025-01-01");
  });

  it("marks as removed and appends the note after a blank line", () => {
    const next = markRemovedFields(fields({ notes: "Fitted at a synthetic shop." }), {
      removed: point("2025-03-03"),
      note: "  Too loud.  "
    });
    expect(next.status).toBe("removed");
    expect(next.removed.on).toBe("2025-03-03");
    expect(next.notes).toBe("Fitted at a synthetic shop.\n\nToo loud.");
    expect(
      markRemovedFields(fields(), { removed: EMPTY_MODIFICATION_POINT, note: " " }).notes
    ).toBe(null);
    expect(
      markRemovedFields(fields(), { removed: EMPTY_MODIFICATION_POINT, note: "Sold" }).notes
    ).toBe("Sold");
  });
});

describe("labels", () => {
  it("formats dates and km", () => {
    expect(formatModificationDate("2024-07-15", "exact")).toBe("15 Jul 2024");
    expect(formatModificationDate("2024-07-01", "month")).toBe("Jul 2024");
    expect(formatModificationKm(68_500, "exact")).toBe("68,500 km");
    expect(formatModificationKm(68_500, "approximate")).toBe("≈68,500 km");
    expect(pointKmLabel(EMPTY_MODIFICATION_POINT)).toBeNull();
  });

  it("labels the installation", () => {
    expect(installedDateLabel(fields({ installed: point("2024-07-15") }), null)).toBe(
      "15 Jul 2024"
    );
    expect(installedDateLabel(fields({ installed: point("2024-07-01", "month") }), null)).toBe(
      "Jul 2024"
    );
    expect(installedDateLabel(fields({ fittedBeforeOwnership: true }), "2024-07-08")).toBe(
      "Before 8 Jul 2024"
    );
    expect(installedDateLabel(fields({ fittedBeforeOwnership: true }), null)).toBe(
      "Came with the car"
    );
    expect(installedDateLabel(fields(), "2024-07-08")).toBeNull();
  });

  it("labels the removal", () => {
    expect(removedLabel(fields())).toBeNull();
    expect(removedLabel(fields({ status: "removed", removed: point("2025-03-03") }))).toBe(
      "Removed 3 Mar 2025"
    );
    expect(removedLabel(fields({ status: "removed", removed: point("2025-03-01", "month") }))).toBe(
      "Removed Mar 2025"
    );
    expect(removedLabel(fields({ status: "removed" }))).toBe("Removed");
  });
});

describe("ordering and chips", () => {
  it("orders installed by newest date, then undated, then fitted before ownership", () => {
    const fitted = record({ name: "fitted", fittedBeforeOwnership: true });
    const undatedOld = record({ name: "undated-old" });
    const older = record({ name: "older", installed: point("2024-01-10") });
    const newer = record({ name: "newer", installed: point("2025-05-01", "month") });
    const undatedNew = record({ name: "undated-new" });
    const removed = record({ name: "removed", status: "removed", removed: point("2025-01-01") });
    expect(
      orderModifications([fitted, undatedOld, older, removed, newer, undatedNew], "installed").map(
        (entry) => entry.name
      )
    ).toEqual(["newer", "older", "undated-new", "undated-old", "fitted"]);
  });

  it("orders removed by newest removal date and All as installed then removed", () => {
    const first = record({ name: "r-2024", status: "removed", removed: point("2024-02-01") });
    const second = record({ name: "r-2025", status: "removed", removed: point("2025-02-01") });
    const undated = record({ name: "r-undated", status: "removed" });
    const installed = record({ name: "installed" });
    expect(orderModifications([first, undated, second], "removed").map((e) => e.name)).toEqual([
      "r-2025",
      "r-2024",
      "r-undated"
    ]);
    expect(
      orderModifications([first, installed, second], "all").map((entry) => entry.name)
    ).toEqual(["installed", "r-2025", "r-2024"]);
  });

  it("counts chips and parses the filter", () => {
    expect(modificationCounts([record(), record(), record({ status: "removed" })])).toEqual({
      installed: 2,
      removed: 1,
      all: 3
    });
    expect(modificationCounts([])).toEqual({ installed: 0, removed: 0, all: 0 });
    expect(parseModificationFilter("removed")).toBe("removed");
    expect(parseModificationFilter("all")).toBe("all");
    expect(parseModificationFilter(["removed"])).toBe("installed");
    expect(parseModificationFilter(undefined)).toBe("installed");
  });
});

describe("cost and deletion", () => {
  it("derives the cost from linked expenses only", () => {
    expect(modificationCost(fields(), [])).toEqual({ kind: "none" });
    expect(modificationCost(fields({ fittedBeforeOwnership: true }), [])).toEqual({
      kind: "came_with_car"
    });
    expect(modificationCost(fields(), [expense(150_000), expense(155_000)])).toEqual({
      kind: "recorded",
      expenseCount: 2,
      summary: { recordedCents: 305_000, knownCount: 2, approximateCount: 0, unknownCount: 0 }
    });
    // Unknown amounts are counted, never €0; an approximate amount marks the total.
    expect(modificationCost(fields(), [expense(null), expense(90_000, "approximate")])).toEqual({
      kind: "recorded",
      expenseCount: 2,
      summary: { recordedCents: 90_000, knownCount: 1, approximateCount: 1, unknownCount: 1 }
    });
    // A part that came with the car still shows the cost of expenses linked later.
    expect(modificationCost(fields({ fittedBeforeOwnership: true }), [expense(5_000)]).kind).toBe(
      "recorded"
    );
  });

  it("allows deletion only without linked expenses and attachments", () => {
    expect(modificationDeletable({ expenseCount: 0, attachmentCount: 0 })).toBe(true);
    expect(modificationDeletable({ expenseCount: 1, attachmentCount: 0 })).toBe(false);
    expect(modificationDeletable({ expenseCount: 0, attachmentCount: 1 })).toBe(false);
  });
});

describe("expense links", () => {
  it("allows one link and never a fuel expense on a modification", () => {
    expect(
      expenseLinkError({ category: "other", tireSetId: null, modificationId: "m" })
    ).toBeNull();
    expect(
      expenseLinkError({ category: "wheels_tires", tireSetId: "t", modificationId: null })
    ).toBeNull();
    expect(
      expenseLinkError({ category: "fuel", tireSetId: null, modificationId: null })
    ).toBeNull();
    expect(expenseLinkError({ category: "other", tireSetId: "t", modificationId: "m" })).toBe(
      "expense_link_conflict"
    );
    expect(expenseLinkError({ category: "fuel", tireSetId: null, modificationId: "m" })).toBe(
      "invalid_modification"
    );
  });
});
