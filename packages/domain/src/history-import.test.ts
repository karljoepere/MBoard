import { describe, expect, it } from "vitest";

import {
  decideAcquisition,
  historyImportFileSchema,
  importedEventDifferences,
  importedEventInput,
  importedExpenseDifferences,
  importedExpenseInput,
  parseHistoryImport,
  resolveWorkItemSchedule
} from "./history-import";
import type { ExpenseRecord, ServiceEventRecord } from "./maintenance";

const sha = (character: string) => character.repeat(64);

/** A small valid synthetic file; tests derive invalid variants from it. */
function validFile(): Record<string, unknown> & {
  events: Array<Record<string, unknown>>;
  expenses: Array<Record<string, unknown>>;
  documents: Array<Record<string, unknown>>;
} {
  return {
    format: "mboard-history-import",
    version: 1,
    vehicle: {
      vin: "synthvna000000001",
      acquisition: { date: "2025-10-15", odometerKm: 60_000, priceCents: 4_500_000, note: null }
    },
    documents: [
      {
        key: "invoice",
        path: "docs/invoice.pdf",
        sha256: sha("A"),
        displayName: "Synthetic invoice"
      }
    ],
    events: [
      {
        key: "po-1",
        ownership: "previous_owner",
        date: "2021-03-10",
        dateLatest: null,
        odometerKm: 21_000,
        odometerPrecision: "exact",
        performer: "Synthetic Dealer",
        coverage: "none",
        source: "bmw_service_report",
        sourceReference: null,
        notes: null,
        workItems: [{ description: "Synthetic oil service", schedule: null }]
      },
      {
        key: "own-1",
        ownership: "owner",
        date: "2025-12-01",
        dateLatest: "2025-12-31",
        odometerKm: 61_500,
        odometerPrecision: "approximate",
        performer: null,
        coverage: "none",
        source: "invoice",
        sourceReference: "Synthetic invoice 1001",
        notes: null,
        workItems: [{ description: "Synthetic engine oil", schedule: "engine_oil_filter" }],
        expenses: [
          {
            key: "own-1-cost",
            category: "maintenance",
            amountCents: 104_000,
            amountPrecision: "exact",
            description: null
          },
          {
            key: "own-1-part",
            date: "2025-12-03",
            category: "repairs",
            amountCents: 2_500,
            amountPrecision: "approximate",
            description: "Synthetic part",
            source: "bank_record",
            sourceReference: null
          }
        ],
        documents: ["invoice"]
      }
    ],
    expenses: [
      {
        key: "fee-1",
        date: "2025-10-20",
        dateLatest: null,
        category: "taxes_fees",
        amountCents: 5_000,
        amountPrecision: "exact",
        description: "Synthetic fee",
        source: "bank_record",
        sourceReference: null
      }
    ]
  };
}

function errorsOf(file: unknown): string[] {
  const result = parseHistoryImport(file);
  return result.ok ? [] : result.errors;
}

describe("history import file schema", () => {
  it("accepts a valid file and applies the documented defaults", () => {
    const result = parseHistoryImport(validFile());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.vin).toBe("SYNTHVNA000000001");
    expect(result.value.events[0]).toMatchObject({ documents: [], expenses: [] });
    const [inherited, own] = result.value.events[1]?.expenses ?? [];
    // Without its own date an event expense takes the event's whole date and provenance.
    expect(inherited).toMatchObject({
      occurredOn: "2025-12-01",
      occurredOnLatest: "2025-12-31",
      source: "invoice",
      sourceReference: "Synthetic invoice 1001",
      documents: []
    });
    // Its own date is exact unless it gives its own latest date; its own source wins.
    expect(own).toMatchObject({
      occurredOn: "2025-12-03",
      occurredOnLatest: null,
      source: "bank_record",
      sourceReference: null
    });
  });

  it("is strict: wrong format/version, unknown fields and bad values are rejected", () => {
    expect(errorsOf({ ...validFile(), format: "other" })[0]).toMatch(/^format: /);
    expect(errorsOf({ ...validFile(), version: 2 })[0]).toMatch(/^version: /);
    expect(errorsOf({ ...validFile(), extra: 1 })).toContain('file: Unrecognized key: "extra"');
    const file = validFile();
    (file.events[0] as Record<string, unknown>).mileage = 1;
    expect(errorsOf(file)).toContain('events[0]: Unrecognized key: "mileage"');
    const cents = validFile();
    (cents.expenses[0] as Record<string, unknown>).amountCents = 12.5;
    expect(errorsOf(cents).some((error) => error.startsWith("expenses[0].amountCents"))).toBe(true);
    const vin = validFile();
    (vin.vehicle as Record<string, unknown>).vin = "SYNTHVIO00000000Q";
    expect(errorsOf(vin)).toContain("vehicle.vin: Expected a 17-character VIN.");
    const date = validFile();
    (date.events[0] as Record<string, unknown>).date = "2021-02-30";
    expect(errorsOf(date)).toContain("events[0].date: Expected a calendar date (YYYY-MM-DD).");
    const longText = validFile();
    (longText.events[0] as Record<string, unknown>).performer = "x".repeat(121);
    expect(errorsOf(longText).some((error) => error.startsWith("events[0].performer"))).toBe(true);
    const padded = validFile();
    (padded.expenses[0] as Record<string, unknown>).sourceReference = " padded";
    expect(errorsOf(padded).some((error) => error.startsWith("expenses[0].sourceReference"))).toBe(
      true
    );
    const noWork = validFile();
    (noWork.events[0] as Record<string, unknown>).workItems = [];
    expect(errorsOf(noWork).some((error) => error.startsWith("events[0].workItems"))).toBe(true);
    const appSource = validFile();
    (appSource.events[0] as Record<string, unknown>).source = "app";
    expect(errorsOf(appSource).some((error) => error.startsWith("events[0].source"))).toBe(true);
    // Messages never echo values from the file.
    const secret = validFile();
    (secret.events[0] as Record<string, unknown>).coverage = "SECRET-VALUE";
    expect(errorsOf(secret).join("\n")).not.toContain("SECRET-VALUE");
  });

  it("enforces the cross-record rules", () => {
    const duplicate = validFile();
    (duplicate.expenses[0] as Record<string, unknown>).key = "own-1-cost";
    expect(errorsOf(duplicate)).toContain(
      'expenses[0]: key "own-1-cost" is already used by events[1].expenses[0].'
    );
    const unknownDocument = validFile();
    (unknownDocument.expenses[0] as Record<string, unknown>).documents = ["missing"];
    expect(errorsOf(unknownDocument)).toContain(
      'expenses[0].documents: unknown document key "missing".'
    );
    const unreferenced = validFile();
    (unreferenced.events[1] as Record<string, unknown>).documents = [];
    expect(errorsOf(unreferenced)).toContain(
      'documents[0]: document "invoice" is not referenced by any record.'
    );
    const sameFile = validFile();
    sameFile.documents.push({ ...sameFile.documents[0], key: "copy" });
    (sameFile.expenses[0] as Record<string, unknown>).documents = ["copy"];
    expect(errorsOf(sameFile)).toContain(
      'documents[1]: the same file (SHA-256) is already listed as "invoice".'
    );
    const previousWithCost = validFile();
    (previousWithCost.events[0] as Record<string, unknown>).expenses = [
      {
        key: "po-cost",
        category: "maintenance",
        amountCents: 1,
        amountPrecision: "exact",
        description: null
      }
    ];
    expect(errorsOf(previousWithCost)).toContain(
      "events[0]: a previous owner's event cannot have expenses."
    );
    const previousLinked = validFile();
    (previousLinked.events[0] as { workItems: Array<Record<string, unknown>> }).workItems = [
      { description: "Synthetic", schedule: "engine_oil_filter" }
    ];
    expect(errorsOf(previousLinked)[0]).toMatch(
      /^events\[0\]\.workItems\[0\]: previous-owner work/
    );
    const precision = validFile();
    (precision.events[0] as Record<string, unknown>).odometerPrecision = null;
    expect(errorsOf(precision)).toContain(
      "events[0]: odometerPrecision must be null exactly when odometerKm is null."
    );
    const precisionWithoutKm = validFile();
    (precisionWithoutKm.events[0] as Record<string, unknown>).odometerKm = null;
    expect(errorsOf(precisionWithoutKm)).toContain(
      "events[0]: odometerPrecision must be null exactly when odometerKm is null."
    );
    const range = validFile();
    (range.events[0] as Record<string, unknown>).dateLatest = "2021-03-01";
    expect(errorsOf(range)).toContain("events[0]: dateLatest is before date.");
    const approximateUnknown = validFile();
    Object.assign(approximateUnknown.expenses[0] as object, {
      amountCents: null,
      amountPrecision: "approximate"
    });
    expect(errorsOf(approximateUnknown)).toContain(
      "expenses[0]: an approximate amount needs amountCents."
    );
  });

  it("exposes the strict schema for documentation and tooling", () => {
    expect(historyImportFileSchema.safeParse(validFile()).success).toBe(true);
  });
});

describe("history import plan rules", () => {
  const active = [
    { id: "s-oil", catalogueKey: "engine_oil_filter" as const },
    { id: "s-custom", catalogueKey: null }
  ];

  it("links work items to the single active schedule with the catalogue key", () => {
    expect(resolveWorkItemSchedule("engine_oil_filter", active, false)).toEqual({
      kind: "linked",
      scheduleId: "s-oil"
    });
    expect(resolveWorkItemSchedule(null, active, false)).toEqual({ kind: "unlinked" });
    expect(resolveWorkItemSchedule("brake_fluid", active, false)).toEqual({
      kind: "missing",
      catalogueKey: "brake_fluid"
    });
    expect(resolveWorkItemSchedule("brake_fluid", active, true)).toEqual({ kind: "unlinked" });
  });

  it("fills unknown acquisition fields, accepts identical ones and refuses different ones", () => {
    const acquisition = { date: "2025-10-15", odometerKm: 60_000, priceCents: null, note: null };
    expect(
      decideAcquisition(
        { acquiredOn: null, acquisitionKm: null, acquisitionPriceEurCents: 1 },
        acquisition
      )
    ).toEqual({
      ok: true,
      set: { acquiredOn: "2025-10-15", acquisitionKm: 60_000 },
      unchanged: []
    });
    expect(
      decideAcquisition(
        { acquiredOn: "2025-10-15", acquisitionKm: 60_000, acquisitionPriceEurCents: null },
        acquisition
      )
    ).toEqual({ ok: true, set: {}, unchanged: ["acquiredOn", "acquisitionKm"] });
    expect(
      decideAcquisition(
        { acquiredOn: "2025-10-16", acquisitionKm: 60_000, acquisitionPriceEurCents: null },
        acquisition
      )
    ).toEqual({ ok: false, conflicts: ["acquiredOn"] });
    expect(
      decideAcquisition(
        { acquiredOn: null, acquisitionKm: null, acquisitionPriceEurCents: null },
        null
      )
    ).toEqual({ ok: true, set: {}, unchanged: [] });
  });

  it("builds create inputs and detects changed content field by field", () => {
    const parsed = parseHistoryImport(validFile());
    if (!parsed.ok) throw new Error("fixture invalid");
    const event = parsed.value.events[1];
    const expense = event?.expenses[0];
    if (!event || !expense) throw new Error("fixture invalid");
    const input = importedEventInput(event, ["s-oil"], "key-1");
    expect(input).toMatchObject({
      ownershipScope: "owner",
      occurredOnLatest: "2025-12-31",
      odometerPrecision: "approximate",
      source: "invoice",
      workItems: [{ description: "Synthetic engine oil", scheduleId: "s-oil", performed: true }],
      expense: null
    });
    const stored: ServiceEventRecord = {
      id: "e1",
      ownerId: "o",
      vehicleId: "v",
      ...input,
      workItems: input.workItems.map((item, position) => ({
        id: `w${position}`,
        position,
        ...item
      })),
      expenses: [],
      createdAt: new Date(0),
      updatedAt: new Date(0)
    };
    expect(importedEventDifferences(stored, input)).toEqual([]);
    expect(
      importedEventDifferences({ ...stored, performer: "Synthetic", coverage: "warranty" }, input)
    ).toEqual(["performer", "coverage"]);
    expect(importedEventDifferences(stored, importedEventInput(event, [null], "key-1"))).toEqual([
      "workItems"
    ]);

    const expenseInput = importedExpenseInput(expense, "e1", "key-2");
    const storedExpense: ExpenseRecord = {
      id: "x1",
      ownerId: "o",
      vehicleId: "v",
      ...expenseInput,
      createdAt: new Date(0),
      updatedAt: new Date(0)
    };
    expect(importedExpenseDifferences(storedExpense, expenseInput)).toEqual([]);
    expect(
      importedExpenseDifferences({ ...storedExpense, amountCents: 1, eventId: null }, expenseInput)
    ).toEqual(["amountCents", "event"]);
  });
});
