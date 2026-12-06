import { describe, expect, it } from "vitest";

import { modificationCreateSchema, modificationUpdateSchema } from "./modification-validation";

const empty = { on: null, precision: null, km: null, kmPrecision: null };
const fields = {
  name: " Synthetic exhaust ",
  category: "exhaust",
  brand: "",
  partNumber: null,
  url: null,
  notes: null,
  status: "installed",
  fittedBeforeOwnership: false,
  installed: { on: "2024-07-20", precision: "month", km: 68_500, kmPrecision: "approximate" },
  removed: empty,
  originalPartKept: null,
  customFields: [{ label: " Sound ", value: "Loud" }]
};
const KEY = "5f0b5c9e-8a0a-4d4e-9d38-4c1f7a9c2b11";

describe("modification request bodies", () => {
  it("trims text, stores empty text as unknown and a month as its first day", () => {
    const parsed = modificationUpdateSchema.parse(fields);
    expect(parsed.name).toBe("Synthetic exhaust");
    expect(parsed.brand).toBeNull();
    expect(parsed.installed.on).toBe("2024-07-01");
    expect(parsed.customFields).toEqual([{ label: "Sound", value: "Loud" }]);
  });

  it("defaults a new record to installed without removal fields", () => {
    const { status: _status, removed: _removed, ...rest } = fields;
    void _status;
    void _removed;
    const parsed = modificationCreateSchema.parse({ ...rest, idempotencyKey: KEY });
    expect(parsed.status).toBe("installed");
    expect(parsed.removed).toEqual(empty);
  });

  it("refuses unsafe links, unknown fields and bad categories", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", "ftp://example.com"])
      expect(modificationUpdateSchema.safeParse({ ...fields, url }).success, url).toBe(false);
    expect(
      modificationUpdateSchema.safeParse({ ...fields, url: "https://example.com" }).success
    ).toBe(true);
    expect(modificationUpdateSchema.safeParse({ ...fields, ownerId: KEY }).success).toBe(false);
    expect(modificationUpdateSchema.safeParse({ ...fields, category: "wheels" }).success).toBe(
      false
    );
    expect(modificationCreateSchema.safeParse({ ...fields, idempotencyKey: "x" }).success).toBe(
      false
    );
  });

  it("refuses inconsistent points and custom fields", () => {
    expect(
      modificationUpdateSchema.safeParse({
        ...fields,
        installed: { on: "2024-07-20", precision: null, km: null, kmPrecision: null }
      }).success
    ).toBe(false);
    expect(
      modificationUpdateSchema.safeParse({
        ...fields,
        installed: { on: null, precision: null, km: 5, kmPrecision: null }
      }).success
    ).toBe(false);
    expect(
      modificationUpdateSchema.safeParse({
        ...fields,
        customFields: [
          { label: "A", value: "1" },
          { label: "a", value: "2" }
        ]
      }).success
    ).toBe(false);
    expect(
      modificationUpdateSchema.safeParse({
        ...fields,
        customFields: Array.from({ length: 11 }, (_, index) => ({ label: `L${index}`, value: "v" }))
      }).success
    ).toBe(false);
  });
});
