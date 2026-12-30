import { randomUUID } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { createDatabase } from "@mboard/db";
import type { ApplicationPrincipal } from "@mboard/domain";
import { syntheticPng } from "@mboard/integrations/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Milestone 12g (ADR-031) through the real routes: 400 only for a request that is itself wrong and
 * a neutral 500 for everything else, control characters in free text, and how many uploads run at
 * a time. Only the session (and BMW's configuration) is mocked; the guarded mboard_test.
 */

const storageRoot = await vi.hoisted(async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join: joinPath } = await import("node:path");
  const directory = await mkdtemp(joinPath(tmpdir(), "mboard-hardening-"));
  process.env.MBOARD_STORAGE_DIR = directory;
  return directory;
});
const session = vi.hoisted(() => ({ currentPrincipal: vi.fn(), requireAdministrator: vi.fn() }));
vi.mock("@/lib/server/session", () => session);
vi.mock("@/lib/server/bmw-gate", () => ({
  personalBmwAccessAllowed: () => true,
  mockBmwConnectionAllowed: () => true
}));

const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (
  process.env.APP_ENV !== "test" ||
  !migrationUrl ||
  new URL(migrationUrl).pathname !== "/mboard_test"
)
  throw new Error("Route hardening tests require the guarded mboard_test database.");

const { database } = await import("@/lib/server/database");
const { getServerEnvironment } = await import("@/lib/server/env");
const { UPLOADS_IN_TOTAL, UPLOADS_PER_OWNER } = await import("@/lib/server/upload-slots");
const vehiclesRoute = await import("@/app/api/v1/vehicles/route");
const vehicleRoute = await import("@/app/api/v1/vehicles/[vehicleId]/route");
const odometerRoute = await import("@/app/api/v1/vehicles/[vehicleId]/odometer-readings/route");
const registerRoute = await import("@/app/api/v1/auth/register/route");
const invitationsRoute = await import("@/app/api/v1/invitations/route");
const authorizeRoute = await import("@/app/api/v1/bmw/authorize/route");
const connectionsRoute = await import("@/app/api/v1/bmw/connections/route");
const syncRoute = await import("@/app/api/v1/bmw/connections/[connectionId]/sync/route");
const attachmentsRoute = await import("@/app/api/v1/vehicles/[vehicleId]/attachments/route");
const photosRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/photos/route");
const wheelSetsRoute = await import("@/app/api/v1/vehicles/[vehicleId]/wheel-sets/route");
const tireSetsRoute = await import("@/app/api/v1/vehicles/[vehicleId]/tire-sets/route");
const modificationsRoute = await import("@/app/api/v1/vehicles/[vehicleId]/modifications/route");

const administrative = createDatabase(migrationUrl);
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;
const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;

type Owner = ApplicationPrincipal & { vehicleId: string };
async function createOwner(): Promise<Owner> {
  const [userId, vehicleId] = [randomUUID(), randomUUID()];
  const email = `hardening-${userId}@example.invalid`;
  await rows(
    "insert into users (id, name, email, email_verified, role, application_access_enabled) values ($1, 'Synthetic', $2, true, 'administrator', true)",
    [userId, email]
  );
  await rows("insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic car')", [
    vehicleId,
    userId
  ]);
  return { userId, email, role: "administrator", vehicleId };
}
const as = (owner: Owner) => {
  session.currentPrincipal.mockResolvedValue(owner);
  session.requireAdministrator.mockResolvedValue(owner);
};

let A: Owner;
let logged: string[] = [];
beforeAll(async () => {
  A = await createOwner();
});
beforeEach(() => {
  as(A);
  logged = [];
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...values: unknown[]) => {
      logged.push(values.map((value) => (value instanceof Error ? value.stack : value)).join(" "));
    });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await Promise.all([administrative.pool.end(), database.pool.end()]);
  await rm(storageRoot, { recursive: true, force: true });
});

const send = (body: string, method = "POST") =>
  new Request(`${origin}/synthetic`, {
    method,
    headers: { origin, "content-type": "application/json" },
    body
  });
const params = <T>(value: T) => ({ params: Promise.resolve(value) });

const VEHICLE = {
  registrationNumber: null,
  vin: null,
  model: "Synthetic M3",
  chassis: null,
  modelYear: 2020,
  engine: null,
  fuelType: "gasoline",
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
};
/** In every body, so that a leak would be found. */
const SECRET = "synthetic-secret-value-4711";

/** Every route that ends in `invalidRequest`: a right request, and a table it can't do without. */
const ROUTES: Record<
  string,
  { body: () => unknown; table: string; call: (request: Request) => Promise<Response> }
> = {
  "vehicles/route.ts": {
    body: () => ({ ...VEHICLE, engine: SECRET }),
    table: "vehicles",
    call: (request) => vehiclesRoute.POST(request)
  },
  "vehicles/[vehicleId]/route.ts": {
    body: () => ({ ...VEHICLE, engine: SECRET, updatedAt: "2026-12-01T10:00:00Z" }),
    table: "vehicles",
    call: (request) => vehicleRoute.PATCH(request, params({ vehicleId: A.vehicleId }))
  },
  "vehicles/[vehicleId]/odometer-readings/route.ts": {
    body: () => ({ km: 1000, measuredAt: "2026-12-01T10:00:00Z" }),
    table: "odometer_readings",
    call: (request) => odometerRoute.POST(request, params({ vehicleId: A.vehicleId }))
  },
  "auth/register/route.ts": {
    body: () => ({
      email: `${SECRET}@example.invalid`,
      name: "Synthetic",
      password: SECRET,
      token: SECRET.padEnd(43, "x")
    }),
    table: "invitations",
    call: (request) => registerRoute.POST(request)
  },
  "invitations/route.ts": {
    body: () => ({ email: `${SECRET}@example.invalid` }),
    table: "invitations",
    call: (request) => invitationsRoute.POST(request)
  },
  "bmw/authorize/route.ts": {
    body: () => ({ vehicleId: A.vehicleId }),
    table: "vehicles",
    call: (request) => authorizeRoute.POST(request)
  },
  "bmw/connections/route.ts": {
    body: () => ({ vehicleId: A.vehicleId }),
    table: "bmw_connections",
    call: (request) => connectionsRoute.POST(request)
  },
  "bmw/connections/[connectionId]/sync/route.ts": {
    body: () => ({ vehicleId: A.vehicleId }),
    table: "endpoint_rate_limits",
    call: (request) => syncRoute.POST(request, params({ connectionId: randomUUID() }))
  }
};

describe("400 for a wrong request, 500 for a fault of the server", () => {
  it("covers every route that answers with invalidRequest", async () => {
    const root = join(import.meta.dirname, "../app/api/v1");
    const files = (await readdir(root, { recursive: true })).filter((path) =>
      path.endsWith("route.ts")
    );
    const using = [];
    for (const path of files)
      if ((await readFile(join(root, path), "utf8")).includes("invalidRequest("))
        using.push(path.replaceAll("\\", "/"));
    expect(using.sort()).toEqual(Object.keys(ROUTES).sort());
  });

  it.each(Object.keys(ROUTES))("%s", async (name) => {
    const { body, table, call } = ROUTES[name]!;
    const malformed = await call(send(`{"${SECRET}`));
    expect([malformed.status, (await malformed.json()).error.code]).toEqual([
      400,
      "invalid_request"
    ]);
    const wrongFields = await call(send(JSON.stringify({ unexpected: true })));
    expect(wrongFields.status).toBe(400);
    expect((await wrongFields.json()).error.issues.length).toBeGreaterThan(0);
    expect(logged).toEqual([]);

    await rows(`alter table ${table} rename to unavailable_for_a_moment`);
    let failed: Response;
    try {
      failed = await call(send(JSON.stringify(body())));
    } finally {
      await rows(`alter table unavailable_for_a_moment rename to ${table}`);
    }
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({
      error: { code: "internal_error", message: "Something went wrong. Try again." }
    });
    expect(logged).toEqual(["[mboard] request.failed code=database:42P01"]);
  });

  it("answers 409 for a VIN the owner already has", async () => {
    const vin = "WBADUMMY123456789";
    const create = () => vehiclesRoute.POST(send(JSON.stringify({ ...VEHICLE, vin })));
    expect((await create()).status).toBe(201);
    const duplicate = await create();
    expect([duplicate.status, (await duplicate.json()).error.code]).toEqual([409, "duplicate_vin"]);
    const [current] = await rows<{ updated_at: Date }>(
      "select updated_at from vehicles where id = $1",
      [A.vehicleId]
    );
    const other = await vehicleRoute.PATCH(
      send(JSON.stringify({ ...VEHICLE, vin, updatedAt: current?.updated_at }), "PATCH"),
      params({ vehicleId: A.vehicleId })
    );
    expect([other.status, (await other.json()).error.code]).toEqual([409, "duplicate_vin"]);
    expect(logged).toEqual([]);
  });

  it("answers 400 for an odometer time in the future", async () => {
    const response = await odometerRoute.POST(
      send(JSON.stringify({ km: 1000, measuredAt: "2199-01-01T00:00:00Z" })),
      params({ vehicleId: A.vehicleId })
    );
    expect([response.status, (await response.json()).error.issues[0].path]).toEqual([
      400,
      ["measuredAt"]
    ]);
  });
});

/** An upload whose last bytes arrive when `finish` is called. */
async function heldUpload(bytes: Uint8Array, name: string, type: string, target?: string) {
  const form = new FormData();
  if (target) {
    form.set("target", "factory_specification");
    form.set("targetId", target);
  }
  form.set("file", new Blob([new Uint8Array(bytes)], { type }), name);
  const encoded = new Response(form);
  const contentType = encoded.headers.get("content-type") ?? "";
  const content = new Uint8Array(await encoded.arrayBuffer());
  let finish = () => undefined as void;
  const rest = new Promise<void>((resolve) => (finish = resolve));
  const request = new Request(`${origin}/synthetic`, {
    method: "POST",
    headers: { origin, "content-type": contentType },
    body: new ReadableStream({
      async start(controller) {
        controller.enqueue(content.slice(0, 100));
        await rest;
        controller.enqueue(content.slice(100));
        controller.close();
      }
    }),
    duplex: "half"
  } as RequestInit);
  return { request, finish };
}

describe("uploads at the same time", () => {
  const start = async (owner: Owner, kind: "document" | "photo") => {
    const png = await syntheticPng(8, 8);
    const held =
      kind === "document"
        ? await heldUpload(png, "synthetic.png", "image/png", owner.vehicleId)
        : await heldUpload(png, "synthetic.png", "image/png");
    as(owner);
    const route = kind === "document" ? attachmentsRoute : photosRoute;
    let status: number | null = null;
    const response = route
      .POST(held.request, params({ vehicleId: owner.vehicleId }))
      .then(async (value) => {
        status = value.status;
        return { status: value.status, body: await value.json() };
      });
    // The route has read who is asking and taken its slot before the next one starts.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { ...held, response, status: () => status };
  };

  it("runs two for one owner, documents and photos together, and refuses the third clearly", async () => {
    const running = [await start(A, "document"), await start(A, "photo")];
    expect(running).toHaveLength(UPLOADS_PER_OWNER);
    const third = await start(A, "photo");
    third.finish();
    expect(await third.response).toEqual({
      status: 429,
      body: {
        error: {
          code: "too_many_uploads",
          message: "Too many uploads at once. Wait until one is finished, then try again."
        }
      }
    });
    expect(running.map(({ status }) => status())).toEqual([null, null]);
    for (const upload of running) upload.finish();
    for (const upload of running) expect((await upload.response).status).toBe(201);
    // The slots are free again, also after a refused file.
    const refused = await start(A, "photo");
    refused.finish();
    expect((await refused.response).status).toBe(201);
  });

  it("runs four for everybody together", async () => {
    const [b, c] = [await createOwner(), await createOwner()];
    const running = [
      await start(A, "document"),
      await start(A, "photo"),
      await start(b, "document"),
      await start(b, "photo")
    ];
    expect(running).toHaveLength(UPLOADS_IN_TOTAL);
    const fifth = await start(c, "document");
    fifth.finish();
    expect((await fifth.response).status).toBe(429);
    for (const upload of running) upload.finish();
    for (const upload of running) expect((await upload.response).status).toBe(201);
    const next = await start(c, "document");
    next.finish();
    expect((await next.response).status).toBe(201);
  });

  it("frees the slot of an upload that breaks off", async () => {
    for (let upload = 0; upload < UPLOADS_PER_OWNER + 1; upload += 1) {
      const broken = new Request(`${origin}/synthetic`, {
        method: "POST",
        headers: { origin, "content-type": "multipart/form-data; boundary=x" },
        body: new ReadableStream({
          start(controller) {
            controller.error(new Error("connection closed"));
          }
        }),
        duplex: "half"
      } as RequestInit);
      const response = await photosRoute
        .POST(broken, params({ vehicleId: A.vehicleId }))
        .catch(() => null);
      expect(response?.status).not.toBe(429);
    }
  });
});

describe("control characters in free text", () => {
  const context = () => params({ vehicleId: A.vehicleId });
  const post = async (
    route: { POST: (request: Request, context: never) => Promise<Response> },
    body: Record<string, unknown>
  ) => {
    const response = await route.POST(send(JSON.stringify(body)), context() as never);
    return { status: response.status, body: JSON.stringify(await response.json()) };
  };
  const axle = { diameterIn: 19, widthIn: 9, offsetMm: 30 };
  const size = { widthMm: 275, aspectRatio: 35, rimDiameterIn: 19, marking: null };
  const forms: Record<
    string,
    {
      route: () => { POST: (request: Request, context: never) => Promise<Response> };
      body: () => Record<string, unknown>;
    }
  > = {
    "wheel set": {
      route: () => wheelSetsRoute,
      body: () => ({
        brand: "Synthetic",
        model: null,
        front: axle,
        rear: axle,
        frontSpacerMm: 0,
        rearSpacerMm: 0,
        idempotencyKey: randomUUID()
      })
    },
    "tire set": {
      route: () => tireSetsRoute,
      body: () => ({
        brand: "Synthetic",
        model: "Tire",
        type: "summer",
        front: size,
        rear: size,
        wheelSetId: null,
        distanceBefore: { kind: "new", km: null },
        idempotencyKey: randomUUID()
      })
    },
    modification: {
      route: () => modificationsRoute,
      body: () => ({
        name: "Synthetic part",
        category: "other",
        brand: null,
        partNumber: null,
        url: null,
        fittedBeforeOwnership: false,
        installed: { on: null, precision: null, km: null, kmPrecision: null },
        originalPartKept: null,
        customFields: [],
        idempotencyKey: randomUUID()
      })
    }
  };

  it.each(Object.keys(forms))(
    "refuses them in the notes of a %s, but not line breaks",
    async (kind) => {
      const { route, body } = forms[kind]!;
      for (const notes of ["bell\u0007", "escape\u001b[31m", "nul\u0000", "c1\u0085"]) {
        const refused = await post(route(), { ...body(), notes });
        expect([notes, refused.status]).toEqual([notes, 400]);
        expect(refused.body).toContain("Control characters are not allowed.");
      }
      const kept = await post(route(), { ...body(), notes: "First line\n\tsecond line" });
      expect([kind, kept.status, kept.body]).toEqual([kind, 201, kept.body]);
      expect(kept.body).toContain("First line\\n\\tsecond line");
    }
  );

  it("refuses them in one-line fields", async () => {
    for (const engine of ["S58\u0000", "S58\nB30", "S58\tB30"]) {
      const response = await vehiclesRoute.POST(send(JSON.stringify({ ...VEHICLE, engine })));
      expect([engine, response.status]).toEqual([engine, 400]);
    }
  });
});
