import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";

import {
  actionItems,
  attachments,
  createDatabase,
  expenses,
  factoryAttachments,
  hashGuestSecret,
  readDatabaseEnvironment,
  serviceEvents,
  serviceEventWorkItems,
  users
} from "@mboard/db";
import { DEFAULT_GUEST_SCOPE, type ApplicationPrincipal, type GuestScope } from "@mboard/domain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFullVehicle, type FullVehicle } from "@/test/full-vehicle";

import { GUEST_NEUTRAL_MESSAGE } from "./guest-page-rules";

/*
 * Milestone 11b through the real routes: guest links, the guest page and guest files. Only the
 * session and Next's request headers are mocked; the database is the guarded mboard_test and the
 * files live in a temporary storage directory. Every row and file is synthetic.
 */

const storageRoot = await vi.hoisted(async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "mboard-guest-"));
  process.env.MBOARD_STORAGE_DIR = directory;
  return directory;
});
const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));
vi.mock("@/lib/server/session", () => session);
const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Guest integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Guest integration requires the guarded mboard_test database.");
const workerUrl = process.env.DATABASE_WORKER_URL;
if (!workerUrl || new URL(workerUrl).username !== "mboard_test_worker")
  throw new Error("Guest integration requires the dedicated test worker role.");

const { getServerEnvironment } = await import("@/lib/server/env");
const { database } = await import("@/lib/server/database");
const services = await import("@/lib/server/services");
const { GUEST_FAILED_LOOKUP_MAX, GUEST_FAILED_LOOKUP_WINDOW_MS, guestLookupLimiter } =
  await import("@/lib/server/guest-access");
const listRoute = await import("@/app/api/v1/guest-links/route");
const linkRoute = await import("@/app/api/v1/guest-links/[linkId]/route");
const revokeRoute = await import("@/app/api/v1/guest-links/[linkId]/revoke/route");
const secretRoute = await import("@/app/share/[secret]/route");
const fileRoute = await import("@/app/share/files/[kind]/[id]/route");
const albumRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/albums/[albumId]/route");
const { default: SharePage } = await import("@/app/share/page");

const administrative = createDatabase(migrationUrl);
const worker = createDatabase(workerUrl);
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;

const principal = (): ApplicationPrincipal => {
  const userId = randomUUID();
  return { userId, role: "member", email: `guest-${userId}@example.invalid` };
};
const A = principal();
const B = principal();
const as = (who: ApplicationPrincipal | null) => session.currentPrincipal.mockResolvedValue(who);
const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;

const VIN = "WBSGUEST000000001";
const VEHICLE_PRICE = "40,000";
/** Amounts of categories a guest never sees, in euros as the app writes them. */
const HIDDEN_AMOUNTS = ["70.05", "333.33", "444.44"];

let car: FullVehicle;
let otherCar: FullVehicle;
let archivedCar: FullVehicle;
let foreign: FullVehicle;
let albumId: string;
let buildSheetId: string;

async function albumOf(vehicleId: string): Promise<string> {
  const [row] = await rows<{ id: string }>("select id from gallery_albums where vehicle_id = $1", [
    vehicleId
  ]);
  if (!row) throw new Error("The synthetic vehicle has no album.");
  return row.id;
}

beforeAll(async () => {
  for (const who of [A, B])
    await administrative.db.insert(users).values({
      id: who.userId,
      name: "Synthetic Guest Owner",
      email: who.email,
      emailVerified: true,
      applicationAccessEnabled: true
    });
  const vehicle = (owner: ApplicationPrincipal, label: string, archived = false) =>
    createFullVehicle(administrative, services.fileStorage, owner.userId, {
      model: `Synthetic ${label}`,
      label,
      archived
    });
  car = await vehicle(A, "Alpha");
  otherCar = await vehicle(A, "Bravo");
  archivedCar = await vehicle(A, "Charlie", true);
  foreign = await vehicle(B, "Foreign");
  albumId = await albumOf(car.vehicleId);

  const scope = { ownerId: A.userId, vehicleId: car.vehicleId };
  await rows("update vehicles set vin = $1, registration_number = 'GST 123' where id = $2", [
    VIN,
    car.vehicleId
  ]);
  const { db } = administrative;
  await db.insert(expenses).values([
    // One with the event's own expense, so that its total must leave it out.
    {
      ...scope,
      eventId: car.eventId,
      occurredOn: "2026-02-01",
      category: "insurance",
      amountCents: 33_333,
      idempotencyKey: randomUUID()
    },
    {
      ...scope,
      occurredOn: "2026-02-01",
      category: "taxes_fees",
      amountCents: 44_444,
      idempotencyKey: randomUUID()
    }
  ]);
  await db.insert(actionItems).values({
    ...scope,
    kind: "issue",
    title: "Alpha open issue",
    notes: "Alpha issue description",
    priority: "high",
    idempotencyKey: randomUUID()
  });
  const previousEvent = randomUUID();
  await db.insert(serviceEvents).values({
    ...scope,
    id: previousEvent,
    occurredOn: "2022-01-01",
    occurredOnLatest: "2022-12-31",
    ownershipScope: "previous_owner",
    idempotencyKey: randomUUID()
  });
  await db.insert(serviceEventWorkItems).values({
    ...scope,
    eventId: previousEvent,
    position: 0,
    description: "Alpha earlier job"
  });
  buildSheetId = randomUUID();
  const bytes = new TextEncoder().encode("synthetic build sheet");
  await db.insert(attachments).values({
    ...scope,
    id: buildSheetId,
    storageKey: await services.fileStorage.put(bytes),
    displayName: 'Build "sheet".pdf',
    kind: "document",
    mediaType: "application/pdf",
    byteSize: bytes.length,
    sha256: "cd".repeat(32)
  });
  await db
    .insert(factoryAttachments)
    .values({ ...scope, attachmentId: buildSheetId, role: "document" });
});

beforeEach(() => {
  session.currentPrincipal.mockReset();
  as(A);
  request.headers = new Headers();
  guestLookupLimiter.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await Promise.all([administrative.pool.end(), worker.pool.end(), database.pool.end()]);
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------

const NOTHING = Object.fromEntries(
  Object.keys(DEFAULT_GUEST_SCOPE).map((key) => [key, false])
) as GuestScope;
const EVERYTHING = Object.fromEntries(
  Object.keys(DEFAULT_GUEST_SCOPE).map((key) => [key, true])
) as GuestScope;

type Input = {
  name?: unknown;
  vehicleId?: unknown;
  expiresInDays?: unknown;
  include?: unknown;
  albumIds?: unknown;
};

function post(input: Input = {}, headers: Record<string, string> = { origin }) {
  return listRoute.POST(
    new Request(`${origin}/api/v1/guest-links`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        name: "Buyer – Martin",
        vehicleId: car.vehicleId,
        expiresInDays: 7,
        include: DEFAULT_GUEST_SCOPE,
        albumIds: [],
        ...input
      })
    })
  );
}

type Created = { id: string; secret: string; url: string };

async function create(input: Input = {}): Promise<Created> {
  const response = await post(input);
  expect(response.status).toBe(201);
  const { data } = (await response.json()) as { data: { id: string; url: string } };
  expect(data.url.startsWith(`${origin}/share/`)).toBe(true);
  return { ...data, secret: data.url.slice(`${origin}/share/`.length) };
}

const linkRequest = (method: string, headers: Record<string, string> = { origin }) =>
  new Request(`${origin}/api/v1/guest-links`, { method, headers });
const params = (linkId: string) => ({ params: Promise.resolve({ linkId }) });
const revoke = (id: string, headers?: Record<string, string>) =>
  revokeRoute.POST(linkRequest("POST", headers), params(id));
const remove = (id: string, headers?: Record<string, string>) =>
  linkRoute.DELETE(linkRequest("DELETE", headers), params(id));

async function list() {
  const response = await listRoute.GET(linkRequest("GET"));
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: Array<Record<string, unknown> & { id: string }> })
    .data;
}
const inList = async (id: string) => (await list()).find((link) => link.id === id);

const open = (secret: string) =>
  secretRoute.GET(new Request(`${origin}/share/${secret}`), {
    params: Promise.resolve({ secret })
  });

/** The `/share` page's HTML for a guest with this secret, or `null` for the neutral page. */
async function page(secret: string | null): Promise<string | null> {
  request.headers = new Headers(secret === null ? {} : { cookie: `mboard_share=${secret}` });
  try {
    return renderToStaticMarkup(await SharePage());
  } catch (error) {
    if (String((error as { digest?: unknown }).digest).includes("404")) return null;
    throw error;
  }
}

async function pageOf(secret: string): Promise<string> {
  const html = await page(secret);
  if (html === null) throw new Error("The guest page did not open.");
  return html;
}

async function file(secret: string | null, kind: string, id: string, query = "") {
  const response = await fileRoute.GET(
    new Request(`${origin}/share/files/${kind}/${id}${query}`, {
      headers: secret === null ? {} : { cookie: `other=1; mboard_share=${secret}` }
    }),
    { params: Promise.resolve({ kind, id }) }
  );
  // Read to the end, so that no stored file stays open.
  return new Response(await response.arrayBuffer(), response);
}

/** Makes a link's time be over, as the migration owner in its owner's RLS context. */
async function expire(id: string): Promise<void> {
  const client = await administrative.pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('mboard.owner_id', $1, true)", [A.userId]);
    await client.query(
      "update guest_links set created_at = now() - interval '2 days', expires_at = now() - interval '1 hour' where id = $1",
      [id]
    );
    await client.query("commit");
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------------------------

describe("the car's picture (M12i)", () => {
  it("mirrors BMW's picture and never the owner's own, whose text doesn't name BMW", async () => {
    const { secret } = await create();
    const setSource = (source: string | null) =>
      rows(
        "update factory_attachments set image_source = $2 where vehicle_id = $1 and role = 'vehicle_image'",
        [car.vehicleId, source]
      );
    // The synthetic row has no source, like one from a version before M12i: BMW's.
    for (const source of [null, "cardata_archive"]) {
      await setSource(source);
      const html = await pageOf(secret);
      expect(html).toContain("BMW image of the Synthetic Alpha");
      expect(html).toContain("scaleX(-1)");
    }
    await setSource("owner");
    const own = await pageOf(secret);
    expect(own).toContain("Picture of the Synthetic Alpha");
    expect(own).not.toContain("BMW image");
    expect(own).not.toContain("scaleX(-1)");
    await setSource(null);
  });
});

describe("the owner's links", () => {
  it("creates a link, shows its secret once and stores only the hash", async () => {
    const link = await create({ name: "  Buyer – Martin  ", albumIds: [albumId, albumId] });
    expect(link.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const listed = await inList(link.id);
    expect(listed).toMatchObject({
      name: "Buyer – Martin",
      status: "active",
      includes: "VIN, history, maintenance, mods, tires, factory spec · 1 album",
      include: DEFAULT_GUEST_SCOPE,
      viewCount: 0,
      lastViewedAt: null,
      revokedAt: null
    });
    const hash = hashGuestSecret(link.secret);
    const everything = JSON.stringify(await list());
    for (const secret of [link.secret, hash]) expect(everything).not.toContain(secret);
    const [row] = await rows<Record<string, unknown>>("select * from guest_links where id = $1", [
      link.id
    ]);
    expect(row?.token_hash).toBe(hash);
    expect(JSON.stringify(row)).not.toContain(link.secret);
    const lifetime = (row?.expires_at as Date).getTime() - (row?.created_at as Date).getTime();
    expect(lifetime).toBe(7 * 86_400_000);
  });

  it("accepts only 1, 7 or 30 days", async () => {
    for (const expiresInDays of [1, 7, 30]) await create({ expiresInDays });
    for (const expiresInDays of [0, 2, 31, 365, null, "7"])
      expect((await post({ expiresInDays })).status).toBe(400);
  });

  it("validates the name and every choice", async () => {
    for (const name of ["", "   ", "x".repeat(61), "line\nbreak", 5]) {
      const response = await post({ name });
      expect(response.status).toBe(400);
    }
    const { vin: _vin, ...withoutVin } = DEFAULT_GUEST_SCOPE;
    void _vin;
    for (const include of [withoutVin, { ...DEFAULT_GUEST_SCOPE, fuel: true }, {}, undefined])
      expect((await post({ include })).status).toBe(400);
    expect((await post({ albumIds: ["not-an-id"] })).status).toBe(400);
  });

  it("shares only the owner's own active vehicles and that vehicle's albums", async () => {
    for (const vehicleId of [foreign.vehicleId, archivedCar.vehicleId, randomUUID()])
      expect((await post({ vehicleId })).status).toBe(404);
    for (const other of [otherCar.vehicleId, foreign.vehicleId]) {
      const response = await post({ albumIds: [albumId, await albumOf(other)] });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_album" } });
    }
  });

  it("refuses requests without a session or from another origin", async () => {
    const link = await create();
    for (const headers of [{}, { origin: "https://evil.example" }]) {
      expect((await post({}, headers)).status).toBe(403);
      expect((await revoke(link.id, headers)).status).toBe(403);
      expect((await remove(link.id, headers)).status).toBe(403);
    }
    as(null);
    expect((await post()).status).toBe(401);
    expect((await revoke(link.id)).status).toBe(401);
    expect((await remove(link.id)).status).toBe(401);
    expect((await listRoute.GET(linkRequest("GET"))).status).toBe(401);
  });

  it("never shows or changes another owner's link", async () => {
    const link = await create();
    as(B);
    expect(await inList(link.id)).toBeUndefined();
    expect((await revoke(link.id)).status).toBe(404);
    expect((await remove(link.id)).status).toBe(404);
    as(A);
    expect(await inList(link.id)).toMatchObject({ status: "active" });
  });

  it("revokes, then removes, and records both", async () => {
    const link = await create({ name: "Audit link" });
    const refused = await remove(link.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "guest_link_active" } });
    expect((await revoke(link.id)).status).toBe(200);
    expect(await inList(link.id)).toMatchObject({ status: "revoked" });
    expect((await revoke(link.id)).status).toBe(200);
    expect((await remove(link.id)).status).toBe(200);
    expect(await inList(link.id)).toBeUndefined();
    expect((await remove(link.id)).status).toBe(404);
    const audit = await rows<{ action: string; safe_summary: string }>(
      "select action, safe_summary from audit_records where entity_id = $1 order by created_at",
      [link.id]
    );
    expect(audit.map(({ action }) => action)).toEqual([
      "guest_link.created",
      "guest_link.revoked",
      "guest_link.removed"
    ]);
    const text = JSON.stringify(audit);
    expect(text).toContain("Audit link");
    expect(text).not.toContain(link.secret);
    expect(text).not.toContain(hashGuestSecret(link.secret));
  });

  it("removes an expired link", async () => {
    const link = await create();
    await expire(link.id);
    expect(await inList(link.id)).toMatchObject({ status: "expired" });
    expect((await remove(link.id)).status).toBe(200);
  });

  it("can't change a link's choices or secret even in the database role", async () => {
    const link = await create();
    for (const change of [
      "include_costs = true",
      "token_hash = repeat('a', 64)",
      "expires_at = now()"
    ]) {
      const client = await database.pool.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('mboard.owner_id', $1, true)", [A.userId]);
        await expect(
          client.query(`update guest_links set ${change} where id = $1`, [link.id])
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.query("rollback");
        client.release();
      }
    }
  });
});

describe("opening a link", () => {
  it("moves the secret into a cookie, redirects and counts one view", async () => {
    const link = await create();
    const response = await open(link.secret);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/share");
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(
      new RegExp(
        `^mboard_share=${link.secret}; Path=/share; Max-Age=(\\d+); HttpOnly; SameSite=Lax`
      )
    );
    expect(cookie.includes("Secure")).toBe(origin.startsWith("https://"));
    const maxAge = Number(/Max-Age=(\d+)/.exec(cookie)?.[1]);
    expect(maxAge).toBeGreaterThan(7 * 86_400 - 60);
    expect(maxAge).toBeLessThanOrEqual(7 * 86_400);
    expect(await inList(link.id)).toMatchObject({ viewCount: 1 });

    // The page records that it was used but doesn't count another view.
    const before = (await inList(link.id))?.lastViewedAt as string;
    await new Promise((done) => setTimeout(done, 5));
    await pageOf(link.secret);
    const after = await inList(link.id);
    expect(after?.viewCount).toBe(1);
    expect(Date.parse(after?.lastViewedAt as string)).toBeGreaterThan(Date.parse(before));
    await open(link.secret);
    expect(await inList(link.id)).toMatchObject({ viewCount: 2 });
  });

  it("doesn't count HEAD as a view", async () => {
    const link = await create();
    const response = await secretRoute.HEAD(new Request(`${origin}/share/x`, { method: "HEAD" }), {
      params: Promise.resolve({ secret: link.secret })
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await inList(link.id)).toMatchObject({ viewCount: 0 });
  });

  it("answers every link that doesn't open with the identical neutral page", async () => {
    const revoked = await create();
    await revoke(revoked.id);
    const expired = await create();
    await expire(expired.id);
    const archived = await create({ vehicleId: otherCar.vehicleId });
    await rows("update vehicles set archived_at = now() where id = $1", [otherCar.vehicleId]);
    try {
      expect(await inList(archived.id)).toMatchObject({ status: "paused" });
      const bodies = new Set<string>();
      for (const secret of [
        revoked.secret,
        expired.secret,
        archived.secret,
        "A".repeat(43),
        "short",
        "files"
      ]) {
        const response = await open(secret);
        expect(response.status).toBe(404);
        expect(response.headers.get("set-cookie")).toBeNull();
        bodies.add(JSON.stringify([...response.headers.entries()]) + (await response.text()));
        expect(await page(secret)).toBeNull();
        expect((await file(secret, "photo", otherCar.galleryPhotoId)).status).toBe(404);
        guestLookupLimiter.clear();
      }
      expect(bodies.size).toBe(1);
      expect([...bodies][0]).toContain(GUEST_NEUTRAL_MESSAGE.replace("'", "&#39;"));
    } finally {
      await rows("update vehicles set archived_at = null where id = $1", [otherCar.vehicleId]);
    }
    // A link is only paused while its vehicle is archived.
    expect((await open(archived.secret)).status).toBe(303);
    expect(await page(null)).toBeNull();
  });

  it("stops working with the next request after it's revoked or expires", async () => {
    for (const end of [(id: string) => revoke(id), expire]) {
      const link = await create({ include: EVERYTHING, albumIds: [albumId] });
      await pageOf(link.secret);
      expect((await file(link.secret, "photo", car.galleryPhotoId)).status).toBe(200);
      await end(link.id);
      expect(await page(link.secret)).toBeNull();
      expect((await file(link.secret, "photo", car.galleryPhotoId)).status).toBe(404);
    }
  });

  it("sets the privacy headers on every response", async () => {
    const link = await create();
    for (const response of [
      await open(link.secret),
      await open("wrong"),
      await file(link.secret, "image", car.attachmentIds[5] ?? ""),
      await file(link.secret, "document", randomUUID())
    ]) {
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    }
  });

  it("refuses a client after 20 failed lookups in a minute", async () => {
    const link = await create();
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    for (let attempt = 0; attempt < GUEST_FAILED_LOOKUP_MAX; attempt += 1)
      expect((await open(`wrong-${attempt}`)).status).toBe(404);
    const blocked = await open("wrong-again");
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toContain(GUEST_NEUTRAL_MESSAGE.replace("'", "&#39;"));
    expect((await open(link.secret)).status).toBe(429);
    expect((await file(link.secret, "image", car.attachmentIds[5] ?? "")).status).toBe(429);
    expect(await page(link.secret)).toBeNull();
    expect(await inList(link.id)).toMatchObject({ viewCount: 0 });
    vi.setSystemTime(start + GUEST_FAILED_LOOKUP_WINDOW_MS);
    expect((await open(link.secret)).status).toBe(303);
  });

  it("doesn't count valid links or a missing cookie as failures", async () => {
    const link = await create();
    for (let attempt = 0; attempt < GUEST_FAILED_LOOKUP_MAX + 5; attempt += 1) {
      await file(link.secret, "image", randomUUID());
      await file(null, "image", randomUUID());
    }
    expect((await open(link.secret)).status).toBe(303);
  });
});

describe("what the guest page shows", () => {
  /** What belongs to a choice: in the HTML only when the choice is on. */
  const MARKERS: Array<[keyof GuestScope, string[]]> = [
    ["vin", [VIN]],
    [
      "history",
      [
        "Alpha oil change",
        "Alpha notes, with a comma",
        "Alpha earlier job",
        "Previous owners · 1 known job"
      ]
    ],
    ["maintenance", ["Alpha open issue", "Alpha issue description", "guest-service"]],
    ["modifications", ["Alpha exhaust"]],
    ["wheelsTires", ["Alpha wheels"]],
    ["factory", ["0S1N"]]
  ];
  /** Never, whatever the link includes. */
  const NEVER = [
    VEHICLE_PRICE,
    ...HIDDEN_AMOUNTS,
    "GST 123",
    "Alpha station",
    "Alpha task",
    "Bravo",
    "Charlie",
    "Foreign",
    "Synthetic Guest Owner",
    "HYPERLINK"
  ];

  function expectNever(html: string) {
    for (const marker of [...NEVER, A.email, A.userId]) expect(html).not.toContain(marker);
  }

  it("always shows the car summary, and nothing else unless it's included", async () => {
    const link = await create({ include: NOTHING });
    const html = await pageOf(link.secret);
    for (const marker of [
      "Synthetic Alpha",
      "Alpha paint",
      "61,000 km",
      "Alpha tires",
      "Shared read-only"
    ])
      expect(html).toContain(marker);
    expect(html).toContain(`/share/files/image/${car.attachmentIds[5]}`);
    for (const [, markers] of MARKERS)
      for (const marker of markers) expect(html).not.toContain(marker);
    expect(html).not.toContain("€");
    expect(html).not.toContain("/share/files/document/");
    expect(html).not.toContain("/share/files/photo/");
    expectNever(html);
  });

  for (const [key, markers] of MARKERS)
    it(`shows ${key} only when it's included`, async () => {
      const only = await create({ include: { ...NOTHING, [key]: true } });
      const html = await pageOf(only.secret);
      for (const marker of markers) expect(html).toContain(marker);
      for (const [other, otherMarkers] of MARKERS)
        if (other !== key) for (const marker of otherMarkers) expect(html).not.toContain(marker);
      expect(html).not.toContain("€");
      expectNever(html);
      const except = await create({ include: { ...EVERYTHING, [key]: false } });
      const rest = await pageOf(except.secret);
      for (const marker of markers) expect(rest).not.toContain(marker);
      expectNever(rest);
    });

  it("shows costs only when they're included, without the hidden categories", async () => {
    const without = await pageOf((await create()).secret);
    expect(without).not.toContain("€");
    expect(without).not.toContain("Spent on the car");
    expect(without).not.toContain("1 May 2024");
    const link = await create({ include: { ...DEFAULT_GUEST_SCOPE, costs: true } });
    const html = await pageOf(link.secret);
    expect(html).toContain("Spent on the car");
    expect(html).toContain("Since 1 May 2024");
    // The event's own 120.50 without the insurance expense linked to it.
    expect(html).toContain("€120.50");
    expect(html).toContain("€800.00");
    expect(html).toContain("≈€1,000.00");
    expect(html).toContain("≈€1,920.50");
    expect(html).toContain("1 amount unknown, not included");
    expect(html).toContain("Purchase, fuel, insurance and taxes aren&#x27;t included.");
    expect(html).not.toContain("€0");
    expectNever(html);
  });

  it("shows documents only when they're included and of records it shows", async () => {
    const [event, expenseOnly, actionItem, tires, modification] = car.attachmentIds;
    const without = await pageOf((await create()).secret);
    expect(without).not.toContain("/share/files/document/");
    const link = await create({ include: { ...DEFAULT_GUEST_SCOPE, documents: true } });
    const html = await pageOf(link.secret);
    for (const id of [event, tires, modification, buildSheetId])
      expect(html).toContain(`/share/files/document/${id}`);
    for (const id of [expenseOnly, actionItem]) expect(html).not.toContain(id);
    expectNever(html);
  });

  it("shows the chosen albums, and places only when they're included", async () => {
    const view = async (include: GuestScope, albumIds: string[]) => {
      const link = await create({ include, albumIds });
      const html = await pageOf(link.secret);
      expectNever(html);
      const resolved = await services.guestViews.resolve(hashGuestSecret(link.secret));
      if (!resolved) throw new Error("The link did not resolve.");
      return { html, model: JSON.stringify(await services.guestViews.view(resolved)) };
    };
    const none = await view(EVERYTHING, []);
    expect(none.html).not.toContain("Alpha album");
    expect(none.model).not.toContain("Alpha caption");
    const album = await view(DEFAULT_GUEST_SCOPE, [albumId]);
    expect(album.html).toContain("Alpha album");
    expect(album.html).toContain(`/share/files/photo/${car.galleryPhotoId}?size=thumb`);
    expect(album.model).toContain("Alpha caption");
    expect(album.model).not.toContain("Tartu");
    const places = await view({ ...DEFAULT_GUEST_SCOPE, photoPlaces: true }, [albumId]);
    expect(places.model).toContain("Tartu, Estonia");
  });

  it("loads nothing from anywhere else", async () => {
    const link = await create({ include: EVERYTHING, albumIds: [albumId] });
    const html = await pageOf(link.secret);
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//);
    expect(html).not.toContain("/api/");
  });
});

describe("guest files", () => {
  it("serves the car's image, a shared album's photo and included documents", async () => {
    const link = await create({ include: EVERYTHING, albumIds: [albumId] });
    const image = await file(link.secret, "image", car.attachmentIds[5] ?? "");
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");
    expect(image.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(await image.text()).toBe("Alpha file Vehicle image.webp");
    const thumb = await file(link.secret, "photo", car.galleryPhotoId, "?size=thumb");
    expect([...new Uint8Array(await thumb.arrayBuffer())]).toEqual([1, 2, 3]);
    const full = await file(link.secret, "photo", car.galleryPhotoId, "?size=full");
    expect(await full.text()).toBe("Alpha gallery photo");
    const invoice = await file(link.secret, "document", car.attachmentIds[0] ?? "");
    expect(invoice.status).toBe(200);
    expect(invoice.headers.get("content-type")).toBe("application/pdf");
    expect(invoice.headers.get("content-disposition")).toMatch(/^attachment;/);
    const sheet = await file(link.secret, "document", buildSheetId);
    expect(sheet.headers.get("content-disposition")).toMatch(
      /^attachment; filename="Build _sheet_\.pdf"/
    );
  });

  it("serves nothing a link doesn't include", async () => {
    const [event, expenseOnly, actionItem, tires, modification, vehicleImage] =
      car.attachmentIds as [string, string, string, string, string, string];
    const all = await create({ include: EVERYTHING });
    const nothing = await create({ include: NOTHING });
    const withoutDocuments = await create({ include: { ...EVERYTHING, documents: false } });
    const blocked: Array<[string | null, string, string]> = [
      // Not in an album of the link.
      [all.secret, "photo", car.galleryPhotoId],
      // Attached only to an expense or an action item.
      [all.secret, "document", expenseOnly],
      [all.secret, "document", actionItem],
      // The vehicle image is not a document, nor a document the vehicle image.
      [all.secret, "document", vehicleImage],
      [all.secret, "image", event],
      ...[event, tires, modification, buildSheetId].flatMap(
        (id): Array<[string, string, string]> => [
          [withoutDocuments.secret, "document", id],
          [nothing.secret, "document", id]
        ]
      ),
      // Another vehicle's, another owner's, unknown and malformed.
      [all.secret, "image", otherCar.attachmentIds[5] ?? ""],
      [all.secret, "document", otherCar.attachmentIds[0] ?? ""],
      [all.secret, "photo", otherCar.galleryPhotoId],
      [all.secret, "image", foreign.attachmentIds[5] ?? ""],
      [all.secret, "photo", foreign.galleryPhotoId],
      [all.secret, "image", randomUUID()],
      [all.secret, "image", "../../etc/passwd"],
      [all.secret, "attachment", event],
      [null, "image", vehicleImage]
    ];
    const bodies = new Set<string>();
    for (const [secret, kind, id] of blocked) {
      const response = await file(secret, kind, id);
      expect(response.status, `${kind} ${id}`).toBe(404);
      bodies.add(await response.text());
    }
    expect(bodies.size).toBe(1);
  });

  it("blocks a document when its record's section isn't included", async () => {
    const [event, , , tires, modification] = car.attachmentIds as [
      string,
      string,
      string,
      string,
      string
    ];
    for (const [key, id] of [
      ["history", event],
      ["wheelsTires", tires],
      ["modifications", modification],
      ["factory", buildSheetId]
    ] as const) {
      const link = await create({ include: { ...EVERYTHING, [key]: false } });
      expect((await file(link.secret, "document", id)).status, key).toBe(404);
      const only = await create({ include: { ...NOTHING, documents: true, [key]: true } });
      expect((await file(only.secret, "document", id)).status, key).toBe(200);
    }
  });
});

describe("the database", () => {
  const signature = "public.resolve_guest_link(text)";

  it("lets only the web role run resolve_guest_link", async () => {
    await expect(
      worker.pool.query("select * from public.resolve_guest_link('x')")
    ).rejects.toMatchObject({ code: "42501" });
    const [granted] = await rows<{ public: boolean; worker: boolean; web: boolean }>(
      `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = $1::regprocedure and a.grantee = 0) as public,
              has_function_privilege('mboard_test_worker', $1, 'EXECUTE') as worker,
              has_function_privilege('mboard_test_app', $1, 'EXECUTE') as web`,
      [signature]
    );
    expect(granted).toEqual({ public: false, worker: false, web: true });
    for (const table of ["guest_links", "guest_link_albums"])
      await expect(worker.pool.query(`select * from ${table}`)).rejects.toMatchObject({
        code: "42501"
      });
  });

  it("finds only working links and leaves the caller's owner context as it was", async () => {
    const link = await create();
    const hash = hashGuestSecret(link.secret);
    const client = await database.pool.connect();
    const resolve = async (value: string) =>
      (await client.query("select * from public.resolve_guest_link($1)", [value])).rows;
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [B.userId]);
      expect(await resolve(hash)).toMatchObject([
        { link_id: link.id, owner_id: A.userId, vehicle_id: car.vehicleId, include_costs: false }
      ]);
      const context = await client.query("select current_setting('mboard.owner_id') as owner");
      expect(context.rows[0]).toEqual({ owner: B.userId });
      expect(await resolve(link.secret)).toEqual([]);
      expect(await resolve("0".repeat(64))).toEqual([]);
      // The tables themselves stay closed to another owner.
      expect(
        (await client.query("select 1 from guest_links where id = $1", [link.id])).rows
      ).toEqual([]);
      await client.query("commit");
      await expire(link.id);
      expect(await resolve(hash)).toEqual([]);
    } finally {
      client.release();
    }
  });

  it("removes a link's albums with the album, not the link", async () => {
    const [album] = await rows<{ id: string }>(
      "insert into gallery_albums (owner_id, vehicle_id, name) values ($1, $2, 'Short-lived') returning id",
      [A.userId, car.vehicleId]
    );
    if (!album) throw new Error("The album was not created.");
    const link = await create({ albumIds: [album.id] });
    expect(await inList(link.id)).toMatchObject({ albumCount: 1 });
    const response = await albumRoute.DELETE(linkRequest("DELETE"), {
      params: Promise.resolve({ vehicleId: car.vehicleId, albumId: album.id })
    });
    expect(response.status).toBe(200);
    expect(await inList(link.id)).toMatchObject({ albumCount: 0, status: "active" });
    expect(await page(link.secret)).not.toBeNull();
  });
});
