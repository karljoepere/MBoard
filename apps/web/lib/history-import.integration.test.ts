/**
 * Milestone 5c history importer against the guarded `mboard_test` database. Every file is
 * synthetic and generated here into a temporary directory; nothing under `private/` is used.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AttachmentRepository,
  GarageRepository,
  MaintenanceRepository,
  OdometerRepository,
  createDatabase,
  readDatabaseEnvironment,
  users
} from "@mboard/db";
import {
  MaintenanceService,
  type ApplicationPrincipal,
  type FileStorage,
  type VehicleWrite
} from "@mboard/domain";
import { LocalFileStorage } from "@mboard/integrations";
import { syntheticPdf } from "@mboard/integrations/testing";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  importIdempotencyKey,
  runHistoryImport,
  type HistoryImportOptions
} from "./server/history-import";

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Import integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Import integration requires the guarded mboard_test database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const garage = new GarageRepository(runtime.db);
const clock = () => new Date("2026-06-15T09:00:00Z");
const maintenance = new MaintenanceService(
  garage,
  new OdometerRepository(runtime.db),
  new MaintenanceRepository(runtime.db),
  clock
);
const attachments = new AttachmentRepository(runtime.db);

const ownerA = randomUUID();
const ownerB = randomUUID();
const emailA = `import-owner-a-${ownerA.slice(0, 8)}@example.invalid`;
const emailB = `import-owner-b-${ownerB.slice(0, 8)}@example.invalid`;
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});

const vehicleWrite = (model: string, vin: string): VehicleWrite => ({
  registrationNumber: null,
  vin,
  model,
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: null,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
});

let directory = "";
let storageRoot = "";
let storage: LocalFileStorage;
const processor = new SharpUploadProcessor();
const invoicePdf = syntheticPdf("Synthetic import invoice");
const reportPdf = syntheticPdf("Synthetic service report", 64);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A complete synthetic import file; `vin` selects the vehicle. */
function importFile(vin: string, overrides: Record<string, unknown> = {}) {
  return {
    format: "mboard-history-import",
    version: 1,
    vehicle: {
      vin,
      acquisition: {
        date: "2025-10-15",
        odometerKm: 60_000,
        priceCents: 4_500_000,
        note: "Synthetic acquisition note"
      }
    },
    documents: [
      {
        key: "invoice",
        path: "docs/invoice.pdf",
        sha256: sha(invoicePdf),
        displayName: "Synthetic invoice 1001"
      },
      {
        key: "report",
        path: "docs/report.pdf",
        sha256: sha(reportPdf),
        displayName: "Synthetic report"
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
        workItems: [{ description: "Synthetic oil service", schedule: null }],
        documents: ["report"]
      },
      {
        key: "po-2",
        ownership: "previous_owner",
        date: "2022-04-01",
        dateLatest: "2022-04-30",
        odometerKm: 32_000,
        odometerPrecision: "approximate",
        performer: "Synthetic Dealer",
        coverage: "warranty",
        source: "bmw_service_report",
        sourceReference: null,
        notes: null,
        workItems: [{ description: "Synthetic warranty repair", schedule: null }],
        documents: ["report"]
      },
      {
        key: "own-1",
        ownership: "owner",
        date: "2025-11-06",
        dateLatest: null,
        odometerKm: 61_500,
        odometerPrecision: "approximate",
        performer: "Synthetic Workshop",
        coverage: "none",
        source: "invoice",
        sourceReference: "Synthetic invoice 1001",
        notes: null,
        workItems: [
          { description: "Synthetic engine oil", schedule: "engine_oil_filter" },
          { description: "Synthetic wipers", schedule: null }
        ],
        expenses: [
          {
            key: "own-1-service",
            category: "maintenance",
            amountCents: 104_000,
            amountPrecision: "exact",
            description: "Synthetic service",
            documents: ["invoice"]
          },
          {
            key: "own-1-part",
            category: "repairs",
            amountCents: 25_000,
            amountPrecision: "approximate",
            description: "Synthetic part"
          }
        ],
        documents: ["invoice"]
      },
      {
        key: "own-2",
        ownership: "owner",
        date: "2025-12-01",
        dateLatest: "2025-12-31",
        odometerKm: null,
        odometerPrecision: null,
        performer: null,
        coverage: "insurance",
        source: "owner_record",
        sourceReference: null,
        notes: "Synthetic covered repair",
        workItems: [{ description: "Synthetic windscreen", schedule: null }]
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
        description: "Synthetic registration fee",
        source: "bank_record",
        sourceReference: null
      },
      {
        key: "tyres-1",
        date: "2025-03-01",
        dateLatest: "2025-05-31",
        category: "wheels_tires",
        amountCents: 80_000,
        amountPrecision: "approximate",
        description: "Synthetic tyre set",
        source: "owner_record",
        sourceReference: null
      }
    ],
    ...overrides
  };
}

async function writeImport(file: unknown, documents = true): Promise<string> {
  const folder = await mkdtemp(join(directory, "import-"));
  if (documents) {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(folder, "docs"));
    await writeFile(join(folder, "docs", "invoice.pdf"), invoicePdf);
    await writeFile(join(folder, "docs", "report.pdf"), reportPdf);
  }
  const path = join(folder, "history-import.json");
  await writeFile(path, JSON.stringify(file, null, 2), "utf8");
  return path;
}

async function run(
  filePath: string,
  overrides: Partial<HistoryImportOptions> = {}
): Promise<{ outcome: Awaited<ReturnType<typeof runHistoryImport>>; output: string }> {
  const lines: string[] = [];
  const outcome = await runHistoryImport({
    filePath,
    ownerEmail: emailA,
    apply: false,
    allowUnlinked: false,
    appEnv: "test",
    db: runtime.db,
    storage,
    processor,
    quotaBytes: 250 * 1024 * 1024,
    clock,
    write: (line) => lines.push(line),
    ...overrides
  });
  return { outcome, output: lines.join("\n") };
}

// The web package has no drizzle-orm dependency, so direct reads use plain SQL.
async function odometerRows(ownerId: string): Promise<unknown[]> {
  return (
    await administrative.pool.query("select id from odometer_readings where owner_id = $1", [
      ownerId
    ])
  ).rows;
}

async function auditRows(ownerId: string): Promise<Array<{ safe_summary: string | null }>> {
  return (
    await administrative.pool.query<{ safe_summary: string | null }>(
      "select safe_summary from audit_records where owner_id = $1 order by created_at, id",
      [ownerId]
    )
  ).rows;
}

async function storedFiles(fileStorage: FileStorage = storage): Promise<string[]> {
  const keys: string[] = [];
  for await (const entry of fileStorage.entries()) keys.push(entry.key);
  return keys.sort();
}

async function snapshot(vehicleId: string, ownerId = ownerA) {
  const [events, expenses, files] = await Promise.all([
    maintenance.events(principal(ownerId), vehicleId),
    maintenance.expenses(principal(ownerId), vehicleId),
    attachments.listVehicle(ownerId, vehicleId)
  ]);
  return {
    events: events.length,
    expenses: expenses.length,
    attachments: files.length,
    links: files.reduce((total, file) => total + file.links.length, 0)
  };
}

const vins = {
  main: "SYNTHVNA000000001",
  unlinked: "SYNTHVNA000000002",
  failing: "SYNTHVNA000000003",
  checksum: "SYNTHVNA000000004"
};
const vehicleIds: Record<keyof typeof vins, string> = {
  main: "",
  unlinked: "",
  failing: "",
  checksum: ""
};
let oilScheduleId = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "mboard-import-test-"));
  storageRoot = await mkdtemp(join(tmpdir(), "mboard-import-storage-"));
  storage = new LocalFileStorage(storageRoot);
  await administrative.db.insert(users).values([
    {
      id: ownerA,
      email: emailA,
      name: "Synthetic Import Owner A",
      emailVerified: true,
      applicationAccessEnabled: true
    },
    {
      id: ownerB,
      email: emailB,
      name: "Synthetic Import Owner B",
      emailVerified: true,
      applicationAccessEnabled: true
    }
  ]);
  for (const name of Object.keys(vins) as Array<keyof typeof vins>)
    vehicleIds[name] = (
      await garage.create(ownerA, vehicleWrite(`Synthetic ${name}`, vins[name]))
    ).id;
  await garage.create(ownerB, vehicleWrite("Synthetic B", "SYNTHVNB000000001"));
  for (const name of ["main", "failing", "checksum"] as const) {
    const schedule = await maintenance.createSchedule(principal(ownerA), vehicleIds[name], {
      type: { kind: "catalogue", key: "engine_oil_filter" },
      intervalKm: 10_000,
      intervalMonths: 12,
      notes: null,
      baselineOn: null,
      baselineKm: null
    });
    if (!schedule.ok) throw new Error("Synthetic schedule could not be created.");
    if (name === "main") oilScheduleId = schedule.value.id;
  }
});

afterAll(async () => {
  // Remove this suite's attachment rows (their files live in the temporary storage removed below)
  // so suites that verify the whole attachments table see only their own rows.
  for (const table of [
    "service_event_attachments",
    "expense_attachments",
    "action_item_attachments",
    "attachments"
  ])
    await administrative.pool.query(`delete from ${table} where owner_id = any($1::uuid[])`, [
      [ownerA, ownerB]
    ]);
  await Promise.all([administrative.pool.end(), runtime.pool.end()]);
  await rm(directory, { recursive: true, force: true });
  await rm(storageRoot, { recursive: true, force: true });
});

describe("history import CLI runner", () => {
  it("refuses APP_ENV=production before reading anything", async () => {
    const { outcome, output } = await run(join(directory, "does-not-exist.json"), {
      appEnv: "production",
      apply: true
    });
    expect(outcome).toEqual({ ok: false, stage: "refused" });
    expect(output).toContain("does not run with APP_ENV=production");
  });

  it("dry run validates and prints the plan but writes no rows and no files", async () => {
    const path = await writeImport(importFile(vins.main));
    const before = await snapshot(vehicleIds.main);
    const filesBefore = await storedFiles();
    const readingsBefore = await odometerRows(ownerA);
    const { outcome, output } = await run(path);
    expect(outcome).toEqual({ ok: true, mode: "dry_run" });
    expect(await snapshot(vehicleIds.main)).toEqual(before);
    expect(await storedFiles()).toEqual(filesBefore);
    expect(await odometerRows(ownerA)).toHaveLength(readingsBefore.length);
    expect((await garage.find(ownerA, vehicleIds.main))?.acquiredOn).toBeNull();
    expect(output).toContain("DRY RUN");
    expect(output).toContain("Events: 4 (2 owner, 2 previous owner) · 4 new · 0 already imported");
    expect(output).toContain("Work items: 5 (1 linked to schedules, 4 unlinked)");
    expect(output).toContain(
      "Expenses: 4 · total ≈€2,140.00 across 4 known amounts (2 approximate) · 4 new · 0 already imported"
    );
    expect(output).toContain("Documents: 2 (2 to upload, 0 already stored)");
    expect(output).toContain("Document links: 4 (4 new, 0 existing)");
    expect(output).toContain(
      "  event   po-2 · Apr 2022 · Synthetic Dealer · no cost · previous owner · new"
    );
    expect(output).toContain(
      "    expense own-1-part · 6 Nov 2025 · Synthetic Workshop · ≈€250.00 · new"
    );
    expect(output).toContain("  expense tyres-1 · Mar–May 2025 · — · ≈€800.00 · new");
    expect(output).toContain("Note (dry run only, not stored): Synthetic acquisition note");
    // Document contents never reach the output.
    expect(output).not.toContain("%PDF");
  });

  it("applies in one transaction, then a re-run changes nothing", async () => {
    const path = await writeImport(importFile(vins.main));
    const filesBefore = await storedFiles();
    const auditBefore = await auditRows(ownerA);
    const { outcome, output } = await run(path, { apply: true });
    expect(output).toContain("Import complete");
    expect(outcome).toEqual({ ok: true, mode: "applied" });
    expect(output).not.toContain("Synthetic acquisition note");
    expect(await snapshot(vehicleIds.main)).toEqual({
      events: 4,
      expenses: 4,
      attachments: 2,
      links: 4
    });
    expect(await storedFiles()).toHaveLength(filesBefore.length + 2);

    const vehicle = await garage.find(ownerA, vehicleIds.main);
    expect(vehicle).toMatchObject({
      acquiredOn: "2025-10-15",
      acquisitionKm: 60_000,
      acquisitionPriceEurCents: 4_500_000
    });
    const own1 = await maintenance.eventByIdempotencyKey(
      principal(ownerA),
      vehicleIds.main,
      importIdempotencyKey(vehicleIds.main, "event", "own-1")
    );
    expect(own1).toMatchObject({
      ownershipScope: "owner",
      occurredOn: "2025-11-06",
      occurredOnLatest: null,
      odometerKm: 61_500,
      odometerPrecision: "approximate",
      coverage: "none",
      source: "invoice",
      sourceReference: "Synthetic invoice 1001",
      workItems: [
        { description: "Synthetic engine oil", scheduleId: oilScheduleId, performed: true },
        { description: "Synthetic wipers", scheduleId: null, performed: true }
      ]
    });
    if (!own1 || own1 === "conflict") throw new Error("unreachable");
    expect(
      own1.expenses.map((expense) => [
        expense.category,
        expense.amountCents,
        expense.amountPrecision,
        expense.source
      ])
    ).toEqual([
      ["maintenance", 104_000, "exact", "invoice"],
      ["repairs", 25_000, "approximate", "invoice"]
    ]);
    const po2 = await maintenance.eventByIdempotencyKey(
      principal(ownerA),
      vehicleIds.main,
      importIdempotencyKey(vehicleIds.main, "event", "po-2")
    );
    expect(po2).toMatchObject({
      ownershipScope: "previous_owner",
      occurredOnLatest: "2022-04-30",
      coverage: "warranty",
      source: "bmw_service_report",
      expenses: []
    });

    // One attachment per document; the report is shared by both previous-owner events.
    const files = await attachments.listVehicle(ownerA, vehicleIds.main);
    const report = files.find((file) => file.sha256 === sha(reportPdf));
    const invoice = files.find((file) => file.sha256 === sha(invoicePdf));
    expect(report?.links.map((link) => link.kind).sort()).toEqual([
      "service_event",
      "service_event"
    ]);
    expect(invoice?.links.map((link) => link.kind).sort()).toEqual(["expense", "service_event"]);
    expect(invoice?.displayName).toBe("Synthetic invoice 1001.pdf");

    // History: previous-owner jobs are separate and never counted in costs.
    const history = await maintenance.history(principal(ownerA), vehicleIds.main);
    expect(history?.entries.map((entry) => entry.kind)).toEqual([
      "event",
      "event",
      "expense",
      "expense"
    ]);
    expect(history?.previousOwnerEvents).toHaveLength(2);
    expect(history?.costs).toEqual({
      recordedCents: 214_000,
      knownCount: 4,
      approximateCount: 2,
      unknownCount: 0
    });

    // Event odometers never enter odometer history.
    expect(await odometerRows(ownerA)).toHaveLength(0);
    // Audit rows exist for the writes and never contain file names or free text.
    const audit = await auditRows(ownerA);
    const added = audit.slice(auditBefore.length);
    expect(added.length).toBeGreaterThan(0);
    const summaries = audit.map((row) => row.safe_summary ?? "").join("\n");
    for (const forbidden of [
      "invoice.pdf",
      "report.pdf",
      "Synthetic invoice 1001",
      "Synthetic Workshop",
      "Synthetic covered repair"
    ])
      expect(summaries).not.toContain(forbidden);

    // Re-run: already imported, nothing changes.
    const filesAfter = await storedFiles();
    const dry = await run(path);
    expect(dry.outcome).toEqual({ ok: true, mode: "dry_run" });
    expect(dry.output).toContain(
      "Events: 4 (2 owner, 2 previous owner) · 0 new · 4 already imported"
    );
    expect(dry.output).toContain("Documents: 2 (0 to upload, 2 already stored)");
    expect(dry.output).toContain("Document links: 4 (0 new, 4 existing)");
    expect(dry.output).toContain(
      "  event   own-1 · 6 Nov 2025 · Synthetic Workshop · €1,040.00 + ≈€250.00 · already imported"
    );
    const again = await run(path, { apply: true });
    expect(again.outcome).toEqual({ ok: true, mode: "nothing_to_do" });
    expect(await snapshot(vehicleIds.main)).toEqual({
      events: 4,
      expenses: 4,
      attachments: 2,
      links: 4
    });
    expect(await storedFiles()).toEqual(filesAfter);
  });

  it("refuses a re-run whose content differs, and a different acquisition, writing nothing", async () => {
    const changed = importFile(vins.main);
    const event = (changed.events as Array<Record<string, unknown>>)[3];
    if (event) event.performer = "Synthetic Other Workshop";
    const path = await writeImport(changed);
    const before = await snapshot(vehicleIds.main);
    const files = await storedFiles();
    const { outcome, output } = await run(path, { apply: true });
    expect(outcome).toEqual({ ok: false, stage: "plan" });
    expect(output).toContain(
      'events[3] "own-2": already imported with different content (performer).'
    );
    expect(await snapshot(vehicleIds.main)).toEqual(before);
    expect(await storedFiles()).toEqual(files);

    const otherPrice = importFile(vins.main);
    (otherPrice.vehicle as { acquisition: { priceCents: number } }).acquisition.priceCents =
      4_400_000;
    const conflict = await run(await writeImport(otherPrice));
    expect(conflict.outcome).toEqual({ ok: false, stage: "plan" });
    expect(conflict.output).toContain("already has a different acquisition price");
  });

  it("refuses a SHA-256 mismatch before anything is written", async () => {
    const file = importFile(vins.checksum);
    const documents = file.documents as Array<{ sha256: string }>;
    if (documents[0]) documents[0].sha256 = "0".repeat(64);
    const files = await storedFiles();
    const { outcome, output } = await run(await writeImport(file), { apply: true });
    expect(outcome).toEqual({ ok: false, stage: "plan" });
    expect(output).toContain('documents[0] "invoice": SHA-256 mismatch');
    expect(await snapshot(vehicleIds.checksum)).toEqual({
      events: 0,
      expenses: 0,
      attachments: 0,
      links: 0
    });
    expect(await storedFiles()).toEqual(files);
    expect((await garage.find(ownerA, vehicleIds.checksum))?.acquiredOn).toBeNull();
  });

  it("requires the schedule, or imports the work unlinked with --allow-unlinked as a warning", async () => {
    const path = await writeImport(importFile(vins.unlinked));
    const missing = await run(path, { apply: true });
    expect(missing.outcome).toEqual({ ok: false, stage: "plan" });
    expect(missing.output).toContain(
      'events[2] "own-1".workItems[0]: the vehicle has no single active "engine_oil_filter" schedule'
    );
    expect(await snapshot(vehicleIds.unlinked)).toEqual({
      events: 0,
      expenses: 0,
      attachments: 0,
      links: 0
    });

    const allowed = await run(path, { apply: true, allowUnlinked: true });
    expect(allowed.outcome).toEqual({ ok: true, mode: "applied" });
    expect(allowed.output).toContain(
      'Warnings (1):\n  - events[2] "own-1".workItems[0]: no single active "engine_oil_filter" schedule; imported unlinked (--allow-unlinked).'
    );
    const own1 = await maintenance.eventByIdempotencyKey(
      principal(ownerA),
      vehicleIds.unlinked,
      importIdempotencyKey(vehicleIds.unlinked, "event", "own-1")
    );
    expect(own1).toMatchObject({ workItems: [{ scheduleId: null }, { scheduleId: null }] });
  });

  it("rolls back every row and removes written files when the run fails part-way", async () => {
    const path = await writeImport(importFile(vins.failing));
    const files = await storedFiles();
    let documentsWritten = 0;
    const { outcome, output } = await run(path, {
      apply: true,
      afterWrite: ({ kind }) => {
        if (kind !== "document") return;
        documentsWritten += 1;
        // Fail after the second document file was stored and linked.
        if (documentsWritten === 3) throw new Error("Synthetic failure");
      }
    });
    expect(documentsWritten).toBe(3);
    expect(outcome).toEqual({ ok: false, stage: "apply" });
    expect(output).toContain("Import failed and was rolled back; nothing was written.");
    expect(await snapshot(vehicleIds.failing)).toEqual({
      events: 0,
      expenses: 0,
      attachments: 0,
      links: 0
    });
    expect(await storedFiles()).toEqual(files);
    expect((await garage.find(ownerA, vehicleIds.failing))?.acquiredOn).toBeNull();
  });

  it("never resolves another owner's vehicle: a foreign VIN is not found", async () => {
    const path = await writeImport(importFile(vins.main));
    const asB = await run(path, { ownerEmail: emailB, apply: true });
    expect(asB.outcome).toEqual({ ok: false, stage: "plan" });
    expect(asB.output).toContain("Vehicle: this owner has no active vehicle with the file's VIN.");
    const fromB = await run(await writeImport(importFile("SYNTHVNB000000001")), { apply: true });
    expect(fromB.outcome).toEqual({ ok: false, stage: "plan" });
    expect(fromB.output).toContain(
      "Vehicle: this owner has no active vehicle with the file's VIN."
    );
    const unknownOwner = await run(path, { ownerEmail: "nobody@example.invalid" });
    expect(unknownOwner.output).toContain("Owner: no admitted MBoard user has this email.");
  });

  it("rejects invalid files with path-only messages", async () => {
    const invalid = importFile(vins.main, { unexpected: true });
    const { outcome, output } = await run(await writeImport(invalid, false));
    expect(outcome).toEqual({ ok: false, stage: "invalid" });
    expect(output).toContain('file: Unrecognized key: "unexpected"');
    const escaping = importFile(vins.checksum);
    (escaping.documents as Array<{ path: string }>)[0]!.path = "../outside.pdf";
    const outside = await run(await writeImport(escaping));
    expect(outside.output).toContain(
      "the path must be relative and inside the import file's directory"
    );
  });
});
