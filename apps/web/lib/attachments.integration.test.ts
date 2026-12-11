import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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
  AttachmentService,
  MaintenanceService,
  storedFileRemover,
  type ApplicationPrincipal,
  type AttachmentTarget,
  type FileStorage,
  type UploadProcessorPort,
  type VehicleWrite
} from "@mboard/domain";
import { LocalFileStorage } from "@mboard/integrations";
import {
  syntheticJpegWithGps,
  syntheticPdf,
  SYNTHETIC_EXIF_MARKER
} from "@mboard/integrations/testing";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("Attachment integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Attachment integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Attachment integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Attachment integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());
const garage = new GarageRepository(runtime.db);
const repository = new AttachmentRepository(runtime.db);
const maintenanceRepository = new MaintenanceRepository(runtime.db);

let storageRoot = "";
let storage: LocalFileStorage;
const log = vi.fn();
const processor = new SharpUploadProcessor();

function attachmentService(
  options: { quotaBytes?: number; storage?: FileStorage; processor?: UploadProcessorPort } = {}
) {
  return new AttachmentService(
    garage,
    repository,
    options.storage ?? storage,
    options.processor ?? processor,
    { quotaBytes: options.quotaBytes ?? 250 * 1024 * 1024, log }
  );
}

function maintenanceService(fileStorage: FileStorage = storage) {
  return new MaintenanceService(
    garage,
    new OdometerRepository(runtime.db),
    maintenanceRepository,
    () => new Date("2026-06-15T09:00:00Z"),
    storedFileRemover(fileStorage, log)
  );
}

const ownerA = randomUUID();
const ownerB = randomUUID();
const quotaOwner = randomUUID();
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});

const vehicleWrite = (model: string): VehicleWrite => ({
  registrationNumber: null,
  vin: null,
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

let vehicleA = "";
let secondVehicleA = "";
let vehicleB = "";
let quotaVehicle = "";

async function createEvent(ownerId: string, vehicleId: string, withExpense = false) {
  const result = await maintenanceRepository.createEvent(ownerId, vehicleId, {
    ownershipScope: "owner",
    occurredOnLatest: null,
    odometerPrecision: null,
    coverage: "none",
    source: "app",
    sourceReference: null,
    occurredOn: "2026-05-02",
    odometerKm: null,
    performer: null,
    notes: null,
    workItems: [{ description: "Synthetic work", scheduleId: null, performed: true }],
    idempotencyKey: randomUUID(),
    expense: withExpense
      ? {
          category: "maintenance",
          amountCents: 1000,
          amountPrecision: "exact",
          description: "Synthetic payment"
        }
      : null
  });
  if (!result.ok) throw new Error("Synthetic event could not be created.");
  return result.value.record;
}

async function createActionItem(ownerId: string, vehicleId: string) {
  const result = await maintenanceRepository.createActionItem(ownerId, vehicleId, {
    kind: "task",
    title: "Synthetic task",
    status: "open",
    priority: "low",
    deadlineOn: null,
    estimatedCostCents: null,
    notes: null,
    resolvedByEventId: null,
    idempotencyKey: randomUUID()
  });
  if (!result.ok) throw new Error("Synthetic action item could not be created.");
  return result.value.record;
}

async function createStandaloneExpense(ownerId: string, vehicleId: string) {
  const result = await maintenanceRepository.createExpense(ownerId, vehicleId, {
    occurredOn: "2026-05-03",
    occurredOnLatest: null,
    category: "other",
    amountCents: null,
    amountPrecision: "exact",
    description: null,
    eventId: null,
    tireSetId: null,
    modificationId: null,
    source: "app",
    sourceReference: null,
    idempotencyKey: randomUUID()
  });
  if (!result.ok) throw new Error("Synthetic expense could not be created.");
  return result.value.record;
}

async function uploadPdf(
  service: AttachmentService,
  ownerId: string,
  vehicleId: string,
  target: AttachmentTarget,
  padding = 0
) {
  const result = await service.upload(principal(ownerId), vehicleId, {
    target,
    originalName: "Synthetic invoice.pdf",
    bytes: syntheticPdf(`synthetic ${randomUUID()}`, padding)
  });
  if (!result.ok) throw new Error(`Synthetic upload failed: ${result.error}`);
  return result.value;
}

async function storedKeys(): Promise<string[]> {
  const keys: string[] = [];
  for await (const entry of storage.entries()) keys.push(entry.key);
  return keys.sort();
}

async function readStored(key: string): Promise<Buffer> {
  const stream = await storage.readStream(key);
  if (!stream) throw new Error("Stored file missing.");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "mboard-integration-storage-"));
  storage = new LocalFileStorage(storageRoot);
  await administrative.db.insert(users).values(
    [ownerA, ownerB, quotaOwner].map((id, index) => ({
      id,
      email: `attachments-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Attachment Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = (await garage.create(ownerA, vehicleWrite("Synthetic A"))).id;
  secondVehicleA = (await garage.create(ownerA, vehicleWrite("Synthetic A2"))).id;
  vehicleB = (await garage.create(ownerB, vehicleWrite("Synthetic B"))).id;
  quotaVehicle = (await garage.create(quotaOwner, vehicleWrite("Synthetic quota"))).id;
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
  await rm(storageRoot, { recursive: true, force: true });
});

describe("upload, processing and links", () => {
  it("stores a PDF unchanged and an image re-encoded without metadata, with safe audit rows", async () => {
    const service = attachmentService();
    const event = await createEvent(ownerA, vehicleA);
    const target = { kind: "service_event" as const, id: event.id };
    const pdfBytes = syntheticPdf("synthetic stored unchanged");
    const pdf = await service.upload(principal(ownerA), vehicleA, {
      target,
      originalName: "..\\Private folder\\Workshop invoice.PDF",
      bytes: pdfBytes
    });
    expect(pdf).toMatchObject({
      ok: true,
      value: { kind: "document", mediaType: "application/pdf", displayName: "Workshop invoice.pdf" }
    });
    if (!pdf.ok) throw new Error("unreachable");
    expect((await readStored(pdf.value.storageKey)).equals(Buffer.from(pdfBytes))).toBe(true);

    const jpeg = await service.upload(principal(ownerA), vehicleA, {
      target,
      originalName: "IMG_1234.jpg",
      bytes: await syntheticJpegWithGps()
    });
    if (!jpeg.ok) throw new Error(`Image upload failed: ${jpeg.error}`);
    expect(jpeg.value).toMatchObject({ kind: "image", mediaType: "image/webp" });
    const stored = await readStored(jpeg.value.storageKey);
    expect(stored.includes(Buffer.from(SYNTHETIC_EXIF_MARKER))).toBe(false);
    expect(stored.includes(Buffer.from("Exif"))).toBe(false);
    expect(jpeg.value.byteSize).toBe(stored.length);
    expect(jpeg.value.sha256).toBe(createHash("sha256").update(stored).digest("hex"));
    // The storage key is a random UUID with no trace of the original name.
    expect(jpeg.value.storageKey).toMatch(/^[0-9a-f-]{36}$/);

    const listed = await service.listForTarget(principal(ownerA), vehicleA, target);
    expect(listed?.map((item) => item.id).sort()).toEqual([pdf.value.id, jpeg.value.id].sort());

    const audits = (
      await administrative.pool.query<{ action: string; summary: string | null }>(
        "select action, safe_summary as summary from audit_records where owner_id = $1",
        [ownerA]
      )
    ).rows;
    const uploads = audits.filter((row) => row.action === "attachment.uploaded");
    expect(uploads).toHaveLength(2);
    for (const row of audits) {
      expect(row.summary ?? "").not.toMatch(/invoice|IMG_1234|Private folder|\.pdf|\.webp/i);
      expect(row.summary ?? "").not.toContain(pdf.value.storageKey);
    }
  });

  it("attaches one file to several records of the same vehicle only", async () => {
    const service = attachmentService();
    const event = await createEvent(ownerA, vehicleA);
    const item = await createActionItem(ownerA, vehicleA);
    const otherVehicleItem = await createActionItem(ownerA, secondVehicleA);
    const file = await uploadPdf(service, ownerA, vehicleA, {
      kind: "service_event",
      id: event.id
    });
    const linked = await service.link(principal(ownerA), vehicleA, file.id, {
      kind: "action_item",
      id: item.id
    });
    expect(linked).toMatchObject({ ok: true, value: { created: true } });
    if (!linked.ok) throw new Error("unreachable");
    expect(linked.value.record.links).toHaveLength(2);
    // Idempotent per pair.
    expect(
      await service.link(principal(ownerA), vehicleA, file.id, { kind: "action_item", id: item.id })
    ).toMatchObject({ ok: true, value: { created: false } });
    // Another vehicle's record of the same owner, through either vehicle path.
    expect(
      await service.link(principal(ownerA), vehicleA, file.id, {
        kind: "action_item",
        id: otherVehicleItem.id
      })
    ).toEqual({ ok: false, error: "target_not_found" });
    expect(
      await service.link(principal(ownerA), secondVehicleA, file.id, {
        kind: "action_item",
        id: otherVehicleItem.id
      })
    ).toEqual({ ok: false, error: "not_found" });
    // The composite FKs refuse a cross-vehicle link even without RLS (migration role).
    await expect(
      administrative.pool.query(
        "insert into action_item_attachments (owner_id, vehicle_id, attachment_id, action_item_id) values ($1, $2, $3, $4)",
        [ownerA, vehicleA, file.id, otherVehicleItem.id]
      )
    ).rejects.toThrow();
    await expect(
      administrative.pool.query(
        "insert into action_item_attachments (owner_id, vehicle_id, attachment_id, action_item_id) values ($1, $2, $3, $4)",
        [ownerA, secondVehicleA, file.id, otherVehicleItem.id]
      )
    ).rejects.toThrow();
  });
});

describe("tenant isolation for attachments", () => {
  it("treats foreign and guessed identifiers exactly like nonexistent ones", async () => {
    const service = attachmentService();
    const event = await createEvent(ownerA, vehicleA);
    const victimFile = await uploadPdf(service, ownerA, vehicleA, {
      kind: "service_event",
      id: event.id
    });
    const attackerEvent = await createEvent(ownerB, vehicleB);
    const attacker = principal(ownerB);
    const target = { kind: "service_event" as const, id: event.id };

    expect(await service.vehicleAttachments(attacker, vehicleA)).toBeNull();
    expect(await service.listForTarget(attacker, vehicleA, target)).toBeNull();
    expect(await service.listForTarget(attacker, vehicleB, target)).toBeNull();
    expect(await service.find(attacker, vehicleA, victimFile.id)).toBeNull();
    expect(await service.find(attacker, vehicleB, victimFile.id)).toBeNull();
    expect(await service.open(attacker, vehicleA, victimFile.id)).toBeNull();
    expect(await service.open(attacker, vehicleB, victimFile.id)).toBeNull();
    expect(await service.open(attacker, vehicleB, randomUUID())).toBeNull();
    // Linking the victim's file to the attacker's own record, and vice versa.
    expect(
      await service.link(attacker, vehicleB, victimFile.id, {
        kind: "service_event",
        id: attackerEvent.id
      })
    ).toEqual({ ok: false, error: "not_found" });
    const attackerFile = await uploadPdf(service, ownerB, vehicleB, {
      kind: "service_event",
      id: attackerEvent.id
    });
    expect(await service.link(attacker, vehicleB, attackerFile.id, target)).toEqual({
      ok: false,
      error: "target_not_found"
    });
    expect(await service.unlink(attacker, vehicleB, victimFile.id, target, true)).toEqual({
      ok: false,
      error: "not_found"
    });
    expect(await service.unlink(attacker, vehicleA, victimFile.id, target, true)).toEqual({
      ok: false,
      error: "not_found"
    });
    // Uploading into the victim's record through either vehicle.
    for (const vehicleId of [vehicleA, vehicleB])
      expect(
        (
          await service.upload(attacker, vehicleId, {
            target,
            originalName: "x.pdf",
            bytes: syntheticPdf()
          })
        ).ok
      ).toBe(false);
    // Deleting the victim's records with guessed IDs.
    const maintenance = maintenanceService();
    expect(await maintenance.deleteEvent(attacker, vehicleB, event.id, true, true)).toEqual({
      ok: false,
      error: "not_found"
    });

    // Repository level with the attacker's owner context.
    expect(await repository.listVehicle(ownerB, vehicleA)).toEqual([]);
    expect(await repository.find(ownerB, vehicleA, victimFile.id)).toBeNull();
    expect(await repository.targetExists(ownerB, vehicleA, target)).toBe(false);
    expect(await repository.unlink(ownerB, vehicleA, victimFile.id, target, true)).toEqual({
      ok: false,
      error: "not_found"
    });

    // The victim's file and link are untouched.
    expect(await service.find(principal(ownerA), vehicleA, victimFile.id)).toMatchObject({
      links: [target]
    });
    expect(await storage.exists(victimFile.storageKey)).toBe(true);
  });

  it("enforces forced RLS, explicit web grants and no worker access", async () => {
    // Without an owner context the runtime role sees nothing.
    const visible = await runtime.pool.query("select count(*)::int as count from attachments");
    expect(visible.rows[0]).toEqual({ count: 0 });
    // A forged write under another owner's context is refused by the policy.
    const client = await runtime.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerB]);
      await expect(
        client.query(
          "insert into attachments (owner_id, vehicle_id, storage_key, display_name, media_type, kind, byte_size, sha256) values ($1, $2, $3, 'forged.pdf', 'application/pdf', 'document', 10, $4)",
          [ownerA, vehicleA, randomUUID(), "a".repeat(64)]
        )
      ).rejects.toThrow(/row-level security/);
    } finally {
      await client.query("rollback");
      client.release();
    }

    const tables = [
      "attachments",
      "service_event_attachments",
      "expense_attachments",
      "action_item_attachments"
    ];
    const forced = await administrative.pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    expect(forced.rows).toHaveLength(4);
    for (const table of tables) {
      const privileges = await administrative.pool.query(
        `select
           has_table_privilege('mboard_test_app', $1, 'SELECT') as app_select,
           has_table_privilege('mboard_test_app', $1, 'INSERT') as app_insert,
           has_table_privilege('mboard_test_app', $1, 'DELETE') as app_delete,
           has_table_privilege('mboard_test_app', $1, 'UPDATE') as app_update,
           has_table_privilege('mboard_test_worker', $1, 'SELECT') as worker_select,
           has_table_privilege('mboard_test_worker', $1, 'INSERT') as worker_insert,
           has_table_privilege('mboard_test_worker', $1, 'DELETE') as worker_delete`,
        [table]
      );
      expect(privileges.rows[0]).toEqual({
        app_select: true,
        app_insert: true,
        app_delete: true,
        app_update: false,
        worker_select: false,
        worker_insert: false,
        worker_delete: false
      });
    }
    await expect(worker.pool.query("select 1 from attachments limit 1")).rejects.toThrow(
      /permission denied/
    );
  });
});

describe("quota", () => {
  it("never exceeds the quota under concurrent uploads near the limit", async () => {
    const item = await createActionItem(quotaOwner, quotaVehicle);
    const target = { kind: "action_item" as const, id: item.id };
    const fileSize = syntheticPdf("synthetic quota fixture", 20_000).length;
    // Room for exactly three files of this size.
    const quotaBytes = fileSize * 3 + Math.floor(fileSize / 2);
    const service = attachmentService({ quotaBytes });
    const before = await storedKeys();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        service.upload(principal(quotaOwner), quotaVehicle, {
          target,
          originalName: `quota-${index}.pdf`,
          bytes: syntheticPdf("synthetic quota fixture", 20_000)
        })
      )
    );
    const accepted = results.filter((result) => result.ok);
    expect(accepted).toHaveLength(3);
    expect(results.filter((result) => !result.ok)).toEqual(
      Array.from({ length: 5 }, () => ({ ok: false, error: "quota_exceeded" }))
    );
    const usage = await service.usage(principal(quotaOwner));
    expect(usage.usedBytes).toBe(fileSize * 3);
    expect(usage.usedBytes).toBeLessThanOrEqual(quotaBytes);
    // Refused uploads left no file behind.
    const added = (await storedKeys()).filter((key) => !before.includes(key));
    expect(added).toHaveLength(3);
  });
});

describe("deletion", () => {
  it("deletes the file with its last link only after explicit confirmation", async () => {
    const service = attachmentService();
    const event = await createEvent(ownerA, vehicleA);
    const item = await createActionItem(ownerA, vehicleA);
    const file = await uploadPdf(service, ownerA, vehicleA, {
      kind: "service_event",
      id: event.id
    });
    await service.link(principal(ownerA), vehicleA, file.id, { kind: "action_item", id: item.id });

    expect(
      await service.unlink(
        principal(ownerA),
        vehicleA,
        file.id,
        { kind: "service_event", id: event.id },
        false
      )
    ).toEqual({ ok: true, value: { fileDeleted: false } });
    expect(await storage.exists(file.storageKey)).toBe(true);
    expect(
      await service.unlink(
        principal(ownerA),
        vehicleA,
        file.id,
        { kind: "action_item", id: item.id },
        false
      )
    ).toEqual({ ok: false, error: "file_deletion_confirmation_required" });
    expect(await service.find(principal(ownerA), vehicleA, file.id)).toMatchObject({
      links: [{ kind: "action_item", id: item.id }]
    });
    expect(
      await service.unlink(
        principal(ownerA),
        vehicleA,
        file.id,
        { kind: "action_item", id: item.id },
        true
      )
    ).toEqual({ ok: true, value: { fileDeleted: true } });
    expect(await service.find(principal(ownerA), vehicleA, file.id)).toBeNull();
    expect(await storage.exists(file.storageKey)).toBe(false);
  });

  it("removes links and orphaned files when events, expenses and action items are deleted", async () => {
    const service = attachmentService();
    const maintenance = maintenanceService();
    const event = await createEvent(ownerA, vehicleA, true);
    const eventExpense = event.expenses[0];
    if (!eventExpense) throw new Error("Synthetic event expense missing.");
    const item = await createActionItem(ownerA, vehicleA);
    const eventTarget = { kind: "service_event" as const, id: event.id };
    const onlyEvent = await uploadPdf(service, ownerA, vehicleA, eventTarget);
    const onExpense = await uploadPdf(service, ownerA, vehicleA, {
      kind: "expense",
      id: eventExpense.id
    });
    const shared = await uploadPdf(service, ownerA, vehicleA, eventTarget);
    await service.link(principal(ownerA), vehicleA, shared.id, {
      kind: "action_item",
      id: item.id
    });

    // Without the file confirmation nothing changes.
    expect(await maintenance.deleteEvent(principal(ownerA), vehicleA, event.id, true)).toEqual({
      ok: false,
      error: "attachment_deletion_confirmation_required"
    });
    expect(await maintenance.event(principal(ownerA), vehicleA, event.id)).not.toBeNull();
    expect(await service.find(principal(ownerA), vehicleA, onlyEvent.id)).not.toBeNull();

    expect(
      await maintenance.deleteEvent(principal(ownerA), vehicleA, event.id, true, true)
    ).toEqual({
      ok: true,
      value: { deletedExpenses: 1, unlinkedActionItems: 0, deletedAttachments: 2 }
    });
    expect(await service.find(principal(ownerA), vehicleA, onlyEvent.id)).toBeNull();
    expect(await service.find(principal(ownerA), vehicleA, onExpense.id)).toBeNull();
    expect(await storage.exists(onlyEvent.storageKey)).toBe(false);
    expect(await storage.exists(onExpense.storageKey)).toBe(false);
    expect(await service.find(principal(ownerA), vehicleA, shared.id)).toMatchObject({
      links: [{ kind: "action_item", id: item.id }]
    });
    expect(await storage.exists(shared.storageKey)).toBe(true);

    // Deleting the action item now deletes the shared file (its last link).
    expect(await maintenance.deleteActionItem(principal(ownerA), vehicleA, item.id)).toEqual({
      ok: false,
      error: "attachment_deletion_confirmation_required"
    });
    expect(await maintenance.deleteActionItem(principal(ownerA), vehicleA, item.id, true)).toEqual({
      ok: true,
      value: { deletedAttachments: 1 }
    });
    expect(await storage.exists(shared.storageKey)).toBe(false);

    // A standalone expense; a record without files needs no confirmation.
    const expense = await createStandaloneExpense(ownerA, vehicleA);
    const receipt = await uploadPdf(service, ownerA, vehicleA, { kind: "expense", id: expense.id });
    expect(await maintenance.deleteExpense(principal(ownerA), vehicleA, expense.id, true)).toEqual({
      ok: true,
      value: { deletedAttachments: 1 }
    });
    expect(await storage.exists(receipt.storageKey)).toBe(false);
    const plain = await createStandaloneExpense(ownerA, vehicleA);
    expect(await maintenance.deleteExpense(principal(ownerA), vehicleA, plain.id)).toEqual({
      ok: true,
      value: { deletedAttachments: 0 }
    });

    const deletions = (
      await administrative.pool.query<{ summary: string | null }>(
        "select safe_summary as summary from audit_records where owner_id = $1 and action = 'attachment.deleted'",
        [ownerA]
      )
    ).rows;
    expect(deletions.length).toBeGreaterThanOrEqual(4);
  });

  it("keeps the database consistent when a post-commit storage delete fails", async () => {
    const service = attachmentService();
    const failing: FileStorage = {
      put: (data) => storage.put(data),
      readStream: (key) => storage.readStream(key),
      exists: (key) => storage.exists(key),
      entries: () => storage.entries(),
      delete: async () => {
        throw Object.assign(new Error("synthetic failure"), { code: "EBUSY" });
      }
    };
    const item = await createActionItem(ownerA, vehicleA);
    const file = await uploadPdf(service, ownerA, vehicleA, { kind: "action_item", id: item.id });
    log.mockClear();
    expect(
      await maintenanceService(failing).deleteActionItem(principal(ownerA), vehicleA, item.id, true)
    ).toEqual({ ok: true, value: { deletedAttachments: 1 } });
    expect(await service.find(principal(ownerA), vehicleA, file.id)).toBeNull();
    // The orphan file remains for storage:verify to report.
    expect(await storage.exists(file.storageKey)).toBe(true);
    expect(log).toHaveBeenCalledWith("attachment.storage_delete_failed", { code: "EBUSY" });
    await storage.delete(file.storageKey);
  });
});

describe("consistency", () => {
  it("deletes the stored file when the database transaction rolls back", async () => {
    const event = await createEvent(ownerA, vehicleA);
    // A processor result the database refuses (sha256 CHECK) forces a real rollback.
    const invalid: UploadProcessorPort = {
      process: async (bytes) => ({
        ok: true,
        value: {
          kind: "document",
          mediaType: "application/pdf",
          bytes,
          displayName: "rollback.pdf",
          sha256: "not-a-checksum"
        }
      })
    };
    const service = attachmentService({ processor: invalid });
    const before = await storedKeys();
    const countRows = async () =>
      (
        await administrative.pool.query<{ count: number }>(
          "select count(*)::int as count from attachments"
        )
      ).rows[0]?.count;
    const rowsBefore = await countRows();
    await expect(
      service.upload(principal(ownerA), vehicleA, {
        target: { kind: "service_event", id: event.id },
        originalName: "rollback.pdf",
        bytes: syntheticPdf()
      })
    ).rejects.toThrow();
    expect(await storedKeys()).toEqual(before);
    expect(await countRows()).toBe(rowsBefore);
    expect(
      (
        await administrative.pool.query(
          "select 1 from service_event_attachments where service_event_id = $1",
          [event.id]
        )
      ).rows
    ).toHaveLength(0);
  });

  it("lists every stored row for verification through each owner's context, read-only", async () => {
    const inventory = await repository.inventory([ownerA, ownerB, quotaOwner]);
    const rows = (
      await administrative.pool.query<{ storageKey: string }>(
        'select storage_key as "storageKey" from attachments where owner_id = any($1)',
        [[ownerA, ownerB, quotaOwner]]
      )
    ).rows;
    expect(inventory.map((row) => row.storageKey).sort()).toEqual(
      rows.map((row) => row.storageKey).sort()
    );
    for (const row of inventory) expect(await storage.exists(row.storageKey)).toBe(true);
  });
});
