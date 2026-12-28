import { describe, expect, it, vi } from "vitest";

import {
  DataExportService,
  buildExportPlan,
  csvDocument,
  csvEuros,
  csvText,
  exportFilename,
  exportFolderName,
  uniqueNames,
  type ExportAttachment,
  type ExportExpense,
  type ExportSnapshot
} from "./data-export";

const emptySnapshot: ExportSnapshot = {
  owner: { email: "owner@example.invalid", role: "member" },
  migration: "0019_synthetic",
  vehicles: [],
  odometerReadings: [],
  maintenanceCustomTypes: [],
  maintenanceSchedules: [],
  serviceEvents: [],
  expenses: [],
  actionItems: [],
  attachments: [],
  wheelSets: [],
  tireSets: [],
  tireUsagePeriods: [],
  fuelStations: [],
  refuels: [],
  modifications: [],
  factoryFacts: [],
  factoryOptions: [],
  factoryAttachments: [],
  galleryPhotos: [],
  galleryAlbums: [],
  guestLinks: [],
  reminderPreferences: [],
  bmwConnections: [],
  bmwVehicleLinks: [],
  telemetryLatest: []
};
const context = { exportedAt: new Date("2026-12-10T22:30:00Z"), appVersion: "0.0.1" };
const vehicle = (id: string, model: string, archivedAt: Date | null = null) => ({
  id,
  model,
  vin: null,
  archivedAt
});
const attachment = (id: string, overrides: Partial<ExportAttachment> = {}): ExportAttachment => ({
  id,
  vehicleId: "v1",
  storageKey: `key-${id}`,
  displayName: "Invoice.pdf",
  mediaType: "application/pdf",
  kind: "document",
  byteSize: 10,
  createdAt: new Date("2026-02-03T22:30:00Z"),
  links: [],
  ...overrides
});
const expense = (id: string, overrides: Partial<ExportExpense> = {}): ExportExpense => ({
  id,
  vehicleId: "v1",
  occurredOn: "2026-05-01",
  category: "other",
  amountCents: 100,
  amountPrecision: "exact",
  description: null,
  eventId: null,
  tireSetId: null,
  modificationId: null,
  ...overrides
});
const contentOf = (plan: ReturnType<typeof buildExportPlan>, path: string) => {
  const entry = plan.textEntries.find((candidate) => candidate.path === path);
  if (!entry) throw new Error(`${path} is missing.`);
  return entry.content;
};

describe("CSV", () => {
  it("starts with a BOM, ends lines with CRLF and quotes only what needs it", () => {
    expect(
      csvDocument(
        ["A", "B"],
        [
          ["plain", 'say "hi"'],
          ["one, two", "line\nbreak"],
          ["", "cr\rhere"]
        ]
      )
    ).toBe('﻿A,B\r\nplain,"say ""hi"""\r\n"one, two","line\nbreak"\r\n,"cr\rhere"\r\n');
  });

  it("makes formula text inert", () => {
    for (const start of ["=", "+", "-", "@", "\t", "\r"])
      expect(csvText(`${start}1+1`)).toBe(`'${start}1+1`);
    for (const start of ["  =", " +", "\u00a0-", "\n@"])
      expect(csvText(`${start}1+1`)).toBe(`'${start}1+1`);
    expect(csvText("  a=1")).toBe("  a=1");
    expect(csvText("a=1")).toBe("a=1");
    expect(csvText("")).toBe("");
    expect(csvText(null)).toBe("");
  });

  it("writes euros with two decimals and leaves unknown empty", () => {
    expect(csvEuros(0)).toBe("0.00");
    expect(csvEuros(5)).toBe("0.05");
    expect(csvEuros(123_450)).toBe("1234.50");
    expect(csvEuros(-70)).toBe("-0.70");
    expect(csvEuros(null)).toBe("");
  });
});

describe("names", () => {
  it("dates the file in Tallinn", () => {
    expect(exportFilename(new Date("2026-12-10T21:59:00Z"))).toBe("MBoard export 2026-12-10.zip");
    expect(exportFilename(new Date("2026-12-10T22:00:00Z"))).toBe("MBoard export 2026-12-11.zip");
  });

  it("makes a vehicle model a safe single folder name", () => {
    expect(exportFolderName("M2 Competition")).toBe("M2 Competition");
    expect(exportFolderName("../../etc/passwd")).not.toMatch(/[\\/]/);
    expect(exportFolderName("..")).not.toBe("..");
    expect(exportFolderName("a/b\\c")).not.toMatch(/[\\/]/);
    expect(exportFolderName("")).not.toBe("");
    for (const reserved of ["CON", "nul", "com1", "Aux.x"])
      expect(exportFolderName(reserved).startsWith("_")).toBe(true);
  });

  it("numbers repeated names, ignoring case", () => {
    const names = uniqueNames();
    expect([names("a", ".pdf"), names("A", ".pdf"), names("a", ".pdf"), names("a")]).toEqual([
      "a.pdf",
      "A (2).pdf",
      "a (3).pdf",
      "a"
    ]);
    // A name that already looks numbered is not handed out twice either.
    const clash = uniqueNames();
    expect([clash("b (2)"), clash("b"), clash("b")]).toEqual(["b (2)", "b", "b (3)"]);
  });
});

describe("buildExportPlan", () => {
  it("separates vehicles of one model and files of one name", () => {
    const plan = buildExportPlan(
      {
        ...emptySnapshot,
        vehicles: [vehicle("v1", "M2"), vehicle("v2", "M2")],
        attachments: [
          attachment("a1"),
          attachment("a2", { displayName: "invoice.PDF" }),
          attachment("a3", { vehicleId: "v2" }),
          attachment("a4", { displayName: "Vehicle.webp", kind: "image" })
        ],
        factoryAttachments: [{ vehicleId: "v1", attachmentId: "a4", role: "vehicle_image" }],
        galleryPhotos: [
          {
            id: "abcdef0123456789",
            vehicleId: "v2",
            storageKey: "key-photo",
            byteSize: 20,
            width: 4,
            height: 3,
            caption: null,
            takenLocal: null,
            placeName: null,
            placeCountryCode: null,
            createdAt: new Date("2026-02-03T22:30:00Z")
          }
        ]
      },
      context
    );
    expect(plan.files.map(({ path }) => path)).toEqual([
      "files/documents/M2/2026-02-04 Invoice.pdf",
      "files/documents/M2/2026-02-04 invoice (2).pdf",
      "files/documents/M2 (2)/2026-02-04 Invoice.pdf",
      "files/factory/M2/2026-02-04 Vehicle.webp",
      "files/gallery/M2 (2)/2026-02-04 abcdef01.webp"
    ]);
    // Storage keys stay out of everything that is written.
    expect(JSON.stringify(plan.textEntries)).not.toContain("key-");
    expect(plan.manifest([]).content).not.toContain("key-");
  });

  it("counts every record and names the missing files in the manifest", () => {
    const plan = buildExportPlan(
      {
        ...emptySnapshot,
        vehicles: [vehicle("v1", "M2"), vehicle("v2", "M3", new Date("2026-01-01T00:00:00Z"))],
        expenses: [expense("e1"), expense("e2")],
        attachments: [attachment("a1"), attachment("a2")]
      },
      context
    );
    const missing = plan.files[1]?.path ?? "";
    const manifest = JSON.parse(plan.manifest([missing]).content);
    expect(manifest).toMatchObject({
      exportedAt: "2026-12-10T22:30:00.000Z",
      appVersion: "0.0.1",
      latestMigration: "0019_synthetic",
      owner: { email: "owner@example.invalid", role: "member" },
      vehicles: [
        { id: "v1", model: "M2", vin: null, archived: false },
        { id: "v2", model: "M3", vin: null, archived: true }
      ],
      files: 1,
      missingFiles: [{ path: missing, id: "a2" }]
    });
    expect(manifest.counts).toMatchObject({ vehicles: 2, expenses: 2, attachments: 2, refuels: 0 });
    // One JSON file per counted kind.
    for (const name of Object.keys(manifest.counts))
      expect(Array.isArray(JSON.parse(contentOf(plan, `data/${name}.json`)))).toBe(true);
  });

  it("keeps an unknown amount unknown in every file", () => {
    const plan = buildExportPlan(
      {
        ...emptySnapshot,
        vehicles: [vehicle("v1", "M2")],
        serviceEvents: ["known", "partly", "none", "empty", "exact"].map((id) => ({
          id,
          vehicleId: "v1",
          occurredOn: "2026-05-01",
          occurredOnLatest: null,
          odometerKm: null,
          odometerPrecision: null,
          performer: null,
          notes: null,
          ownershipScope: "owner" as const,
          coverage: "none" as const,
          workItems: []
        })),
        expenses: [
          expense("e1", { eventId: "known", amountCents: 1_000 }),
          expense("e2", { eventId: "known", amountCents: 250, amountPrecision: "approximate" }),
          expense("e3", { eventId: "partly", amountCents: 500 }),
          expense("e4", { eventId: "partly", amountCents: null }),
          expense("e5", { eventId: "none", amountCents: null, amountPrecision: "approximate" }),
          expense("e6", { eventId: "exact", amountCents: 700 }),
          // An approximate flag without an amount says nothing about the total.
          expense("e7", { eventId: "exact", amountCents: null, amountPrecision: "approximate" })
        ]
      },
      context
    );
    expect(JSON.parse(contentOf(plan, "data/expenses.json"))[3].amountCents).toBeNull();
    const expenses = contentOf(plan, "csv/expenses.csv").split("\r\n");
    expect(expenses[2]).toBe("2026-05-01,M2,Other,2.50,yes,,service_event,known");
    expect(expenses[4]).toBe("2026-05-01,M2,Other,,,,service_event,partly");
    const history = contentOf(plan, "csv/service-history.csv").split("\r\n");
    expect(history[0]).toMatch(
      /,Total EUR,Total approximate,Expenses with unknown amount,Service event ID$/
    );
    // One approximate amount makes the whole total approximate; no total, no flag.
    expect(history[1]).toMatch(/,12\.50,yes,0,known$/);
    expect(history[2]).toMatch(/,5\.00,no,1,partly$/);
    expect(history[3]).toMatch(/,,,1,none$/);
    expect(history[4]).toMatch(/,,,0,empty$/);
    expect(history[5]).toMatch(/,7\.00,no,1,exact$/);
  });

  it("counts bytes as UTF-8", () => {
    const bytes = (model: string) =>
      buildExportPlan({ ...emptySnapshot, vehicles: [vehicle("v1", model)] }, context).byteTotal;
    // The model appears once, in data/vehicles.json: 2 + 3 + 4 bytes instead of 1 + 1 + 1.
    expect(bytes("Õ€😀") - bytes("abc")).toBe(6);
    const plan = buildExportPlan({ ...emptySnapshot, attachments: [attachment("a1")] }, context);
    const without = buildExportPlan({ ...emptySnapshot, attachments: [] }, context);
    const text = (entries: typeof plan.textEntries) =>
      entries.reduce((sum, { content }) => sum + content.length, 0);
    // Everything else here is ASCII except the three CSV byte-order marks; the file adds its 10.
    expect(plan.byteTotal).toBe(text(plan.textEntries) + 3 * 2 + 10);
    expect(without.byteTotal).toBe(text(without.textEntries) + 3 * 2);
  });
});

describe("DataExportService", () => {
  it("audits counts and bytes only", async () => {
    const recordDownload = vi.fn(async () => undefined);
    const service = new DataExportService(
      {
        snapshot: async () => ({
          ...emptySnapshot,
          vehicles: [vehicle("v1", "Private model")],
          attachments: [attachment("a1", { displayName: "Private.pdf" })]
        }),
        recordDownload
      },
      { appVersion: "0.0.1" }
    );
    const plan = await service.prepare(
      { userId: "owner", email: "owner@example.invalid", role: "member" },
      context.exportedAt
    );
    expect(recordDownload).toHaveBeenCalledWith(
      "owner",
      `Owner downloaded a data export (vehicles: 1, records: 2, files: 1, bytes: ${plan.byteTotal}).`
    );
  });
});
