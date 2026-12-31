import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";

import { DataExportRepository, createDatabase, readDatabaseEnvironment, users } from "@mboard/db";
import type { ApplicationPrincipal } from "@mboard/domain";
import { syntheticPng } from "@mboard/integrations/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SYNTHETIC_SHA256, createFullVehicle, type FullVehicle } from "@/test/full-vehicle";
import { readZip, type ZipEntry } from "@/test/zip-reader";

/*
 * Milestone 11a through the real routes and services: export, permanent vehicle deletion and
 * administration. Only the session is mocked; the database is the guarded mboard_test and the
 * files live in a temporary storage directory. Every row and file is synthetic.
 */

// Set before anything reads the environment, so that the real services use this directory.
const storageRoot = await vi.hoisted(async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "mboard-settings-"));
  process.env.MBOARD_STORAGE_DIR = directory;
  return directory;
});
const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));
vi.mock("@/lib/server/session", () => session);

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Settings integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Settings integration requires the guarded mboard_test database.");
const workerUrl = process.env.DATABASE_WORKER_URL;
if (!workerUrl || new URL(workerUrl).username !== "mboard_test_worker")
  throw new Error("Settings integration requires the dedicated test worker role.");

const { getServerEnvironment } = await import("@/lib/server/env");
const { database } = await import("@/lib/server/database");
const services = await import("@/lib/server/services");
const exportRoute = await import("@/app/api/v1/export/route");
const vehicleRoute = await import("@/app/api/v1/vehicles/[vehicleId]/route");
const archiveRoute = await import("@/app/api/v1/vehicles/[vehicleId]/archive/route");
const adminRoute = await import("@/app/api/v1/admin/overview/route");

const administrative = createDatabase(migrationUrl);
const worker = createDatabase(workerUrl);
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;

const principal = (role: "member" | "administrator" = "member"): ApplicationPrincipal => {
  const userId = randomUUID();
  return { userId, role, email: `settings-${userId}@example.invalid` };
};
const A = principal();
const B = principal();
const ADMIN = principal("administrator");

const as = (who: ApplicationPrincipal | null) => session.currentPrincipal.mockResolvedValue(who);
const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;
const fullVehicle = (
  owner: ApplicationPrincipal,
  model: string,
  options: { label?: string; archived?: boolean; selected?: boolean } = {}
) =>
  createFullVehicle(administrative, services.fileStorage, owner.userId, {
    model,
    label: options.label ?? model,
    archived: options.archived ?? false,
    selected: options.selected ?? false
  });

async function storedKeys(): Promise<string[]> {
  const entries = await readdir(storageRoot, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map(({ name }) => name);
}

beforeAll(async () => {
  for (const who of [A, B, ADMIN])
    await administrative.db.insert(users).values({
      id: who.userId,
      name: "Synthetic Settings User",
      email: who.email,
      emailVerified: true,
      role: who.role,
      applicationAccessEnabled: true
    });
});

beforeEach(() => {
  session.currentPrincipal.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await Promise.all([administrative.pool.end(), worker.pool.end(), database.pool.end()]);
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------

const startExport = (init: RequestInit = {}, query = "") =>
  exportRoute.GET(new Request(`${origin}/api/v1/export${query}`, init));
async function download(response: Response): Promise<ZipEntry[]> {
  expect(response.status).toBe(200);
  return readZip(new Uint8Array(await response.arrayBuffer()));
}
const text = (entries: ZipEntry[], path: string) => {
  const entry = entries.find((candidate) => candidate.path === path);
  if (!entry) throw new Error(`${path} is not in the ZIP.`);
  return entry.data.toString("utf8");
};
type Row = Record<string, unknown> & { id: string; vehicleId?: string; path?: string };
const data = (entries: ZipEntry[], name: string) =>
  JSON.parse(text(entries, `data/${name}.json`)) as Row[];
type Manifest = {
  latestMigration: string;
  owner: { email: string; role: string };
  vehicles: Array<{ id: string; archived: boolean }>;
  counts: Record<string, number>;
  files: number;
  missingFiles: Array<{ path: string; id: string }>;
};
const manifestOf = (entries: ZipEntry[]) => JSON.parse(text(entries, "manifest.json")) as Manifest;

/** Starts an export and, when it was allowed, reads it to the end. */
async function probeExport(): Promise<number> {
  const response = await startExport();
  if (response.status === 200) await response.arrayBuffer();
  return response.status;
}

describe("GET /api/v1/export", () => {
  let active: FullVehicle;
  let archived: FullVehicle;
  let foreign: FullVehicle;

  beforeAll(async () => {
    active = await fullVehicle(A, "Synthetic M2", { label: "ALPHA" });
    archived = await fullVehicle(A, "Synthetic M2", { label: "BRAVO", archived: true });
    foreign = await fullVehicle(B, "Synthetic foreign", { label: "FOREIGN" });
    // Credentials and raw payloads that must never leave the database.
    const connectionId = randomUUID();
    await rows(
      `insert into bmw_connections (id, owner_id, provider_mode, status, encrypted_access_token, encrypted_refresh_token, external_account_hash)
       values ($1, $2, 'mock', 'ready', 'SECRETMARKER-access', 'SECRETMARKER-refresh', 'SECRETMARKER-account')`,
      [connectionId, A.userId]
    );
    await rows(
      `insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, container_id, enabled, verified_at)
       values ($1, $2, 'mock', $3, 'WBSYNTH0000000009', 'SECRETMARKER-container', true, now())`,
      [A.userId, active.vehicleId, connectionId]
    );
    await rows(
      `insert into telemetry_raw (owner_id, vehicle_id, provider_mode, source, sanitized_payload, byte_count, fingerprint, received_at, expires_at)
       values ($1, $2, 'mock', 'mock', '{"marker":"SECRETMARKER-raw"}', 30, 'SECRETMARKER-fingerprint', now(), now() + interval '1 day')`,
      [A.userId, active.vehicleId]
    );
    const sampleId = randomUUID();
    await rows(
      `insert into telemetry_samples (id, owner_id, vehicle_id, provider_mode, descriptor, measured_at, received_at, normalized_value, canonical_unit, source, availability, dedup_key)
       values ($1, $2, $3, 'mock', 'synthetic.descriptor', now(), now(), 41.5, 'litres', 'mock', 'available', 'SECRETMARKER-dedup')`,
      [sampleId, A.userId, active.vehicleId]
    );
    await rows(
      `insert into telemetry_latest (owner_id, vehicle_id, provider_mode, descriptor, sample_id, measured_at)
       values ($1, $2, 'mock', 'synthetic.descriptor', $3, now())`,
      [A.userId, active.vehicleId, sampleId]
    );
  });
  beforeEach(() => as(A));

  it("refuses an anonymous request before any work", async () => {
    as(null);
    const prepare = vi.spyOn(services.dataExportService, "prepare");
    expect((await startExport()).status).toBe(401);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("never runs an export for HEAD", () => {
    expect(exportRoute.HEAD().status).toBe(405);
  });

  it("streams the owner's whole data, archived vehicles included, and nothing of another owner", async () => {
    const response = await startExport();
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="MBoard export \d{4}-\d{2}-\d{2}\.zip"/
    );
    expect(response.headers.get("set-cookie")).toBeNull();
    const entries = await download(response);

    const vehicleIds = [active.vehicleId, archived.vehicleId].sort();
    const exported = data(entries, "vehicles").map(({ id }) => id);
    expect(exported.sort()).toEqual(vehicleIds);
    // Every entity that belongs to a vehicle has rows of both vehicles and of no other.
    for (const name of [
      "odometer-readings",
      "maintenance-schedules",
      "service-events",
      "expenses",
      "action-items",
      "attachments",
      "wheel-sets",
      "tire-sets",
      "tire-usage-periods",
      "refuels",
      "modifications",
      "factory-facts",
      "factory-options",
      "factory-attachments",
      "gallery-photos",
      "gallery-albums",
      "guest-links"
    ]) {
      const found = [...new Set(data(entries, name).map(({ vehicleId }) => vehicleId))].sort();
      expect(found, name).toEqual(vehicleIds);
    }

    const manifest = manifestOf(entries);
    expect(entries.at(-1)?.path).toBe("manifest.json");
    expect(manifest.owner).toEqual({ email: A.email, role: "member" });
    expect(manifest.latestMigration).toBe("0027_m12i_vehicle_image_source");
    expect(manifest.vehicles.find(({ id }) => id === archived.vehicleId)?.archived).toBe(true);
    expect(manifest.missingFiles).toEqual([]);
    // Six attachments and one full gallery photo per vehicle; thumbnails are not exported.
    expect(manifest.files).toBe(14);
    for (const [name, count] of Object.entries(manifest.counts))
      expect(data(entries, name).length, name).toBe(count);

    // M12d: the switches (all on, never changed), not the records of sent reminders.
    expect(data(entries, "reminder-preferences")).toEqual([
      { maintenance: true, deadlines: true, bmw: true, updatedAt: null }
    ]);
    expect(entries.some(({ path }) => /reminder-(record|digest)/.test(path))).toBe(false);

    const files = entries.filter(({ path }) => path.startsWith("files/"));
    expect(files).toHaveLength(14);
    expect(files.every(({ method }) => method === "stored")).toBe(true);
    const paths = files.map(({ path }) => path);
    expect(new Set(paths.map((path) => path.toLowerCase())).size).toBe(paths.length);
    // 22:30 UTC on 3 February is already 4 February in Tallinn.
    expect(paths).toContain("files/documents/Synthetic M2/2026-02-04 Invoice.pdf");
    expect(paths).toContain("files/documents/Synthetic M2/2026-02-04 Invoice (2).pdf");
    expect(paths).toContain("files/documents/Synthetic M2 (2)/2026-02-04 Invoice.pdf");
    expect(paths).toContain("files/factory/Synthetic M2/2026-02-04 Vehicle image.webp");
    expect(paths).toContain(
      `files/gallery/Synthetic M2/2025-07-12 ${active.galleryPhotoId.slice(0, 8)}.webp`
    );
    // Each record's path leads to its own file.
    for (const photo of data(entries, "gallery-photos"))
      expect(text(entries, String(photo.path))).toBe(
        photo.vehicleId === active.vehicleId ? "ALPHA gallery photo" : "BRAVO gallery photo"
      );
    expect(data(entries, "telemetry-latest")).toMatchObject([
      { descriptor: "synthetic.descriptor", value: 41.5, unit: "litres" }
    ]);

    const everything = entries
      .map(({ path, data: content }) => `${path}\n${content.toString("utf8")}`)
      .join("\n");
    for (const forbidden of [
      "FOREIGN",
      B.userId,
      B.email,
      foreign.vehicleId,
      ...foreign.storageKeys,
      ...active.storageKeys,
      ...archived.storageKeys,
      "SECRETMARKER",
      SYNTHETIC_SHA256
    ])
      expect(everything.includes(forbidden), forbidden).toBe(false);
    expect(everything).not.toMatch(
      /"(storageKey|thumbnailStorageKey|sha256|idempotencyKey|ownerId|createdByUserId|password|token|encrypted\w*|externalVin|containerId|fingerprint|sanitizedPayload|dedupKey|externalAccountHash)"/
    );
  });

  it("writes CSV files that are safe and exact for a spreadsheet", async () => {
    const entries = await download(await startExport());
    const csv = text(entries, "csv/expenses.csv");
    expect(csv.startsWith("﻿Date,Vehicle,Category,Amount EUR,")).toBe(true);
    const formula = csv.split("\r\n").find((line) => line.includes("ALPHA") && line.includes("="));
    // The unknown amount stays empty and the formula is text.
    expect(formula).toContain(`,Other,,,"'=HYPERLINK(""x"",""ALPHA"")"`);
    expect(csv).toContain(`120.50,no,ALPHA service,service_event,${active.eventId}`);
    expect(text(entries, "csv/refuels.csv")).toContain(",40.50,70.05,");
    const history = text(entries, "csv/service-history.csv");
    expect(history).toContain(",Total EUR,Total approximate,Expenses with unknown amount,");
    expect(history).toContain(`,120.50,no,0,${active.eventId}`);
    expect(history).toContain('"ALPHA notes, with a comma\nand a second line"');
    expect(history).toContain("ALPHA oil change; ALPHA filter (not performed)");
    expect(text(entries, "README.txt")).toContain("It never means zero.");
  });

  it("skips a file that disappears after the snapshot and names it in the manifest", async () => {
    const real = services.fileStorage.readStream.bind(services.fileStorage);
    const victim = archived.storageKeys[1] as string;
    let removed = false;
    vi.spyOn(services.fileStorage, "readStream").mockImplementation(async (key) => {
      if (!removed) {
        removed = true;
        await services.fileStorage.delete(victim);
      }
      return real(key);
    });
    const entries = await download(await startExport());
    const manifest = manifestOf(entries);
    expect(manifest.missingFiles).toEqual([
      { path: expect.stringMatching(/Invoice/), id: archived.attachmentIds[1] }
    ]);
    expect(manifest.files).toBe(13);
    expect(entries.some(({ path }) => path === manifest.missingFiles[0]?.path)).toBe(false);
    // Later tests use a complete vehicle again.
    const replacement = await services.fileStorage.put(new Uint8Array([1]));
    await rows("update attachments set storage_key = $1 where id = $2", [
      replacement,
      archived.attachmentIds[1]
    ]);
  });

  it("allows one export at a time per owner and frees the slot when it finishes", async () => {
    const first = await startExport();
    const second = await startExport({}, "?started=abcdef0123456789");
    expect(second.status).toBe(429);
    expect((await second.json()).error).toEqual({
      code: "export_in_progress",
      message: "Your export is already being prepared."
    });
    expect(second.headers.get("set-cookie")).toContain(
      "mboard_export=abcdef0123456789.export_in_progress;"
    );
    // Another owner is not affected.
    as(B);
    await download(await startExport());
    as(A);
    await download(first);
    const third = await startExport({}, "?started=abcdef0123456789");
    expect(third.headers.get("set-cookie")).toContain("mboard_export=abcdef0123456789.ok;");
    await download(third);
  });

  it("ignores a malformed download token", async () => {
    const response = await startExport({}, `?started=${encodeURIComponent("x; Domain=evil")}`);
    expect(response.headers.get("set-cookie")).toBeNull();
    await download(response);
  });

  it("frees the slot after a server-side error, before and during the stream", async () => {
    vi.spyOn(services.dataExportService, "prepare").mockRejectedValueOnce(new Error("synthetic"));
    const failed = await startExport();
    expect(failed.status).toBe(500);
    expect((await failed.json()).error.code).toBe("export_failed");

    vi.spyOn(services.fileStorage, "readStream").mockRejectedValueOnce(new Error("synthetic"));
    const broken = await startExport();
    expect(broken.status).toBe(200);
    await expect(broken.arrayBuffer()).rejects.toThrow();
    await download(await startExport());
  });

  it("frees the slot when the client goes away", async () => {
    const cancelled = await startExport();
    await cancelled.body?.cancel();
    await vi.waitFor(async () => expect(await probeExport()).toBe(200));

    const controller = new AbortController();
    const aborted = await startExport({ signal: controller.signal });
    expect(await probeExport()).toBe(429);
    controller.abort();
    await vi.waitFor(async () => expect(await probeExport()).toBe(200));
    await expect(aborted.arrayBuffer()).rejects.toThrow();
  });

  it("reads one consistent snapshot", async () => {
    const marker = `snapshot ${randomUUID()}`;
    const repository = new DataExportRepository(database.db, {
      afterFirstRead: async () => {
        await rows(
          "insert into expenses (owner_id, vehicle_id, occurred_on, category, amount_cents, description, idempotency_key) values ($1, $2, '2026-05-05', 'other', 100, $3, $4)",
          [A.userId, active.vehicleId, marker, randomUUID()]
        );
      }
    });
    const during = await repository.snapshot(A);
    expect(during.expenses.some(({ description }) => description === marker)).toBe(false);
    const after = await new DataExportRepository(database.db).snapshot(A);
    expect(after.expenses.some(({ description }) => description === marker)).toBe(true);
    await rows("delete from expenses where description = $1", [marker]);
  });

  it("audits counts only", async () => {
    await download(await startExport());
    const [audit] = await rows<{ safe_summary: string }>(
      "select safe_summary from audit_records where owner_id = $1 and action = 'export.downloaded' order by created_at desc limit 1",
      [A.userId]
    );
    expect(audit?.safe_summary).toMatch(
      /^Owner downloaded a data export \(vehicles: 2, records: \d+, files: 14, bytes: \d+\)\.$/
    );
  });
});

// ---------------------------------------------------------------------------------------------

const context = (vehicleId: string) => ({ params: Promise.resolve({ vehicleId }) });
const remove = (vehicleId: string, body?: unknown, requestOrigin: string | null = origin) =>
  vehicleRoute.DELETE(
    new Request(`${origin}/api/v1/vehicles/${vehicleId}`, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        ...(requestOrigin ? { origin: requestOrigin } : {})
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }),
    context(vehicleId)
  );
const code = async (response: Response) =>
  ((await response.json()) as { error?: { code: string } }).error?.code;

/** BMW CarData history: refuses the deletion instead of being deleted. */
const BMW_TABLES = [
  "bmw_authorization_attempts",
  "bmw_vehicle_links",
  "sync_runs",
  "telemetry_availability",
  "telemetry_latest",
  "telemetry_raw",
  "telemetry_samples"
];

/** Every table that references `vehicles`, directly or through another such table. */
async function tablesOfVehicles(): Promise<string[]> {
  const found = await rows<{ table_name: string }>(
    `with recursive dependent as (
       select 'public.vehicles'::regclass::oid as oid
       union
       select c.conrelid from pg_constraint c join dependent d on c.confrelid = d.oid
       where c.contype = 'f'
     )
     select k.relname as table_name from dependent d join pg_class k on k.oid = d.oid
     where k.relname <> 'vehicles' order by k.relname`
  );
  return found.map(({ table_name }) => table_name);
}

async function rowCounts(vehicleId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await tablesOfVehicles()) {
    const column = table === "bmw_authorization_attempts" ? "intended_vehicle_id" : "vehicle_id";
    const [row] = await rows<{ count: number }>(
      `select count(*)::int as count from ${table} where ${column} = $1`,
      [vehicleId]
    );
    counts[table] = row?.count ?? 0;
  }
  return counts;
}

describe("DELETE /api/v1/vehicles/{vehicleId}", () => {
  beforeEach(() => as(A));

  it("needs a session and the exact same origin", async () => {
    const vehicle = await fullVehicle(A, "Guarded", { archived: true });
    as(null);
    expect((await remove(vehicle.vehicleId, { confirmModel: "Guarded" })).status).toBe(401);
    as(A);
    for (const other of [null, "https://attacker.invalid"])
      expect((await remove(vehicle.vehicleId, { confirmModel: "Guarded" }, other)).status).toBe(
        403
      );
    expect((await remove(vehicle.vehicleId, { confirmModel: "Guarded" })).status).toBe(200);
  });

  it("answers 404 for a missing, foreign or malformed id", async () => {
    const foreign = await fullVehicle(B, "Foreign", { archived: true });
    for (const id of [randomUUID(), foreign.vehicleId, "not-a-uuid"])
      expect((await remove(id, { confirmModel: "Foreign" })).status).toBe(404);
    expect((await rowCounts(foreign.vehicleId)).expenses).toBe(5);
  });

  it("refuses an active vehicle, a wrong confirmation and a missing body", async () => {
    const vehicle = await fullVehicle(A, "Synthetic M3");
    const active = await remove(vehicle.vehicleId, { confirmModel: "Synthetic M3" });
    expect([active.status, await code(active)]).toEqual([409, "vehicle_not_archived"]);

    const archive = await archiveRoute.POST(
      new Request(`${origin}/api/v1/vehicles/${vehicle.vehicleId}/archive`, {
        method: "POST",
        headers: { origin }
      }),
      context(vehicle.vehicleId)
    );
    expect(archive.status).toBe(200);
    for (const typed of ["", "Synthetic", "Synthetic M4"]) {
      const wrong = await remove(vehicle.vehicleId, { confirmModel: typed });
      expect([wrong.status, await code(wrong)]).toEqual([400, "confirmation_mismatch"]);
    }
    // The old archive call (DELETE without a body) can never delete anything.
    expect((await remove(vehicle.vehicleId)).status).toBe(400);
    expect((await rowCounts(vehicle.vehicleId)).service_events).toBe(1);
    const deleted = await remove(vehicle.vehicleId, { confirmModel: "  synthetic m3 " });
    expect(deleted.status).toBe(200);
  });

  it("removes every row and file of the vehicle, keeps the audit and leaves others alone", async () => {
    const vehicle = await fullVehicle(A, "Doomed", { archived: true, selected: true });
    const kept = await fullVehicle(A, "Kept");
    const keptBefore = await rowCounts(kept.vehicleId);
    await rows(
      "insert into audit_records (owner_id, actor_user_id, vehicle_id, action, entity_type) values ($1, $1, $2, 'synthetic.event', 'vehicle')",
      [A.userId, vehicle.vehicleId]
    );

    // pg_catalog coverage: the fixture has a row in every table that belongs to a vehicle, so a
    // new table fails here until it is in the fixture, and below until the function deletes it.
    const tables = await tablesOfVehicles();
    expect(tables).toEqual(expect.arrayContaining(BMW_TABLES));
    const before = await rowCounts(vehicle.vehicleId);
    for (const table of tables)
      if (BMW_TABLES.includes(table)) expect(before[table], table).toBe(0);
      else expect(before[table], table).toBeGreaterThan(0);

    expect((await remove(vehicle.vehicleId, { confirmModel: "doomed" })).status).toBe(200);

    const after = await rowCounts(vehicle.vehicleId);
    for (const table of tables) expect(after[table], table).toBe(0);
    expect(await rows("select 1 from vehicles where id = $1", [vehicle.vehicleId])).toEqual([]);
    const stored = await storedKeys();
    for (const key of vehicle.storageKeys) expect(stored).not.toContain(key);
    for (const key of kept.storageKeys) expect(stored).toContain(key);
    expect(await rowCounts(kept.vehicleId)).toEqual(keptBefore);
    expect(
      await rows("select 1 from selected_vehicle_preferences where owner_id = $1", [A.userId])
    ).toEqual([]);

    const audit = await rows<{ action: string; safe_summary: string | null }>(
      "select action, safe_summary from audit_records where vehicle_id = $1 order by created_at",
      [vehicle.vehicleId]
    );
    expect(audit.map(({ action }) => action)).toEqual(["synthetic.event", "vehicle.deleted"]);
    expect(audit[1]?.safe_summary).toContain("expenses: 5");
    expect(audit[1]?.safe_summary).not.toContain("Doomed");
  });

  it("refuses a vehicle with any BMW CarData history", async () => {
    const connectionId = randomUUID();
    await rows(
      "insert into bmw_connections (id, owner_id, provider_mode, status) values ($1, $2, 'personal', 'disconnected')",
      [connectionId, A.userId]
    );
    const sample = (vehicleId: string, id: string) =>
      rows(
        `insert into telemetry_samples (id, owner_id, vehicle_id, provider_mode, descriptor, measured_at, received_at, normalized_value, source, availability, dedup_key)
         values ($1, $2, $3, 'personal', 'synthetic', now(), now(), 1, 'bmw_rest', 'available', $4)`,
        [id, A.userId, vehicleId, id]
      );
    const history: Record<string, (vehicleId: string) => Promise<unknown>> = {
      bmw_authorization_attempts: (id) =>
        rows(
          "insert into bmw_authorization_attempts (owner_id, connection_id, intended_vehicle_id, verification_uri, poll_interval_seconds, expires_at, next_poll_at, expected_connection_state_version) values ($1, $2, $3, 'https://example.invalid', 5, now(), now(), 0)",
          [A.userId, connectionId, id]
        ),
      bmw_vehicle_links: (id) =>
        rows(
          "insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, enabled, verified_at) values ($1, $2, 'personal', $3, 'WBSYNTH0000000010', false, now())",
          [A.userId, id, connectionId]
        ),
      sync_runs: (id) =>
        rows(
          "insert into sync_runs (owner_id, connection_id, vehicle_id, kind, status) select $1, $2, $3, (enum_range(null::sync_run_kind))[1], 'cancelled'",
          [A.userId, connectionId, id]
        ),
      telemetry_availability: (id) =>
        rows(
          "insert into telemetry_availability (owner_id, vehicle_id, provider_mode, descriptor, state, observed_at) values ($1, $2, 'personal', 'synthetic', 'unavailable', now())",
          [A.userId, id]
        ),
      telemetry_latest: async (id) => {
        const sampleId = randomUUID();
        await sample(id, sampleId);
        await rows(
          "insert into telemetry_latest (owner_id, vehicle_id, provider_mode, descriptor, sample_id, measured_at) values ($1, $2, 'personal', 'synthetic', $3, now())",
          [A.userId, id, sampleId]
        );
      },
      telemetry_raw: (id) =>
        rows(
          "insert into telemetry_raw (owner_id, vehicle_id, provider_mode, source, sanitized_payload, byte_count, fingerprint, received_at, expires_at) values ($1, $2, 'personal', 'bmw_rest', '{}', 2, $3, now(), now())",
          [A.userId, id, randomUUID()]
        ),
      telemetry_samples: (id) => sample(id, randomUUID())
    };
    expect(Object.keys(history)).toEqual(BMW_TABLES);
    for (const [table, addHistory] of Object.entries(history)) {
      const vehicleId = randomUUID();
      await rows(
        "insert into vehicles (id, owner_id, model, archived_at) values ($1, $2, 'Linked', now())",
        [vehicleId, A.userId]
      );
      await addHistory(vehicleId);
      const response = await remove(vehicleId, { confirmModel: "Linked" });
      expect([response.status, await code(response)], table).toEqual([409, "vehicle_bmw_linked"]);
    }
  });

  it("fails as a whole, and deletes no file, when a table is not covered", async () => {
    const vehicle = await fullVehicle(A, "Uncovered", { archived: true });
    const before = await rowCounts(vehicle.vehicleId);
    await rows(
      "create table synthetic_uncovered (owner_id uuid, vehicle_id uuid, foreign key (owner_id, vehicle_id) references vehicles (owner_id, id))"
    );
    try {
      await rows("insert into synthetic_uncovered values ($1, $2)", [A.userId, vehicle.vehicleId]);
      await expect(remove(vehicle.vehicleId, { confirmModel: "Uncovered" })).rejects.toThrow();
    } finally {
      await rows("drop table synthetic_uncovered");
    }
    expect(await rowCounts(vehicle.vehicleId)).toEqual(before);
    const stored = await storedKeys();
    for (const key of vehicle.storageKeys) expect(stored).toContain(key);
    expect(
      await rows(
        "select 1 from audit_records where vehicle_id = $1 and action = 'vehicle.deleted'",
        [vehicle.vehicleId]
      )
    ).toEqual([]);
  });

  it("leaves no orphan when uploads race an archive and deletion", async () => {
    const owner = principal();
    await administrative.db.insert(users).values({
      id: owner.userId,
      name: "Synthetic Race",
      email: owner.email,
      applicationAccessEnabled: true
    });
    as(owner);
    const filesBefore = (await storedKeys()).sort();
    const png = await syntheticPng(64, 48);
    for (let round = 0; round < 4; round += 1) {
      const vehicleId = randomUUID();
      await rows("insert into vehicles (id, owner_id, model) values ($1, $2, 'Race')", [
        vehicleId,
        owner.userId
      ]);
      const uploads = Array.from({ length: 4 }, () =>
        services.galleryService
          .upload(owner, vehicleId, { bytes: png, albumId: null })
          .catch(() => null)
      );
      await services.vehicleService.archive(owner, vehicleId);
      expect((await remove(vehicleId, { confirmModel: "Race" })).status).toBe(200);
      await Promise.all(uploads);
      expect(await rows("select 1 from vehicles where id = $1", [vehicleId])).toEqual([]);
    }
    expect(await rows("select 1 from gallery_photos where owner_id = $1", [owner.userId])).toEqual(
      []
    );
    expect((await storedKeys()).sort()).toEqual(filesBefore);
  });
});

describe("the SECURITY DEFINER functions", () => {
  const sqlState = (promise: Promise<unknown>) =>
    promise.then(
      () => "ok",
      (error: unknown) => (error as { code?: string }).code ?? "unknown"
    );
  async function callDelete(owner: string | null, vehicleId: string): Promise<string> {
    const client = await database.pool.connect();
    try {
      await client.query("begin");
      if (owner !== null)
        await client.query("select set_config('mboard.owner_id', $1, true)", [owner]);
      return await sqlState(client.query("select public.delete_archived_vehicle($1)", [vehicleId]));
    } finally {
      await client.query("rollback");
      client.release();
    }
  }

  it("refuse a deletion without an owner, or of another owner's or an active vehicle", async () => {
    const { vehicleId } = await fullVehicle(A, "Function", { archived: true });
    expect(await callDelete(null, vehicleId)).toBe("MB401");
    expect(await callDelete("", vehicleId)).toBe("MB401");
    expect(await callDelete(B.userId, vehicleId)).toBe("MB404");
    expect(await callDelete(A.userId, vehicleId)).toBe("ok");
    const active = await fullVehicle(A, "Function active");
    expect(await callDelete(A.userId, active.vehicleId)).toBe("MB409");
  });

  it("can't be executed by the worker or PUBLIC, and the web role's grants are unchanged", async () => {
    for (const statement of [
      `select public.delete_archived_vehicle('${randomUUID()}')`,
      "select * from public.storage_usage_by_owner()",
      "select public.latest_applied_migration()"
    ])
      expect(await sqlState(worker.pool.query(statement))).toBe("42501");
    const open = await rows(
      "select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.pronamespace = 'public'::regnamespace and p.prosecdef and a.grantee = 0"
    );
    expect(open).toEqual([]);
    const [grants] = await rows<{ vehicles: boolean; odometer: boolean }>(
      "select has_table_privilege('mboard_test_app', 'vehicles', 'DELETE') as vehicles, has_table_privilege('mboard_test_app', 'odometer_readings', 'DELETE') as odometer"
    );
    expect(grants).toEqual({ vehicles: false, odometer: false });
  });

  it("return storage sums only and restore the caller's owner context", async () => {
    const client = await database.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [A.userId]);
      const usage = await client.query("select * from public.storage_usage_by_owner()");
      expect(usage.fields.map(({ name }) => name)).toEqual([
        "owner_id",
        "document_bytes",
        "gallery_bytes"
      ]);
      const setting = await client.query<{ owner: string }>(
        "select current_setting('mboard.owner_id') as owner"
      );
      expect(setting.rows[0]?.owner).toBe(A.userId);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

// ---------------------------------------------------------------------------------------------

describe("GET /api/v1/admin/overview", () => {
  it("answers 401 to anonymous and 404 to a member, before any work", async () => {
    const list = vi.spyOn(services.administrationRepository, "users");
    as(null);
    expect((await adminRoute.GET()).status).toBe(401);
    as(A);
    const member = await adminRoute.GET();
    expect([member.status, await code(member)]).toEqual([404, "not_found"]);
    expect(list).not.toHaveBeenCalled();
  });

  it("shows accounts, storage sums and real health values, never another owner's content", async () => {
    const own = await fullVehicle(B, "Confidential model", { label: "CONFIDENTIAL" });
    const pending = randomUUID();
    await administrative.db.insert(users).values({
      id: pending,
      name: "Synthetic Pending",
      email: `pending-${pending}@example.invalid`,
      applicationAccessEnabled: false
    });
    await rows(
      "insert into sessions (user_id, token, created_at, updated_at, expires_at) values ($1, $2, '2026-12-01T08:00:00Z', now(), now() + interval '1 day'), ($1, $3, '2026-12-05T08:00:00Z', now(), now() - interval '1 day')",
      [B.userId, randomUUID(), randomUUID()]
    );
    as(ADMIN);
    const response = await adminRoute.GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const { data: overview } = (await response.json()) as {
      data: {
        users: Array<Record<string, unknown>>;
        health: Record<string, unknown> & { freeDiskBytes: number };
      };
    };
    const byId = new Map(overview.users.map((user) => [user.id, user]));
    const [expected] = await rows<{ bytes: number }>(
      "select ((select coalesce(sum(byte_size), 0) from attachments where owner_id = $1) + (select coalesce(sum(byte_size + thumbnail_byte_size), 0) from gallery_photos where owner_id = $1))::int as bytes",
      [B.userId]
    );
    expect(expected?.bytes).toBeGreaterThan(0);
    expect(byId.get(B.userId)).toEqual({
      id: B.userId,
      email: B.email,
      role: "member",
      status: "Admitted",
      joinedAt: expect.any(String),
      // The newest session that has not expired.
      lastSignInAt: "2026-12-01T08:00:00.000Z",
      storedBytes: expected?.bytes
    });
    expect(byId.get(pending)).toMatchObject({ status: "Pending", lastSignInAt: null });
    expect(overview.health).toEqual({
      database: { reachable: true, latestMigration: "0027_m12i_vehicle_image_source" },
      freeDiskBytes: expect.any(Number),
      totalDiskBytes: expect.any(Number),
      storedBytes: overview.users.reduce((sum, user) => sum + Number(user.storedBytes), 0),
      email: "Development capture",
      // M12a: read from operations_status (other suites may have written the worker's row).
      backup: expect.any(Object),
      worker: expect.any(Object),
      reminders: expect.any(Object),
      dataAlarm: expect.any(Object)
    });
    expect(overview.health.freeDiskBytes).toBeGreaterThan(0);
    const body = JSON.stringify(overview);
    for (const forbidden of ["CONFIDENTIAL", "Confidential", own.vehicleId, ...own.storageKeys])
      expect(body.includes(forbidden)).toBe(false);
  });

  it("reports a failing database check honestly", async () => {
    as(ADMIN);
    vi.spyOn(services.administrationRepository, "latestMigration").mockRejectedValueOnce(
      new Error("synthetic")
    );
    const { data: overview } = (await (await adminRoute.GET()).json()) as {
      data: { health: { database: unknown } };
    };
    expect(overview.health.database).toEqual({ reachable: false, latestMigration: null });
  });
});
