import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AttachmentRepository,
  FactoryRepository,
  GarageRepository,
  createDatabase,
  readDatabaseEnvironment,
  users
} from "@mboard/db";
import {
  AttachmentService,
  FactorySpecificationService,
  type ApplicationPrincipal,
  type VehicleWrite
} from "@mboard/domain";
import { LocalFileStorage } from "@mboard/integrations";
import { CarDataArchiveParser } from "@mboard/integrations/cardata-archive";
import {
  SYNTHETIC_ARCHIVE_BASIC_VALUES,
  SYNTHETIC_ARCHIVE_VIN,
  SYNTHETIC_EXCLUDED_MARKERS,
  SYNTHETIC_SVG,
  imageAlphaSamples,
  imageMetadataPresence,
  imageSize,
  syntheticCarDataArchive,
  syntheticOwnCarPicture,
  syntheticPdf,
  syntheticPaddedContentBox,
  syntheticPaddedTransparentPng,
  syntheticPng,
  syntheticTransparentPng
} from "@mboard/integrations/testing";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getServerEnvironment } from "@/lib/server/env";

/*
 * Milestone 10a through the real routes: the session is mocked, the services are real and use
 * the guarded mboard_test database and a temporary storage directory. All data is synthetic
 * (synthetic VIN, invented option codes mixed with catalogue codes, a generated PNG).
 */

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Factory integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Factory integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Factory integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Factory integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());
const garage = new GarageRepository(runtime.db);

const live = vi.hoisted(() => ({
  factory: null as unknown as Record<string, (...args: unknown[]) => unknown>,
  attachments: null as unknown as Record<string, (...args: unknown[]) => unknown>
}));
const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));

function forward(name: "factory" | "attachments") {
  return new Proxy(
    {},
    {
      get: (_, property: string) => {
        const target = live[name];
        const value = target[property];
        return typeof value === "function" ? value.bind(target) : value;
      }
    }
  );
}

vi.mock("@/lib/server/session", () => session);
vi.mock("@/lib/server/services", () => ({
  factorySpecificationService: forward("factory"),
  attachmentService: forward("attachments")
}));

const specRoute = await import("@/app/api/v1/vehicles/[vehicleId]/factory-specification/route");
const importRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/factory-specification/import/route");
const factsRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/factory-specification/facts/route");
const optionsRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/factory-specification/options/route");
const optionListRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/factory-specification/option-list/route");
const optionRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/factory-specification/options/[code]/route");
const imageRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/factory-specification/image/route");
const contentRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/attachments/[attachmentId]/content/route");

const ownerA = randomUUID();
const ownerB = randomUUID();
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});
const A = principal(ownerA);
const B = principal(ownerB);

const vehicleWrite = (model: string, vin: string | null): VehicleWrite => ({
  registrationNumber: null,
  vin,
  model,
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: "gasoline",
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
});

let storageRoot = "";
let storage: LocalFileStorage;
let factory: FactorySpecificationService;
let attachments: AttachmentService;
let vehicleA = "";
let vehicleNoVin = "";
let vehicleOtherVin = "";
let vehicleB = "";

// The mutation guard accepts only the configured application origin (APP_BASE_URL; in the
// generated test environment and in CI http://127.0.0.1:3100), so requests are built from it.
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;
const base = (vehicleId: string) => `${origin}/api/v1/vehicles/${vehicleId}/factory-specification`;
const ctx = (vehicleId: string) => ({ params: Promise.resolve({ vehicleId }) });
const optionCtx = (vehicleId: string, code: string) => ({
  params: Promise.resolve({ vehicleId, code })
});

function json(method: string, url: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function upload(vehicleId: string, mode: string, bytes: Uint8Array, field = "file"): Request {
  const form = new FormData();
  form.set(field, new Blob([new Uint8Array(bytes)], { type: "text/xml" }), "archive.xml");
  return new Request(`${base(vehicleId)}/import?mode=${mode}`, {
    method: "POST",
    headers: { origin },
    body: form
  });
}

function pictureUpload(vehicleId: string, bytes: Uint8Array, field = "file"): Request {
  const form = new FormData();
  form.set(field, new Blob([new Uint8Array(bytes)], { type: "image/png" }), "ABC 123.png");
  return new Request(`${base(vehicleId)}/image`, {
    method: "POST",
    headers: { origin },
    body: form
  });
}

async function body<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

type SpecData = {
  facts: Array<{
    key: string;
    value: string;
    code: string | null;
    source: string;
    rawValue: string | null;
  }>;
  options: Array<{ code: string; name: string | null; source: string; group: string }>;
  image: { attachmentId: string; contentUrl: string; source: string } | null;
  documents: Array<{ id: string }>;
  hero: {
    title: string;
    meta: string | null;
    paint: { value: string; code: string | null } | null;
    built: string | null;
  };
  factGroups: Array<{
    group: string;
    rows: Array<{ key: string; value: string; source: string | null }>;
  }>;
  empty: boolean;
};

async function spec(owner: ApplicationPrincipal, vehicleId: string): Promise<SpecData> {
  session.currentPrincipal.mockResolvedValue(owner);
  const response = await specRoute.GET(json("GET", base(vehicleId)), ctx(vehicleId));
  expect(response.status).toBe(200);
  return (await body<{ data: SpecData }>(response)).data;
}

async function storedFiles(): Promise<number> {
  const walk = async (directory: string): Promise<number> => {
    let count = 0;
    for (const entry of await readdir(directory, { withFileTypes: true }))
      count += entry.isDirectory() ? await walk(join(directory, entry.name)) : 1;
    return count;
  };
  return walk(storageRoot);
}

async function storageKeyOf(attachmentId: string): Promise<string> {
  const row = await administrative.pool.query<{ storage_key: string }>(
    "select storage_key from attachments where id = $1",
    [attachmentId]
  );
  const key = row.rows[0]?.storage_key;
  if (!key) throw new Error("Attachment row missing.");
  return key;
}

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "mboard-factory-integration-"));
  storage = new LocalFileStorage(storageRoot);
  const processor = new SharpUploadProcessor();
  factory = new FactorySpecificationService(
    garage,
    new FactoryRepository(runtime.db),
    new CarDataArchiveParser(),
    processor,
    storage,
    { quotaBytes: 250 * 1024 * 1024, log: vi.fn() }
  );
  attachments = new AttachmentService(
    garage,
    new AttachmentRepository(runtime.db),
    storage,
    processor,
    {
      quotaBytes: 250 * 1024 * 1024,
      log: vi.fn()
    }
  );
  live.factory = factory as unknown as Record<string, (...args: unknown[]) => unknown>;
  live.attachments = attachments as unknown as Record<string, (...args: unknown[]) => unknown>;
  await administrative.db.insert(users).values(
    [ownerA, ownerB].map((id, index) => ({
      id,
      email: `factory-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Factory Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = (await garage.create(ownerA, vehicleWrite("M2 Competition", SYNTHETIC_ARCHIVE_VIN)))
    .id;
  vehicleNoVin = (await garage.create(ownerA, vehicleWrite("Synthetic no VIN", null))).id;
  vehicleOtherVin = (
    await garage.create(ownerA, vehicleWrite("Synthetic other VIN", "WBSYNTH0000000002"))
  ).id;
  vehicleB = (await garage.create(ownerB, vehicleWrite("Synthetic B", "WBSYNTH0000000003"))).id;
});

beforeEach(() => {
  session.currentPrincipal.mockResolvedValue(A);
});

afterAll(async () => {
  const owners = [[ownerA, ownerB]];
  await administrative.pool.query(
    "delete from factory_attachments where owner_id = any($1::uuid[])",
    owners
  );
  await administrative.pool.query(
    "delete from factory_facts where owner_id = any($1::uuid[])",
    owners
  );
  await administrative.pool.query(
    "delete from factory_options where owner_id = any($1::uuid[])",
    owners
  );
  await administrative.pool.query(
    "delete from attachments where owner_id = any($1::uuid[])",
    owners
  );
  await rm(storageRoot, { recursive: true, force: true });
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("migration 0016 at the database boundary", () => {
  const tables = ["factory_facts", "factory_options", "factory_attachments"];

  it("creates the three tables with forced RLS, web grants and no worker grant", async () => {
    const forced = await administrative.pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    expect(forced.rowCount).toBe(3);
    const grants = await administrative.pool.query<{ table_name: string; privilege_type: string }>(
      "select table_name, privilege_type from information_schema.role_table_grants where grantee = 'mboard_test_app' and table_name = any($1::text[]) order by table_name, privilege_type",
      [tables]
    );
    const byTable = (name: string) =>
      grants.rows.filter((row) => row.table_name === name).map((row) => row.privilege_type);
    expect(byTable("factory_facts")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    expect(byTable("factory_options")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    expect(byTable("factory_attachments")).toEqual(["DELETE", "INSERT", "SELECT"]);
    const workerGrants = await administrative.pool.query(
      "select 1 from information_schema.role_table_grants where grantee = 'mboard_test_worker' and table_name = any($1::text[])",
      [tables]
    );
    expect(workerGrants.rowCount).toBe(0);
    for (const name of tables)
      await expect(worker.pool.query(`select 1 from ${name} limit 1`)).rejects.toMatchObject({
        code: "42501"
      });
  });

  it("refuses rows without an owner context and rows forged for another owner", async () => {
    await factory.addOption(A, vehicleNoVin, { code: "0302", name: null, source: "owner" });
    for (const name of tables)
      await expect(runtime.pool.query(`select * from ${name}`)).resolves.toMatchObject({
        rowCount: 0
      });
    const client = await runtime.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerB]);
      await expect(
        client.query(
          "insert into factory_options (owner_id, vehicle_id, code, source) values ($1, $2, '0322', 'owner')",
          [ownerA, vehicleA]
        )
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  it("enforces the CHECK constraints and unique indexes", async () => {
    const client = await runtime.pool.connect();
    const attempt = async (statement: string, values: unknown[]) => {
      await client.query("savepoint attempt");
      try {
        await client.query(statement, values);
        return null;
      } catch (error) {
        return (error as { constraint?: string }).constraint ?? (error as { code?: string }).code;
      } finally {
        await client.query("rollback to savepoint attempt");
      }
    };
    const fact = (columns: string, values: string) =>
      `insert into factory_facts (owner_id, vehicle_id, ${columns}) values ($1, $2, ${values})`;
    const params = [ownerA, vehicleNoVin];
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerA]);
      expect(
        await attempt(fact("key, value, source", "'plant', 'Leipzig', 'owner'"), params)
      ).toBeNull();
      await client.query(fact("key, value, source", "'plant', 'Leipzig', 'owner'"), params);
      expect(await attempt(fact("key, value, source", "'plant', 'Munich', 'owner'"), params)).toBe(
        "factory_facts_standard_key_unique"
      );
      expect(await attempt(fact("key, value, source", "'custom', 'x', 'owner'"), params)).toBe(
        "factory_facts_label_valid"
      );
      expect(
        await attempt(fact("key, label, value, source", "'plant', 'Label', 'x', 'owner'"), params)
      ).toBe("factory_facts_label_valid");
      await client.query(
        fact("key, label, value, source", "'custom', 'Keys', '2', 'owner'"),
        params
      );
      expect(
        await attempt(fact("key, label, value, source", "'custom', 'KEYS', '3', 'owner'"), params)
      ).toBe("factory_facts_custom_label_unique");
      expect(await attempt(fact("key, value, source", "'engine', ' S55', 'owner'"), params)).toBe(
        "factory_facts_value_valid"
      );
      expect(
        await attempt(fact("key, value, source", `'engine', '${"x".repeat(121)}', 'owner'`), params)
      ).toBe("factory_facts_value_valid");
      expect(
        await attempt(
          fact("key, value, code, source", "'paint', 'Blue', 'C16C16C16C16', 'owner'"),
          params
        )
      ).toBe("factory_facts_code_valid");
      expect(
        await attempt(
          fact("key, value, raw_value, source", "'engine', 'S55', 'S55', 'owner'"),
          params
        )
      ).toBe("factory_facts_raw_value_import_only");
      expect(
        await attempt(
          fact(
            "key, value, raw_value, source",
            `'engine', 'S55', '${"x".repeat(201)}', 'cardata_archive'`
          ),
          params
        )
      ).toBe("factory_facts_raw_value_valid");
      const option = (code: string, name = "null") =>
        attempt(
          `insert into factory_options (owner_id, vehicle_id, code, name_override, source) values ($1, $2, '${code}', ${name}, 'owner')`,
          params
        );
      expect(await option("0712")).toBeNull();
      expect(await option("07a2")).toBe("factory_options_code_valid");
      expect(await option("07122")).toBe("factory_options_code_valid");
      expect(await option("0302")).toBe("factory_options_owner_vehicle_code_unique");
      expect(await option("0712", "''")).toBe("factory_options_name_override_valid");
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
});

describe("factory routes without a session", () => {
  it("answer 401 before any work", async () => {
    session.currentPrincipal.mockResolvedValue(null);
    const spies = [
      "view",
      "previewImport",
      "applyImport",
      "saveFacts",
      "addOption",
      "renameOption",
      "removeOption",
      "addOptions",
      "saveOwnImage",
      "removeImage"
    ].map((name) => vi.spyOn(factory, name as keyof FactorySpecificationService));
    const archive = await syntheticCarDataArchive({ image: null });
    const responses = await Promise.all([
      specRoute.GET(json("GET", base(vehicleA)), ctx(vehicleA)),
      importRoute.POST(upload(vehicleA, "apply", archive), ctx(vehicleA)),
      factsRoute.PATCH(json("PATCH", `${base(vehicleA)}/facts`, { facts: [] }), ctx(vehicleA)),
      optionsRoute.POST(json("POST", `${base(vehicleA)}/options`, { code: "0712" }), ctx(vehicleA)),
      optionRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/options/0712`, { name: "x" }),
        optionCtx(vehicleA, "0712")
      ),
      optionRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/options/0712`),
        optionCtx(vehicleA, "0712")
      ),
      imageRoute.DELETE(json("DELETE", `${base(vehicleA)}/image`), ctx(vehicleA)),
      optionListRoute.POST(
        json("POST", `${base(vehicleA)}/option-list`, { options: [{ code: "0712" }] }),
        ctx(vehicleA)
      ),
      imageRoute.POST(pictureUpload(vehicleA, await syntheticOwnCarPicture()), ctx(vehicleA))
    ]);
    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

describe("CarData archive import", () => {
  it("refuses a vehicle without a VIN and a different VIN with 422", async () => {
    const archive = await syntheticCarDataArchive({ image: null });
    const missing = await importRoute.POST(
      upload(vehicleNoVin, "preview", archive),
      ctx(vehicleNoVin)
    );
    expect(missing.status).toBe(422);
    expect(await body(missing)).toMatchObject({
      error: { code: "vehicle_vin_missing", message: "Add the VIN in My Garage first." }
    });
    const mismatch = await importRoute.POST(
      upload(vehicleOtherVin, "apply", archive),
      ctx(vehicleOtherVin)
    );
    expect(mismatch.status).toBe(422);
    expect(await body(mismatch)).toMatchObject({ error: { code: "archive_vin_mismatch" } });
    expect((await spec(A, vehicleOtherVin)).empty).toBe(true);
  });

  it("refuses something that is not an archive, a bad mode and a missing file", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    const notArchive = await importRoute.POST(
      upload(vehicleA, "preview", await syntheticCarDataArchive({ root: "otherRoot" })),
      ctx(vehicleA)
    );
    expect(notArchive.status).toBe(400);
    expect(await body(notArchive)).toMatchObject({ error: { code: "invalid_archive" } });
    const doctype = await importRoute.POST(
      upload(vehicleA, "preview", await syntheticCarDataArchive({ prolog: "<!DOCTYPE x>\n" })),
      ctx(vehicleA)
    );
    expect(doctype.status).toBe(400);
    const badMode = await importRoute.POST(
      upload(vehicleA, "later", await syntheticCarDataArchive()),
      ctx(vehicleA)
    );
    expect(badMode.status).toBe(400);
    const wrongField = await importRoute.POST(
      upload(vehicleA, "preview", await syntheticCarDataArchive(), "document"),
      ctx(vehicleA)
    );
    expect(wrongField.status).toBe(400);
    const tooLarge = await importRoute.POST(
      upload(vehicleA, "preview", new Uint8Array(5 * 1024 * 1024 + 1).fill(0x20)),
      ctx(vehicleA)
    );
    expect(tooLarge.status).toBe(413);
    expect(await body(tooLarge)).toMatchObject({ error: { code: "archive_too_large" } });
  });

  it("previews without changes, applies, and re-applies idempotently", async () => {
    const filesBefore = await storedFiles();
    const archive = await syntheticCarDataArchive({ vin: SYNTHETIC_ARCHIVE_VIN.toLowerCase() });
    const preview = await importRoute.POST(upload(vehicleA, "preview", archive), ctx(vehicleA));
    expect(preview.status).toBe(200);
    const previewPlan = (await body<{ data: { plan: Record<string, unknown> } }>(preview)).data
      .plan;
    expect(previewPlan).toMatchObject({ image: "new", changes: true });
    expect((await spec(A, vehicleA)).empty).toBe(true);
    expect(await storedFiles()).toBe(filesBefore);

    const applied = await importRoute.POST(upload(vehicleA, "apply", archive), ctx(vehicleA));
    expect(applied.status).toBe(200);
    const result = (
      await body<{ data: { plan: unknown; result: Record<string, unknown> } }>(applied)
    ).data;
    expect(result.plan).toEqual(previewPlan);
    expect(result.result).toMatchObject({ factsSet: 15, optionsAdded: 8, image: "new" });
    expect(await storedFiles()).toBe(filesBefore + 1);

    const data = await spec(A, vehicleA);
    expect(data.empty).toBe(false);
    expect(data.hero).toEqual({
      title: "BMW M2 Competition",
      meta: "F87 · 2U71 · S55",
      paint: { value: "Long Beach Blue metallic", code: "C16" },
      built: "Built 13 Mar 2020"
    });
    const paint = data.facts.find((fact) => fact.key === "paint");
    expect(paint).toMatchObject({
      value: "Long Beach Blue metallic",
      code: "C16",
      source: "cardata_archive",
      rawValue: "LONG BEACH BLUE METALLIC"
    });
    expect(
      data.factGroups.find((group) => group.group === "identification")?.rows[0]
    ).toMatchObject({
      key: "vin",
      value: SYNTHETIC_ARCHIVE_VIN,
      source: null
    });
    expect(data.options.map((option) => option.code).sort()).toEqual(
      ["01CA", "02MK", "0712", "08KA", "0760", "ZZ01", "0674", "ZZ02"].sort()
    );
    expect(data.options.find((option) => option.code === "ZZ01")).toMatchObject({
      name: null,
      group: "other"
    });
    expect(data.image).not.toBeNull();

    // Nothing of the excluded sections reached the database or the response.
    const serialized = JSON.stringify(data);
    const stored = JSON.stringify(
      (
        await administrative.pool.query(
          "select f.*, o.* from factory_facts f full join factory_options o on false where coalesce(f.owner_id, o.owner_id) = $1",
          [ownerA]
        )
      ).rows
    );
    const audits = JSON.stringify(
      (
        await administrative.pool.query(
          "select action, safe_summary from audit_records where owner_id = $1 and entity_type = 'factory_specification'",
          [ownerA]
        )
      ).rows
    );
    for (const marker of SYNTHETIC_EXCLUDED_MARKERS) {
      expect(serialized).not.toContain(marker);
      expect(stored).not.toContain(marker);
      expect(audits).not.toContain(marker);
    }
    expect(stored).not.toContain("EE");
    // Audit summaries hold counts and kinds only, never values or the VIN.
    expect(audits).toContain("factory.imported");
    expect(audits).not.toContain("LONG BEACH");
    expect(audits).not.toContain(SYNTHETIC_ARCHIVE_VIN);

    const again = await importRoute.POST(upload(vehicleA, "apply", archive), ctx(vehicleA));
    expect(again.status).toBe(200);
    const second = (await body<{ data: { plan: Record<string, unknown> } }>(again)).data.plan;
    expect(second).toMatchObject({ changes: false, image: "unchanged", facts: [] });
    expect(await storedFiles()).toBe(filesBefore + 1);
    expect((await spec(A, vehicleA)).image?.attachmentId).toBe(data.image?.attachmentId);
  });

  it("stores the archive image as a WebP that keeps its transparency", async () => {
    const data = await spec(A, vehicleA);
    if (!data.image) throw new Error("Image expected.");
    const response = await contentRoute.GET(json("GET", `${origin}${data.image.contentUrl}`), {
      params: Promise.resolve({ vehicleId: vehicleA, attachmentId: data.image.attachmentId })
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    const samples = await imageAlphaSamples(new Uint8Array(await response.arrayBuffer()));
    expect(samples).toEqual({ format: "webp", corner: 0, centre: 255 });
  });

  it("keeps a hand-edited fact and hand-entered option on re-import; removed archive options return", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    const patch = await factsRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/facts`, {
        facts: [
          { key: "paint", value: "Long Beach Blue", code: "C16", source: "air_report" },
          { key: "power_kw", value: "302" },
          { key: "plant", value: "Leipzig", source: "owner" },
          { key: "custom", label: "Keys", value: "2" }
        ]
      }),
      ctx(vehicleA)
    );
    expect(patch.status).toBe(200);
    let data = await spec(A, vehicleA);
    expect(data.facts.find((fact) => fact.key === "paint")).toMatchObject({
      value: "Long Beach Blue",
      source: "air_report",
      rawValue: null
    });
    expect(data.facts.find((fact) => fact.key === "power_kw")?.source).toBe("owner");
    expect(data.hero.meta).toBe("F87 · 2U71 · S55 · 302 kW");
    expect(data.hero.built).toBe("Built 13 Mar 2020 in Leipzig");

    // A cardata option removed by hand, and one hand-entered option.
    expect(
      (
        await optionRoute.DELETE(
          json("DELETE", `${base(vehicleA)}/options/0760`),
          optionCtx(vehicleA, "0760")
        )
      ).status
    ).toBe(200);
    const added = await optionsRoute.POST(
      json("POST", `${base(vehicleA)}/options`, { code: "0322", source: "air_report" }),
      ctx(vehicleA)
    );
    expect(added.status).toBe(201);

    const archive = await syntheticCarDataArchive();
    const preview = await importRoute.POST(upload(vehicleA, "preview", archive), ctx(vehicleA));
    const plan = (
      await body<{
        data: { plan: { facts: Array<Record<string, unknown>>; options: Record<string, unknown> } };
      }>(preview)
    ).data.plan;
    expect(plan.facts).toEqual([
      expect.objectContaining({
        kind: "kept",
        key: "paint",
        current: { value: "Long Beach Blue", code: "C16", source: "air_report" }
      })
    ]);
    expect(plan.options).toMatchObject({ added: ["0760"], removed: [] });
    await importRoute.POST(upload(vehicleA, "apply", archive), ctx(vehicleA));
    data = await spec(A, vehicleA);
    expect(data.facts.find((fact) => fact.key === "paint")?.value).toBe("Long Beach Blue");
    expect(data.options.find((option) => option.code === "0760")?.source).toBe("cardata_archive");
    expect(data.options.find((option) => option.code === "0322")?.source).toBe("air_report");

    // An archive without 0712 removes that cardata option but keeps the hand-entered one.
    const fewer = await syntheticCarDataArchive({
      image: null,
      basicValues: SYNTHETIC_ARCHIVE_BASIC_VALUES.map(([name, value]) =>
        name === "List of optional equipment"
          ? [name, "01CA,02MK,08KA,0760,ZZ01,0674,ZZ02"]
          : [name, value]
      )
    });
    const applied = await importRoute.POST(upload(vehicleA, "apply", fewer), ctx(vehicleA));
    const appliedPlan = (
      await body<{ data: { plan: { options: { removed: string[] }; image: string } } }>(applied)
    ).data.plan;
    expect(appliedPlan.options.removed).toEqual(["0712"]);
    expect(appliedPlan.image).toBe("not_in_archive");
    data = await spec(A, vehicleA);
    expect(data.options.some((option) => option.code === "0712")).toBe(false);
    expect(data.options.some((option) => option.code === "0322")).toBe(true);
    expect(data.image).not.toBeNull();
  });

  it("replaces a different image and deletes the old file after commit", async () => {
    const before = await spec(A, vehicleA);
    if (!before.image) throw new Error("Image expected.");
    const oldKey = await storageKeyOf(before.image.attachmentId);
    const archive = await syntheticCarDataArchive({
      image: await syntheticTransparentPng(240, 140, { r: 200, g: 40, b: 40 })
    });
    const applied = await importRoute.POST(upload(vehicleA, "apply", archive), ctx(vehicleA));
    expect((await body<{ data: { plan: { image: string } } }>(applied)).data.plan.image).toBe(
      "replaced"
    );
    const after = await spec(A, vehicleA);
    expect(after.image?.attachmentId).not.toBe(before.image.attachmentId);
    expect(await storage.exists(oldKey)).toBe(false);
    const oldRow = await administrative.pool.query("select 1 from attachments where id = $1", [
      before.image.attachmentId
    ]);
    expect(oldRow.rowCount).toBe(0);
  });

  it("trims the image's transparent margins at import; the same archive is then unchanged", async () => {
    const archive = await syntheticCarDataArchive({ image: await syntheticPaddedTransparentPng() });
    const applied = await importRoute.POST(upload(vehicleA, "apply", archive), ctx(vehicleA));
    expect(applied.status).toBe(200);
    expect((await body<{ data: { plan: { image: string } } }>(applied)).data.plan.image).toBe(
      "replaced"
    );
    const data = await spec(A, vehicleA);
    if (!data.image) throw new Error("Image expected.");
    const response = await contentRoute.GET(json("GET", `${origin}${data.image.contentUrl}`), {
      params: Promise.resolve({ vehicleId: vehicleA, attachmentId: data.image.attachmentId })
    });
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // The opaque block and the faint shadow plus a 1 px transparent border, alpha kept.
    const content = syntheticPaddedContentBox();
    expect(await imageSize(bytes)).toEqual({
      width: content.width + 2,
      height: content.height + 2,
      hasAlpha: true
    });
    expect(await imageAlphaSamples(bytes)).toEqual({ format: "webp", corner: 0, centre: 255 });
    // Deterministic: re-importing the same archive finds the same SHA-256.
    const filesBefore = await storedFiles();
    const again = await importRoute.POST(upload(vehicleA, "apply", archive), ctx(vehicleA));
    expect((await body<{ data: { plan: { image: string } } }>(again)).data.plan.image).toBe(
      "unchanged"
    );
    expect((await spec(A, vehicleA)).image?.attachmentId).toBe(data.image.attachmentId);
    expect(await storedFiles()).toBe(filesBefore);
  });
});

describe("manual facts and options", () => {
  it("validates fact edits and deletes a cleared fact", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    const invalid = await factsRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/facts`, { facts: [{ key: "doors", value: "two" }] }),
      ctx(vehicleA)
    );
    expect(invalid.status).toBe(400);
    expect(await body(invalid)).toMatchObject({ error: { code: "invalid_fact_value" } });
    const unknownField = await factsRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/facts`, {
        facts: [{ key: "plant", value: "x", ownerId: ownerB }]
      }),
      ctx(vehicleA)
    );
    expect(unknownField.status).toBe(400);
    const cardataSource = await factsRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/facts`, {
        facts: [{ key: "plant", value: "x", source: "cardata_archive" }]
      }),
      ctx(vehicleA)
    );
    expect(cardataSource.status).toBe(400);
    const tooMany = await factsRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/facts`, {
        facts: Array.from({ length: 10 }, (_, index) => ({
          key: "custom",
          label: `Field ${index}`,
          value: "x"
        }))
      }),
      ctx(vehicleA)
    );
    expect(tooMany.status).toBe(400);
    expect(await body(tooMany)).toMatchObject({ error: { code: "too_many_custom_facts" } });
    const cleared = await factsRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/facts`, { facts: [{ key: "plant", value: null }] }),
      ctx(vehicleA)
    );
    expect(cleared.status).toBe(200);
    expect((await spec(A, vehicleA)).facts.some((fact) => fact.key === "plant")).toBe(false);
  });

  it("adds, renames and removes options with validation", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    const post = (payload: unknown) =>
      optionsRoute.POST(json("POST", `${base(vehicleNoVin)}/options`, payload), ctx(vehicleNoVin));
    const unnamed = await post({ code: "ZZ09" });
    expect(unnamed.status).toBe(400);
    expect(await body(unnamed)).toMatchObject({ error: { code: "option_name_required" } });
    expect((await post({ code: "zz09", name: "Synthetic track pack" })).status).toBe(201);
    const duplicate = await post({ code: "ZZ09", name: "Again" });
    expect(duplicate.status).toBe(409);
    expect(await body(duplicate)).toMatchObject({ error: { code: "option_exists" } });
    expect((await post({ code: "07-2", name: "x" })).status).toBe(400);

    const rename = await optionRoute.PATCH(
      json("PATCH", `${base(vehicleNoVin)}/options/0302`, { name: "Alarm with tilt sensor" }),
      optionCtx(vehicleNoVin, "0302")
    );
    expect(rename.status).toBe(200);
    expect(await body(rename)).toMatchObject({
      data: { code: "0302", name: "Alarm with tilt sensor", catalogueName: "Alarm system" }
    });
    // An empty name goes back to the catalogue name.
    const reset = await optionRoute.PATCH(
      json("PATCH", `${base(vehicleNoVin)}/options/0302`, { name: "" }),
      optionCtx(vehicleNoVin, "0302")
    );
    expect(await body(reset)).toMatchObject({ data: { name: "Alarm system", nameOverride: null } });
    const badCode = await optionRoute.PATCH(
      json("PATCH", `${base(vehicleNoVin)}/options/..%2F`, { name: "x" }),
      optionCtx(vehicleNoVin, "../")
    );
    expect(badCode.status).toBe(404);
    const removed = await optionRoute.DELETE(
      json("DELETE", `${base(vehicleNoVin)}/options/ZZ09`),
      optionCtx(vehicleNoVin, "zz09")
    );
    expect(removed.status).toBe(200);
    const gone = await optionRoute.DELETE(
      json("DELETE", `${base(vehicleNoVin)}/options/ZZ09`),
      optionCtx(vehicleNoVin, "ZZ09")
    );
    expect(gone.status).toBe(404);
  });

  it("removes the image only with confirmation and deletes its file", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    const data = await spec(A, vehicleA);
    if (!data.image) throw new Error("Image expected.");
    const key = await storageKeyOf(data.image.attachmentId);
    const unconfirmed = await imageRoute.DELETE(
      json("DELETE", `${base(vehicleA)}/image`),
      ctx(vehicleA)
    );
    expect(unconfirmed.status).toBe(409);
    expect(await body(unconfirmed)).toMatchObject({
      error: { code: "file_deletion_confirmation_required" }
    });
    expect(await storage.exists(key)).toBe(true);
    const confirmed = await imageRoute.DELETE(
      json("DELETE", `${base(vehicleA)}/image?confirmFileDeletion=true`),
      ctx(vehicleA)
    );
    expect(confirmed.status).toBe(200);
    expect(await body(confirmed)).toMatchObject({ data: { removed: true, fileDeleted: true } });
    expect(await storage.exists(key)).toBe(false);
    expect((await spec(A, vehicleA)).image).toBeNull();
    const again = await imageRoute.DELETE(
      json("DELETE", `${base(vehicleA)}/image?confirmFileDeletion=true`),
      ctx(vehicleA)
    );
    expect(again.status).toBe(404);
  });
});

describe("several option codes at once (M12i)", () => {
  const auditRows = async (vehicleId: string) =>
    (
      await administrative.pool.query<{ safe_summary: string }>(
        "select safe_summary from audit_records where vehicle_id = $1 and action = 'factory.options_added'",
        [vehicleId]
      )
    ).rows.map((row) => row.safe_summary);
  const post = (vehicleId: string, payload: unknown) =>
    optionListRoute.POST(json("POST", `${base(vehicleId)}/option-list`, payload), ctx(vehicleId));
  const stored = async (vehicleId: string) =>
    (await spec(A, vehicleId)).options.map(({ code, name, source }) => [code, name, source]).sort();

  it("adds them in one step, skips the ones that exist and does nothing the second time", async () => {
    const { id } = await garage.create(ownerA, vehicleWrite("Synthetic list", null));
    await factory.addOption(A, id, { code: "0302", name: "Own alarm name", source: "owner" });
    const list = {
      options: [
        { code: "210" },
        { code: "0302", name: "Not used" },
        { code: "zz17", name: "Synthetic pack" },
        { code: "0210", name: "Twice" }
      ],
      source: "air_report"
    };
    const first = await post(id, list);
    expect(first.status).toBe(201);
    expect((await body<{ meta: unknown }>(first)).meta).toEqual({ added: 2, skipped: 1 });
    const expected = [
      ["0210", "Dynamic Stability Control (DSC)", "air_report"],
      ["0302", "Own alarm name", "owner"],
      ["ZZ17", "Synthetic pack", "air_report"]
    ];
    expect(await stored(id)).toEqual(expected);
    const again = await post(id, list);
    expect(again.status).toBe(200);
    expect(await body(again)).toEqual({ data: [], meta: { added: 0, skipped: 3 } });
    expect(await stored(id)).toEqual(expected);
    // One record for the whole list, without a name typed by the owner.
    expect(await auditRows(id)).toEqual([
      "Owner added 2 option codes from a list; 1 already listed."
    ]);
    // The single form reads three characters in the same way.
    const single = await optionsRoute.POST(
      json("POST", `${base(id)}/options`, { code: "520" }),
      ctx(id)
    );
    expect((await body<{ data: { code: string } }>(single)).data.code).toBe("0520");
  });

  it("saves nothing when one entry is wrong", async () => {
    const { id } = await garage.create(ownerA, vehicleWrite("Synthetic list errors", null));
    const cases: Array<[unknown, number, string]> = [
      [{ options: [{ code: "0520" }, { code: "ZZ18" }] }, 400, "option_name_required"],
      [{ options: [{ code: "0520" }, { code: "05-2", name: "x" }] }, 400, "invalid_option_code"],
      [{ options: [] }, 400, "invalid_request"],
      [
        { options: Array.from({ length: 101 }, (_, index) => ({ code: `0${100 + index}` })) },
        400,
        "invalid_request"
      ],
      [{ options: [{ code: "0520" }], source: "cardata_archive" }, 400, "invalid_request"],
      [{ options: [{ code: "0520", ownerId: ownerB }] }, 400, "invalid_request"]
    ];
    for (const [payload, status, code] of cases) {
      const response = await post(id, payload);
      expect(response.status).toBe(status);
      expect(await body(response)).toMatchObject({ error: { code } });
    }
    expect(await stored(id)).toEqual([]);
    expect(await auditRows(id)).toEqual([]);
  });

  it("adds each code once when the same list is sent twice at the same time", async () => {
    const { id } = await garage.create(ownerA, vehicleWrite("Synthetic list race", null));
    const list = { options: [{ code: "0520" }, { code: "0522" }, { code: "0896" }] };
    const answers = await Promise.all([post(id, list), post(id, list), post(id, list)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 200, 201]);
    expect(await stored(id)).toHaveLength(3);
    expect(await auditRows(id)).toHaveLength(1);
  });
});

describe("the owner's own picture (M12i)", () => {
  const send = (vehicleId: string, bytes: Uint8Array, field?: string) =>
    imageRoute.POST(pictureUpload(vehicleId, bytes, field), ctx(vehicleId));
  const change = async (response: Response) =>
    (await body<{ data: { change: string } }>(response)).data.change;
  const failure = async (response: Response) => [
    response.status,
    (await body<{ error: { code: string; message: string } }>(response)).error.code
  ];
  const remove = (vehicleId: string) =>
    imageRoute.DELETE(
      json("DELETE", `${base(vehicleId)}/image?confirmFileDeletion=true`),
      ctx(vehicleId)
    );

  it("stores it trimmed, as WebP and without its metadata, and replaces and removes it", async () => {
    const { id } = await garage.create(ownerA, vehicleWrite("Synthetic picture", null));
    const files = await storedFiles();
    const added = await send(id, await syntheticOwnCarPicture());
    expect([added.status, await change(added)]).toEqual([201, "added"]);
    const first = (await spec(A, id)).image;
    if (!first) throw new Error("Picture expected.");
    expect(first.source).toBe("owner");
    const content = await contentRoute.GET(json("GET", `${origin}${first.contentUrl}`), {
      params: Promise.resolve({ vehicleId: id, attachmentId: first.attachmentId })
    });
    expect(content.headers.get("content-type")).toBe("image/webp");
    const bytes = new Uint8Array(await content.arrayBuffer());
    expect(await imageMetadataPresence(bytes)).toMatchObject({ exif: false });
    const size = await imageSize(bytes);
    expect(size.hasAlpha).toBe(true);
    // The canvas is 900 × 500; the car on it is smaller.
    expect(size.width).toBeLessThan(720);
    expect(size.height).toBeLessThan(300);
    // Neither the upload's file name nor any size-only trace of it is kept.
    const [row] = (
      await administrative.pool.query<{ display_name: string; image_source: string }>(
        `select a.display_name, f.image_source from attachments a
           join factory_attachments f on f.attachment_id = a.id where a.id = $1`,
        [first.attachmentId]
      )
    ).rows;
    expect(row).toEqual({ display_name: "Car picture.webp", image_source: "owner" });
    expect(await storedFiles()).toBe(files + 1);

    const same = await send(id, await syntheticOwnCarPicture());
    expect([same.status, await change(same)]).toEqual([200, "unchanged"]);
    expect((await spec(A, id)).image?.attachmentId).toBe(first.attachmentId);
    expect(await storedFiles()).toBe(files + 1);

    const oldKey = await storageKeyOf(first.attachmentId);
    const other = await send(id, await syntheticOwnCarPicture("webp", "#2a6bb8"));
    expect([other.status, await change(other)]).toEqual([201, "replaced"]);
    expect(await storage.exists(oldKey)).toBe(false);
    expect(await storedFiles()).toBe(files + 1);

    expect((await remove(id)).status).toBe(200);
    expect((await spec(A, id)).image).toBeNull();
    expect(await storedFiles()).toBe(files);
  });

  it("refuses what isn't a transparent PNG or WebP, and leaves nothing behind", async () => {
    const { id } = await garage.create(ownerA, vehicleWrite("Synthetic refusals", null));
    const files = await storedFiles();
    const opaque = await send(id, await syntheticPng(300, 200));
    expect(opaque.status).toBe(422);
    expect(await body(opaque)).toMatchObject({
      error: {
        code: "picture_not_transparent",
        message: "This picture has no transparent background, so it can't be used here."
      }
    });
    expect(await failure(await send(id, syntheticPdf("x")))).toEqual([415, "picture_type"]);
    expect(await failure(await send(id, SYNTHETIC_SVG))).toEqual([415, "picture_type"]);
    const broken = (await syntheticOwnCarPicture()).slice(0, 60);
    expect(await failure(await send(id, broken))).toEqual([415, "picture_unreadable"]);
    expect(await failure(await send(id, new Uint8Array(20 * 1024 * 1024 + 1)))).toEqual([
      413,
      "picture_too_large"
    ]);
    expect((await send(id, await syntheticOwnCarPicture(), "picture")).status).toBe(400);
    expect((await spec(A, id)).image).toBeNull();
    expect(await storedFiles()).toBe(files);
  });

  it("counts in the storage quota and gives the file back when it doesn't fit", async () => {
    const { id } = await garage.create(ownerA, vehicleWrite("Synthetic quota", null));
    const files = await storedFiles();
    const small = new FactorySpecificationService(
      garage,
      new FactoryRepository(runtime.db),
      new CarDataArchiveParser(),
      new SharpUploadProcessor(),
      storage,
      { quotaBytes: 100, log: vi.fn() }
    );
    live.factory = small as unknown as typeof live.factory;
    try {
      expect(await failure(await send(id, await syntheticOwnCarPicture()))).toEqual([
        409,
        "quota_exceeded"
      ]);
    } finally {
      live.factory = factory as unknown as typeof live.factory;
    }
    expect(await storedFiles()).toBe(files);
  });

  it("is kept by an archive import; removed, the import brings BMW's", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    const archive = await syntheticCarDataArchive();
    const plan = async (mode: string) =>
      (
        await body<{ data: { plan: { image: string } } }>(
          await importRoute.POST(upload(vehicleA, mode, archive), ctx(vehicleA))
        )
      ).data.plan.image;
    // BMW's picture first, replaced by the owner's.
    expect(await plan("apply")).toBe("new");
    expect((await spec(A, vehicleA)).image?.source).toBe("cardata_archive");
    expect(await change(await send(vehicleA, await syntheticOwnCarPicture()))).toBe("replaced");
    const own = (await spec(A, vehicleA)).image;
    const files = await storedFiles();
    expect([await plan("preview"), await plan("apply")]).toEqual(["kept_own", "kept_own"]);
    expect((await spec(A, vehicleA)).image).toEqual(own);
    expect(await storedFiles()).toBe(files);
    expect((await remove(vehicleA)).status).toBe(200);
    expect(await plan("apply")).toBe("new");
    expect((await spec(A, vehicleA)).image?.source).toBe("cardata_archive");
    expect((await remove(vehicleA)).status).toBe(200);
  });

  it("reads a picture without a source as the archive's (a version before M12i saved it)", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    await importRoute.POST(
      upload(vehicleA, "apply", await syntheticCarDataArchive()),
      ctx(vehicleA)
    );
    await administrative.pool.query(
      "update factory_attachments set image_source = null where vehicle_id = $1",
      [vehicleA]
    );
    expect((await spec(A, vehicleA)).image?.source).toBe("cardata_archive");
    expect((await remove(vehicleA)).status).toBe(200);
  });
});

describe("documents on the factory specification", () => {
  it("attaches PDFs and images to the factory_specification target", async () => {
    const pdf = await attachments.upload(A, vehicleA, {
      target: { kind: "factory_specification", id: vehicleA },
      originalName: "Synthetic AIR report.pdf",
      bytes: syntheticPdf("Synthetic AIR report")
    });
    expect(pdf.ok).toBe(true);
    const data = await spec(A, vehicleA);
    expect(data.documents.map((document) => document.id)).toEqual([pdf.ok ? pdf.value.id : ""]);
    // The target id must be the vehicle itself.
    const wrongTarget = await attachments.upload(A, vehicleA, {
      target: { kind: "factory_specification", id: vehicleNoVin },
      originalName: "Synthetic.pdf",
      bytes: syntheticPdf("Synthetic")
    });
    expect(wrongTarget).toEqual({ ok: false, error: "target_not_found" });
    // The internal vehicle-image link kind is not a public target.
    const internal = await attachments.upload(A, vehicleA, {
      target: { kind: "vehicle_image" as never, id: vehicleA },
      originalName: "Synthetic.pdf",
      bytes: syntheticPdf("Synthetic")
    });
    expect(internal.ok).toBe(false);
  });
});

describe("cross-tenant access", () => {
  it("refuses another owner's reads, writes, imports and image access", async () => {
    session.currentPrincipal.mockResolvedValue(A);
    await importRoute.POST(
      upload(vehicleA, "apply", await syntheticCarDataArchive()),
      ctx(vehicleA)
    );
    const own = await spec(A, vehicleA);
    if (!own.image) throw new Error("Image expected.");

    session.currentPrincipal.mockResolvedValue(B);
    const responses = await Promise.all([
      specRoute.GET(json("GET", base(vehicleA)), ctx(vehicleA)),
      importRoute.POST(upload(vehicleA, "apply", await syntheticCarDataArchive()), ctx(vehicleA)),
      factsRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/facts`, { facts: [{ key: "plant", value: "Forged" }] }),
        ctx(vehicleA)
      ),
      optionsRoute.POST(json("POST", `${base(vehicleA)}/options`, { code: "0322" }), ctx(vehicleA)),
      optionRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/options/0674`, { name: "Forged" }),
        optionCtx(vehicleA, "0674")
      ),
      optionRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/options/0674`),
        optionCtx(vehicleA, "0674")
      ),
      imageRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/image?confirmFileDeletion=true`),
        ctx(vehicleA)
      ),
      optionListRoute.POST(
        json("POST", `${base(vehicleA)}/option-list`, { options: [{ code: "0322" }] }),
        ctx(vehicleA)
      ),
      imageRoute.POST(pictureUpload(vehicleA, await syntheticOwnCarPicture()), ctx(vehicleA)),
      contentRoute.GET(json("GET", `${origin}${own.image.contentUrl}`), {
        params: Promise.resolve({ vehicleId: vehicleA, attachmentId: own.image.attachmentId })
      }),
      // B's own vehicle with A's attachment id.
      contentRoute.GET(json("GET", `${origin}${own.image.contentUrl}`), {
        params: Promise.resolve({ vehicleId: vehicleB, attachmentId: own.image.attachmentId })
      })
    ]);
    for (const response of responses) expect(response.status).toBe(404);
    expect(
      await attachments.listForTarget(B, vehicleA, { kind: "factory_specification", id: vehicleA })
    ).toBeNull();
    expect(
      await attachments.link(B, vehicleB, own.image.attachmentId, {
        kind: "factory_specification",
        id: vehicleB
      })
    ).toMatchObject({ ok: false });

    const after = await spec(A, vehicleA);
    expect(after.facts).toEqual(own.facts);
    expect(after.options).toEqual(own.options);
    expect(after.image).toEqual(own.image);
    expect((await spec(B, vehicleB)).empty).toBe(true);
  });
});
