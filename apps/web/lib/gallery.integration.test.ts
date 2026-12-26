import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GalleryRepository,
  GarageRepository,
  createDatabase,
  readDatabaseEnvironment,
  users
} from "@mboard/db";
import {
  GALLERY_QUOTA_BYTES,
  GalleryService,
  compareGalleryPhotos,
  type ApplicationPrincipal,
  type VehicleWrite
} from "@mboard/domain";
import { LocalFileStorage } from "@mboard/integrations";
import { SharpGalleryProcessor } from "@mboard/integrations/gallery";
import {
  SYNTHETIC_EXIF_MARKER,
  imageMetadataPresence,
  imageSize,
  syntheticHeicHeader,
  syntheticJpegWithExifDates,
  syntheticPdf,
  syntheticPng,
  syntheticWebp
} from "@mboard/integrations/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getServerEnvironment } from "@/lib/server/env";

/*
 * Milestone 10b through the real routes: the session is mocked, the gallery service is real and
 * uses the guarded mboard_test database and a temporary storage directory. Every image is
 * generated in code (synthetic EXIF dates, a synthetic GPS block, a synthetic HEIC header).
 */

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test") throw new Error("Gallery integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Gallery integration requires the guarded mboard_test database.");
const configuredWorkerUrl = process.env.DATABASE_WORKER_URL;
if (!configuredWorkerUrl) throw new Error("Gallery integration requires DATABASE_WORKER_URL.");
const workerUrl = new URL(configuredWorkerUrl);
if (workerUrl.username !== "mboard_test_worker" || workerUrl.pathname !== "/mboard_test")
  throw new Error("Gallery integration requires the dedicated test worker role and database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl.toString());
const garage = new GarageRepository(runtime.db);
const repository = new GalleryRepository(runtime.db);

const live = vi.hoisted(() => ({
  gallery: null as unknown as Record<string, (...args: unknown[]) => unknown>
}));
const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));

vi.mock("@/lib/server/session", () => session);
vi.mock("@/lib/server/services", () => ({
  galleryService: new Proxy(
    {},
    {
      get: (_, property: string) => {
        const value = live.gallery[property];
        return typeof value === "function" ? value.bind(live.gallery) : value;
      }
    }
  )
}));

const galleryRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/route");
const photosRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/photos/route");
const deleteRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/photos/delete/route");
const photoRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/photos/[photoId]/route");
const contentRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/gallery/photos/[photoId]/content/route");
const albumsRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/albums/route");
const albumRoute = await import("@/app/api/v1/vehicles/[vehicleId]/gallery/albums/[albumId]/route");
const albumPhotosRoute =
  await import("@/app/api/v1/vehicles/[vehicleId]/gallery/albums/[albumId]/photos/route");

const ownerA = randomUUID();
const ownerB = randomUUID();
const ownerQuota = randomUUID();
const principal = (userId: string): ApplicationPrincipal => ({
  userId,
  role: "member",
  email: `${userId}@example.invalid`
});
const A = principal(ownerA);
const B = principal(ownerB);
const Q = principal(ownerQuota);

const vehicleWrite = (model: string): VehicleWrite => ({
  registrationNumber: null,
  vin: null,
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

const NOW = new Date("2026-12-07T12:00:00Z");
let storageRoot = "";
let storage: LocalFileStorage;
let gallery: GalleryService;
let vehicleA = "";
let vehicleA2 = "";
let vehicleB = "";
let vehicleQ = "";

// The mutation guard accepts only the configured application origin (APP_BASE_URL).
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;
const base = (vehicleId: string) => `${origin}/api/v1/vehicles/${vehicleId}/gallery`;
const ctx = (vehicleId: string) => ({ params: Promise.resolve({ vehicleId }) });
const photoCtx = (vehicleId: string, photoId: string) => ({
  params: Promise.resolve({ vehicleId, photoId })
});
const albumCtx = (vehicleId: string, albumId: string) => ({
  params: Promise.resolve({ vehicleId, albumId })
});

function json(method: string, url: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function uploadRequest(
  vehicleId: string,
  bytes: Uint8Array,
  options: { albumId?: string; name?: string; type?: string } = {}
): Request {
  const form = new FormData();
  form.set(
    "file",
    new Blob([new Uint8Array(bytes)], { type: options.type ?? "image/jpeg" }),
    options.name ?? "IMG_0001.jpg"
  );
  if (options.albumId) form.set("albumId", options.albumId);
  return new Request(`${base(vehicleId)}/photos`, {
    method: "POST",
    headers: { origin },
    body: form
  });
}

async function body<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

type PhotoData = {
  id: string;
  caption: string | null;
  takenLocal: string | null;
  place: { name: string; countryCode: string } | null;
  createdAt: string;
  date: { kind: "taken" | "added"; date: string };
  width: number;
  height: number;
  thumbnailWidth: number;
  thumbnailHeight: number;
  albumIds: string[];
  thumbnailUrl: string;
  fullUrl: string;
  downloadUrl: string;
};
type AlbumData = {
  id: string;
  name: string;
  photoCount: number;
  coverPhotoId: string | null;
  cover: { photoId: string; thumbnailUrl: string; width: number; height: number } | null;
};
type GalleryData = {
  usage: { usedBytes: number; quotaBytes: number };
  albums: AlbumData[];
  photoCount: number;
  photos: PhotoData[];
  nextCursor: string | null;
};

async function upload(
  owner: ApplicationPrincipal,
  vehicleId: string,
  bytes: Uint8Array,
  albumId?: string
): Promise<PhotoData> {
  session.currentPrincipal.mockResolvedValue(owner);
  const response = await photosRoute.POST(
    uploadRequest(vehicleId, bytes, albumId ? { albumId } : {}),
    ctx(vehicleId)
  );
  expect(response.status).toBe(201);
  return (await body<{ data: PhotoData }>(response)).data;
}

async function overview(owner: ApplicationPrincipal, vehicleId: string): Promise<GalleryData> {
  session.currentPrincipal.mockResolvedValue(owner);
  const response = await galleryRoute.GET(json("GET", base(vehicleId)), ctx(vehicleId));
  expect(response.status).toBe(200);
  return (await body<{ data: GalleryData }>(response)).data;
}

async function createAlbum(vehicleId: string, name: string): Promise<AlbumData> {
  const response = await albumsRoute.POST(
    json("POST", `${base(vehicleId)}/albums`, { name }),
    ctx(vehicleId)
  );
  expect(response.status).toBe(201);
  return (await body<{ data: AlbumData }>(response)).data;
}

async function albumOf(vehicleId: string, albumId: string): Promise<AlbumData> {
  const albums = (await overview(A, vehicleId)).albums;
  const album = albums.find((entry) => entry.id === albumId);
  if (!album) throw new Error("Album missing.");
  return album;
}

async function storedFiles(): Promise<string[]> {
  const walk = async (directory: string): Promise<string[]> => {
    const files: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true }))
      if (entry.isDirectory()) files.push(...(await walk(join(directory, entry.name))));
      else files.push(join(directory, entry.name));
    return files;
  };
  return walk(storageRoot);
}

async function storageKeys(photoId: string): Promise<[string, string]> {
  const row = await administrative.pool.query<{
    storage_key: string;
    thumbnail_storage_key: string;
  }>("select storage_key, thumbnail_storage_key from gallery_photos where id = $1", [photoId]);
  const found = row.rows[0];
  if (!found) throw new Error("Gallery row missing.");
  return [found.storage_key, found.thumbnail_storage_key];
}

async function contentBytes(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer());
}

function newService(quotaBytes: number): GalleryService {
  return new GalleryService(
    garage,
    repository,
    storage,
    new SharpGalleryProcessor({ now: () => NOW }),
    { quotaBytes, log: vi.fn() }
  );
}

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "mboard-gallery-integration-"));
  storage = new LocalFileStorage(storageRoot);
  gallery = newService(GALLERY_QUOTA_BYTES);
  live.gallery = gallery as unknown as Record<string, (...args: unknown[]) => unknown>;
  await administrative.db.insert(users).values(
    [ownerA, ownerB, ownerQuota].map((id, index) => ({
      id,
      email: `gallery-${index}-${id.slice(0, 8)}@example.invalid`,
      name: `Synthetic Gallery Owner ${index}`,
      emailVerified: true,
      applicationAccessEnabled: true
    }))
  );
  vehicleA = (await garage.create(ownerA, vehicleWrite("Synthetic A"))).id;
  vehicleA2 = (await garage.create(ownerA, vehicleWrite("Synthetic A2"))).id;
  vehicleB = (await garage.create(ownerB, vehicleWrite("Synthetic B"))).id;
  vehicleQ = (await garage.create(ownerQuota, vehicleWrite("Synthetic Q"))).id;
});

beforeEach(() => {
  live.gallery = gallery as unknown as Record<string, (...args: unknown[]) => unknown>;
  session.currentPrincipal.mockResolvedValue(A);
});

afterAll(async () => {
  const owners = [[ownerA, ownerB, ownerQuota]];
  await administrative.pool.query(
    "update gallery_albums set cover_photo_id = null where owner_id = any($1::uuid[])",
    owners
  );
  for (const table of ["gallery_album_photos", "gallery_albums", "gallery_photos", "audit_records"])
    await administrative.pool.query(
      `delete from ${table} where owner_id = any($1::uuid[])`,
      owners
    );
  await administrative.pool.query(
    "delete from selected_vehicle_preferences where owner_id = any($1::uuid[])",
    owners
  );
  await administrative.pool.query("delete from vehicles where owner_id = any($1::uuid[])", owners);
  await administrative.pool.query("delete from users where id = any($1::uuid[])", owners);
  await rm(storageRoot, { recursive: true, force: true });
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

describe("migration 0017 at the database boundary", () => {
  const tables = ["gallery_photos", "gallery_albums", "gallery_album_photos"];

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
    expect(byTable("gallery_photos")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    expect(byTable("gallery_albums")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    expect(byTable("gallery_album_photos")).toEqual(["DELETE", "INSERT", "SELECT"]);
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

  it("hides rows without an owner context and refuses rows forged for another owner", async () => {
    await upload(A, vehicleA, await syntheticPng(32, 24));
    for (const name of tables)
      await expect(runtime.pool.query(`select * from ${name}`)).resolves.toMatchObject({
        rowCount: 0
      });
    const client = await runtime.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerB]);
      await expect(client.query("select * from gallery_photos")).resolves.toMatchObject({
        rowCount: 0
      });
      await expect(
        client.query(
          "insert into gallery_albums (owner_id, vehicle_id, name) values ($1, $2, 'Forged')",
          [ownerA, vehicleA]
        )
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  it("enforces constraints: names, captions, keys, cross-vehicle links and the cover", async () => {
    const photo = await upload(A, vehicleA, await syntheticPng(40, 30));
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
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', $1, true)", [ownerA]);
      const album = randomUUID();
      const otherVehicleAlbum = randomUUID();
      await client.query(
        "insert into gallery_albums (id, owner_id, vehicle_id, name) values ($1, $2, $3, 'Track day'), ($4, $2, $5, 'Elsewhere')",
        [album, ownerA, vehicleA, otherVehicleAlbum, vehicleA2]
      );
      const insertAlbum = (name: string) =>
        attempt("insert into gallery_albums (owner_id, vehicle_id, name) values ($1, $2, $3)", [
          ownerA,
          vehicleA,
          name
        ]);
      expect(await insertAlbum("TRACK DAY")).toBe("gallery_albums_owner_vehicle_name_unique");
      expect(await insertAlbum(" Padded")).toBe("gallery_albums_name_valid");
      expect(await insertAlbum("x".repeat(61))).toBe("gallery_albums_name_valid");
      expect(await insertAlbum("Line\nbreak")).toBe("gallery_albums_name_valid");
      expect(
        await attempt("update gallery_photos set caption = $1 where id = $2", [" x", photo.id])
      ).toBe("gallery_photos_caption_valid");
      expect(
        await attempt("update gallery_photos set caption = $1 where id = $2", [
          "x".repeat(201),
          photo.id
        ])
      ).toBe("gallery_photos_caption_valid");
      expect(
        await attempt(
          "update gallery_photos set taken_local = '1989-12-31 23:59:59' where id = $1",
          [photo.id]
        )
      ).toBe("gallery_photos_taken_local_plausible");
      // A link to an album of another vehicle fails the composite FK.
      expect(
        await attempt(
          "insert into gallery_album_photos (owner_id, vehicle_id, album_id, photo_id) values ($1, $2, $3, $4)",
          [ownerA, vehicleA, otherVehicleAlbum, photo.id]
        )
      ).toBe("gallery_album_photos_album_fk");
      // The cover must be a photo linked to the album.
      expect(
        await attempt("update gallery_albums set cover_photo_id = $1 where id = $2", [
          photo.id,
          album
        ])
      ).toBe("gallery_albums_cover_in_album_fk");
      await client.query(
        "insert into gallery_album_photos (owner_id, vehicle_id, album_id, photo_id) values ($1, $2, $3, $4)",
        [ownerA, vehicleA, album, photo.id]
      );
      expect(
        await attempt("update gallery_albums set cover_photo_id = $1 where id = $2", [
          photo.id,
          album
        ])
      ).toBeNull();
      await client.query("update gallery_albums set cover_photo_id = $1 where id = $2", [
        photo.id,
        album
      ]);
      // Removing the cover's link without clearing the cover first is refused.
      expect(await attempt("delete from gallery_album_photos where album_id = $1", [album])).toBe(
        "gallery_albums_cover_in_album_fk"
      );
      // Deleting the album itself cascades its links even with a cover set.
      expect(await attempt("delete from gallery_albums where id = $1", [album])).toBeNull();
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
});

describe("gallery routes without a session", () => {
  it("answer 401 before any work", async () => {
    session.currentPrincipal.mockResolvedValue(null);
    const spies = [
      "overview",
      "photos",
      "upload",
      "updateCaption",
      "deletePhotos",
      "open",
      "createAlbum",
      "updateAlbum",
      "deleteAlbum",
      "addToAlbum",
      "removeFromAlbum"
    ].map((name) =>
      vi.spyOn(gallery as unknown as Record<string, (...args: unknown[]) => unknown>, name)
    );
    const id = randomUUID();
    const responses = await Promise.all([
      galleryRoute.GET(json("GET", base(vehicleA)), ctx(vehicleA)),
      photosRoute.GET(json("GET", `${base(vehicleA)}/photos`), ctx(vehicleA)),
      photosRoute.POST(uploadRequest(vehicleA, await syntheticPng(8, 8)), ctx(vehicleA)),
      deleteRoute.POST(
        json("POST", `${base(vehicleA)}/photos/delete`, { photoIds: [id] }),
        ctx(vehicleA)
      ),
      photoRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/photos/${id}`, { caption: "x" }),
        photoCtx(vehicleA, id)
      ),
      photoRoute.DELETE(json("DELETE", `${base(vehicleA)}/photos/${id}`), photoCtx(vehicleA, id)),
      contentRoute.GET(
        json("GET", `${base(vehicleA)}/photos/${id}/content?size=thumb`),
        photoCtx(vehicleA, id)
      ),
      albumsRoute.POST(json("POST", `${base(vehicleA)}/albums`, { name: "x" }), ctx(vehicleA)),
      albumRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/albums/${id}`, { name: "x" }),
        albumCtx(vehicleA, id)
      ),
      albumRoute.DELETE(json("DELETE", `${base(vehicleA)}/albums/${id}`), albumCtx(vehicleA, id)),
      albumPhotosRoute.POST(
        json("POST", `${base(vehicleA)}/albums/${id}/photos`, { photoIds: [id] }),
        albumCtx(vehicleA, id)
      ),
      albumPhotosRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/albums/${id}/photos`, { photoIds: [id] }),
        albumCtx(vehicleA, id)
      )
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

describe("uploads and processing", () => {
  it("stores a JPEG as metadata-free WebP with a thumbnail and keeps only the capture date", async () => {
    const jpeg = await syntheticJpegWithExifDates({
      dateTimeOriginal: "2025:07:12 14:03:22",
      dateTimeDigitized: "2025:07:13 09:00:00",
      dateTime: "2026:01:01 08:00:00",
      gps: true,
      width: 1200,
      height: 900
    });
    expect(await imageMetadataPresence(jpeg)).toMatchObject({ exif: true });
    const before = (await storedFiles()).length;
    const photo = await upload(A, vehicleA, jpeg);
    expect(photo).toMatchObject({
      takenLocal: "2025-07-12T14:03:22",
      date: { kind: "taken", date: "2025-07-12" },
      width: 1200,
      height: 900,
      thumbnailWidth: 480,
      thumbnailHeight: 360,
      caption: null,
      albumIds: []
    });
    expect(Object.keys(photo)).not.toContain("storageKey");
    expect(JSON.stringify(photo)).not.toMatch(/sha256|storage|GPS|59\/1/i);
    expect((await storedFiles()).length).toBe(before + 2);
    const row = await administrative.pool.query<{ taken_local: string }>(
      "select taken_local::text from gallery_photos where id = $1",
      [photo.id]
    );
    expect(row.rows[0]?.taken_local).toBe("2025-07-12 14:03:22");

    for (const size of ["full", "thumb"] as const) {
      const response = await contentRoute.GET(
        json("GET", `${base(vehicleA)}/photos/${photo.id}/content?size=${size}`),
        photoCtx(vehicleA, photo.id)
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/webp");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toContain("sandbox");
      expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(response.headers.get("content-disposition")).toMatch(/^inline; /);
      const bytes = await contentBytes(response);
      expect(await imageMetadataPresence(bytes)).toEqual({
        format: "webp",
        exif: false,
        xmp: false,
        icc: false,
        iptc: false
      });
      expect(Buffer.from(bytes).includes(SYNTHETIC_EXIF_MARKER)).toBe(false);
      const dimensions = await imageSize(bytes);
      expect(dimensions).toMatchObject(
        size === "full" ? { width: 1200, height: 900 } : { width: 480, height: 360 }
      );
    }
    // The files on disk are the processed outputs too (never the original upload).
    for (const key of await storageKeys(photo.id)) {
      const file = (await storedFiles()).find((path) => path.endsWith(key));
      if (!file) throw new Error("Stored file missing.");
      const bytes = new Uint8Array(await readFile(file));
      expect((await imageMetadataPresence(bytes)).exif).toBe(false);
      expect(Buffer.from(bytes).includes(SYNTHETIC_EXIF_MARKER)).toBe(false);
    }
    const download = await contentRoute.GET(
      json("GET", `${base(vehicleA)}/photos/${photo.id}/content?size=full&download=1`),
      photoCtx(vehicleA, photo.id)
    );
    expect(download.headers.get("content-disposition")).toBe(
      `attachment; filename="MBoard photo 2025-07-12.webp"; filename*=UTF-8''MBoard%20photo%202025-07-12.webp`
    );
    // The download is the full image (read to the end so the file handle closes).
    expect(await imageSize(await contentBytes(download))).toMatchObject({
      width: 1200,
      height: 900
    });
    const badSize = await contentRoute.GET(
      json("GET", `${base(vehicleA)}/photos/${photo.id}/content?size=huge`),
      photoCtx(vehicleA, photo.id)
    );
    expect(badSize.status).toBe(400);
  });

  it("caps PNGs at 2560 px, never upscales a WebP and dates them by when they were added", async () => {
    const wide = await upload(A, vehicleA, await syntheticPng(3000, 1000));
    expect(wide).toMatchObject({
      takenLocal: null,
      width: 2560,
      height: 853,
      thumbnailWidth: 480,
      thumbnailHeight: 160,
      date: { kind: "added" }
    });
    const small = await upload(A, vehicleA, await syntheticWebp(200, 100));
    expect(small).toMatchObject({
      width: 200,
      height: 100,
      thumbnailWidth: 200,
      thumbnailHeight: 100
    });
    const download = await contentRoute.GET(
      json("GET", `${base(vehicleA)}/photos/${small.id}/content?size=full&download=1`),
      photoCtx(vehicleA, small.id)
    );
    expect(download.headers.get("content-disposition")).toContain(
      `MBoard photo ${small.date.date}.webp`
    );
    expect(await imageSize(await contentBytes(download))).toMatchObject({
      width: 200,
      height: 100
    });
  });

  it("ignores implausible capture dates and the file's modification time", async () => {
    const future = await upload(
      A,
      vehicleA,
      await syntheticJpegWithExifDates({ dateTimeOriginal: "2027:06:01 10:00:00" })
    );
    expect(future.takenLocal).toBeNull();
    const old = await upload(
      A,
      vehicleA,
      await syntheticJpegWithExifDates({
        dateTimeOriginal: "1985:01:01 10:00:00",
        dateTimeDigitized: "2024:05:06 07:08:09"
      })
    );
    expect(old.takenLocal).toBe("2024-05-06T07:08:09");
    const modifiedOnly = await upload(
      A,
      vehicleA,
      await syntheticJpegWithExifDates({ dateTime: "2024:05:06 07:08:09" })
    );
    expect(modifiedOnly.takenLocal).toBeNull();
  });

  it("refuses HEIC, PDF and other files with 415 and stores nothing", async () => {
    const before = (await storedFiles()).length;
    const heic = await photosRoute.POST(
      uploadRequest(vehicleA, syntheticHeicHeader(), { name: "IMG_0002.HEIC", type: "image/heic" }),
      ctx(vehicleA)
    );
    expect(heic.status).toBe(415);
    expect(await body(heic)).toMatchObject({
      error: {
        code: "heic_unsupported",
        message:
          "HEIC photos aren't supported. Upload from your iPhone through the browser (it converts to JPEG), or export as JPEG."
      }
    });
    // A HEIC under a JPEG name and MIME type is still detected by its ftyp brand.
    const disguised = await photosRoute.POST(
      uploadRequest(vehicleA, syntheticHeicHeader(), { name: "photo.jpg", type: "image/jpeg" }),
      ctx(vehicleA)
    );
    expect((await body<{ error: { code: string } }>(disguised)).error.code).toBe(
      "heic_unsupported"
    );
    const pdf = await photosRoute.POST(
      uploadRequest(vehicleA, syntheticPdf(), { name: "invoice.pdf", type: "application/pdf" }),
      ctx(vehicleA)
    );
    expect(pdf.status).toBe(415);
    expect((await body<{ error: { code: string } }>(pdf)).error.code).toBe("unsupported_type");
    const text = await photosRoute.POST(
      uploadRequest(vehicleA, new TextEncoder().encode("not an image")),
      ctx(vehicleA)
    );
    expect(text.status).toBe(415);
    const empty = await photosRoute.POST(uploadRequest(vehicleA, new Uint8Array(0)), ctx(vehicleA));
    expect(empty.status).toBe(400);
    expect((await storedFiles()).length).toBe(before);
  });

  it("refuses an oversize body while streaming", async () => {
    const before = (await storedFiles()).length;
    const huge = new Uint8Array(21 * 1024 * 1024);
    huge.set([0xff, 0xd8, 0xff]);
    const response = await photosRoute.POST(uploadRequest(vehicleA, huge), ctx(vehicleA));
    expect(response.status).toBe(413);
    expect((await body<{ error: { code: string } }>(response)).error.code).toBe("file_too_large");
    expect((await storedFiles()).length).toBe(before);
  });

  it("refuses an upload past the gallery quota and removes the files written for it", async () => {
    const first = await gallery.upload(Q, vehicleQ, {
      bytes: await syntheticPng(64, 48),
      albumId: null
    });
    if (!first.ok) throw new Error("Setup upload failed.");
    const used = first.value.byteSize + first.value.thumbnailByteSize;
    expect(await repository.usage(ownerQuota)).toBe(used);
    // Room for exactly one more identical photo: it fits, the next is refused.
    live.gallery = newService(used * 2) as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    expect((await upload(Q, vehicleQ, await syntheticPng(64, 48))).id).toBeTruthy();
    const files = (await storedFiles()).length;
    session.currentPrincipal.mockResolvedValue(Q);
    // The early check refuses at the quota without processing.
    const atQuota = await photosRoute.POST(
      uploadRequest(vehicleQ, await syntheticPng(64, 48)),
      ctx(vehicleQ)
    );
    expect(atQuota.status).toBe(413);
    expect(await body(atQuota)).toMatchObject({
      error: {
        code: "gallery_quota_exceeded",
        message: "Your gallery is full (500 MB). Delete photos to make room."
      }
    });
    // Just below the quota the transaction refuses after the files were written; they are removed.
    live.gallery = newService(used * 2 + 1) as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const inTransaction = await photosRoute.POST(
      uploadRequest(vehicleQ, await syntheticPng(64, 48)),
      ctx(vehicleQ)
    );
    expect(inTransaction.status).toBe(413);
    expect((await storedFiles()).length).toBe(files);
    const usage = (await overview(Q, vehicleQ)).usage;
    expect(usage.usedBytes).toBe(used * 2);
    expect(usage.quotaBytes).toBe(used * 2 + 1);
    // The records quota (attachments) is separate and unchanged.
    const attachments = await administrative.pool.query(
      "select 1 from attachments where owner_id = $1",
      [ownerQuota]
    );
    expect(attachments.rowCount).toBe(0);
  });
});

describe("albums", () => {
  it("creates, renames and validates album names case-insensitively", async () => {
    const album = await createAlbum(vehicleA, "  Summer 2025 ");
    expect(album).toMatchObject({ name: "Summer 2025", photoCount: 0, cover: null });
    const duplicate = await albumsRoute.POST(
      json("POST", `${base(vehicleA)}/albums`, { name: "SUMMER 2025" }),
      ctx(vehicleA)
    );
    expect(duplicate.status).toBe(409);
    expect(await body(duplicate)).toMatchObject({
      error: { code: "duplicate_album_name", message: "You already have an album with that name." }
    });
    // The same name on another vehicle is fine.
    await createAlbum(vehicleA2, "Summer 2025");
    for (const name of ["", "   ", "x".repeat(61), "Tab\there"]) {
      const response = await albumsRoute.POST(
        json("POST", `${base(vehicleA)}/albums`, { name }),
        ctx(vehicleA)
      );
      expect(response.status).toBe(400);
      expect((await body<{ error: { code: string } }>(response)).error.code).toBe(
        "invalid_album_name"
      );
    }
    const renamed = await albumRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/albums/${album.id}`, { name: "Summer drives" }),
      albumCtx(vehicleA, album.id)
    );
    expect(renamed.status).toBe(200);
    expect((await body<{ data: AlbumData }>(renamed)).data.name).toBe("Summer drives");
    const other = await createAlbum(vehicleA, "Winter");
    const clash = await albumRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/albums/${other.id}`, { name: "summer DRIVES" }),
      albumCtx(vehicleA, other.id)
    );
    expect(clash.status).toBe(409);
    const unknown = await albumRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/albums/${randomUUID()}`, { name: "x" }),
      albumCtx(vehicleA, randomUUID())
    );
    expect(unknown.status).toBe(404);
  });

  it("adds and removes photos idempotently, uploads into an album and resolves the cover", async () => {
    const album = await createAlbum(vehicleA, "Track day");
    const older = await upload(
      A,
      vehicleA,
      await syntheticJpegWithExifDates({ dateTimeOriginal: "2024:06:01 10:00:00" })
    );
    const newer = await upload(
      A,
      vehicleA,
      await syntheticJpegWithExifDates({ dateTimeOriginal: "2025:06:01 10:00:00" })
    );
    const add = (photoIds: string[]) =>
      albumPhotosRoute.POST(
        json("POST", `${base(vehicleA)}/albums/${album.id}/photos`, { photoIds }),
        albumCtx(vehicleA, album.id)
      );
    const first = await add([older.id, newer.id, older.id]);
    expect(first.status).toBe(200);
    expect((await body<{ data: { added: number } }>(first)).data.added).toBe(2);
    const again = await add([older.id]);
    expect(again.status).toBe(200);
    expect((await body<{ data: { added: number } }>(again)).data.added).toBe(0);
    // A photo can be in several albums.
    const second = await createAlbum(vehicleA, "Favourites");
    await albumPhotosRoute.POST(
      json("POST", `${base(vehicleA)}/albums/${second.id}/photos`, { photoIds: [older.id] }),
      albumCtx(vehicleA, second.id)
    );
    // The cover falls back to the newest photo of the album.
    let current = await albumOf(vehicleA, album.id);
    expect(current).toMatchObject({ photoCount: 2, coverPhotoId: null });
    expect(current.cover?.photoId).toBe(newer.id);
    // A chosen cover wins; a photo outside the album is refused.
    const setCover = (coverPhotoId: string | null) =>
      albumRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/albums/${album.id}`, { coverPhotoId }),
        albumCtx(vehicleA, album.id)
      );
    expect((await setCover(older.id)).status).toBe(200);
    current = await albumOf(vehicleA, album.id);
    expect(current).toMatchObject({ coverPhotoId: older.id, cover: { photoId: older.id } });
    const outsider = await upload(A, vehicleA, await syntheticPng(20, 20));
    const refused = await setCover(outsider.id);
    expect(refused.status).toBe(400);
    expect((await body<{ error: { code: string } }>(refused)).error.code).toBe("invalid_cover");
    // Removing the cover photo from the album clears the cover (fallback to the newest).
    const remove = (photoIds: string[]) =>
      albumPhotosRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/albums/${album.id}/photos`, { photoIds }),
        albumCtx(vehicleA, album.id)
      );
    const removed = await remove([older.id]);
    expect((await body<{ data: { removed: number } }>(removed)).data.removed).toBe(1);
    expect((await body<{ data: { removed: number } }>(await remove([older.id]))).data.removed).toBe(
      0
    );
    current = await albumOf(vehicleA, album.id);
    expect(current).toMatchObject({
      photoCount: 1,
      coverPhotoId: null,
      cover: { photoId: newer.id }
    });
    // The removed photo is still in the gallery and in the other album.
    const removedPhoto = await gallery.findPhoto(A, vehicleA, older.id);
    expect(removedPhoto?.albumIds).toEqual([second.id]);
    // Uploading into an album links the new photo.
    const intoAlbum = await upload(A, vehicleA, await syntheticPng(30, 20), album.id);
    expect(intoAlbum.albumIds).toEqual([album.id]);
    // An album's page lists only its photos, in gallery order.
    session.currentPrincipal.mockResolvedValue(A);
    const page = await photosRoute.GET(
      json("GET", `${base(vehicleA)}/photos?album=${album.id}`),
      ctx(vehicleA)
    );
    const ids = (await body<{ data: { photos: PhotoData[] } }>(page)).data.photos.map((p) => p.id);
    expect(ids.sort()).toEqual([newer.id, intoAlbum.id].sort());
    // Deleting the cover photo clears the cover in the same transaction.
    expect((await setCover(newer.id)).status).toBe(200);
    const deleted = await photoRoute.DELETE(
      json("DELETE", `${base(vehicleA)}/photos/${newer.id}`),
      photoCtx(vehicleA, newer.id)
    );
    expect(deleted.status).toBe(200);
    current = await albumOf(vehicleA, album.id);
    expect(current).toMatchObject({
      photoCount: 1,
      coverPhotoId: null,
      cover: { photoId: intoAlbum.id }
    });
  });

  it("deletes an album without deleting its photos or files", async () => {
    const album = await createAlbum(vehicleA, "Short-lived");
    const photo = await upload(A, vehicleA, await syntheticPng(24, 24), album.id);
    await albumRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/albums/${album.id}`, { coverPhotoId: photo.id }),
      albumCtx(vehicleA, album.id)
    );
    const files = (await storedFiles()).length;
    const response = await albumRoute.DELETE(
      json("DELETE", `${base(vehicleA)}/albums/${album.id}`),
      albumCtx(vehicleA, album.id)
    );
    expect(response.status).toBe(200);
    expect((await overview(A, vehicleA)).albums.some((entry) => entry.id === album.id)).toBe(false);
    const kept = await gallery.findPhoto(A, vehicleA, photo.id);
    expect(kept?.albumIds).toEqual([]);
    expect((await storedFiles()).length).toBe(files);
    const again = await albumRoute.DELETE(
      json("DELETE", `${base(vehicleA)}/albums/${album.id}`),
      albumCtx(vehicleA, album.id)
    );
    expect(again.status).toBe(404);
  });
});

describe("captions and deletion", () => {
  it("edits and clears a caption with validation", async () => {
    const photo = await upload(A, vehicleA, await syntheticPng(16, 16));
    const patch = (caption: string | null) =>
      photoRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/photos/${photo.id}`, { caption }),
        photoCtx(vehicleA, photo.id)
      );
    const saved = await patch("  Before the first track day ");
    expect((await body<{ data: PhotoData }>(saved)).data.caption).toBe(
      "Before the first track day"
    );
    expect((await patch("x".repeat(201))).status).toBe(400);
    expect((await patch("two\nlines")).status).toBe(400);
    expect((await body<{ data: PhotoData }>(await patch("   "))).data.caption).toBeNull();
    const unknown = await photoRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/photos/${randomUUID()}`, { caption: "x" }),
      photoCtx(vehicleA, randomUUID())
    );
    expect(unknown.status).toBe(404);
  });

  it("bulk-deletes rows and files after commit, validating every ID first", async () => {
    const photos = [
      await upload(A, vehicleA, await syntheticPng(10, 10)),
      await upload(A, vehicleA, await syntheticPng(11, 10)),
      await upload(A, vehicleA, await syntheticPng(12, 10))
    ];
    const album = await createAlbum(vehicleA, "Bulk");
    await albumPhotosRoute.POST(
      json("POST", `${base(vehicleA)}/albums/${album.id}/photos`, {
        photoIds: photos.map((p) => p.id)
      }),
      albumCtx(vehicleA, album.id)
    );
    const keys = (await Promise.all(photos.map((p) => storageKeys(p.id)))).flat();
    const foreign = await upload(B, vehicleB, await syntheticPng(10, 10));
    session.currentPrincipal.mockResolvedValue(A);
    const bulk = (photoIds: string[]) =>
      deleteRoute.POST(
        json("POST", `${base(vehicleA)}/photos/delete`, { photoIds }),
        ctx(vehicleA)
      );
    // One foreign ID refuses the whole request; nothing changes.
    const mixed = await bulk([photos[0]?.id ?? "", foreign.id]);
    expect(mixed.status).toBe(400);
    expect((await body<{ error: { code: string } }>(mixed)).error.code).toBe("invalid_photos");
    expect(await gallery.findPhoto(A, vehicleA, photos[0]?.id ?? "")).not.toBeNull();
    const tooMany = await bulk(Array.from({ length: 101 }, () => randomUUID()));
    expect(tooMany.status).toBe(400);
    expect((await body<{ error: { code: string } }>(tooMany)).error.code).toBe("too_many_photos");
    expect((await bulk([])).status).toBe(400);
    const done = await bulk(photos.map((p) => p.id));
    expect(done.status).toBe(200);
    expect((await body<{ data: { deleted: number } }>(done)).data.deleted).toBe(3);
    const remaining = (await storedFiles()).map((path) => path.split(/[\\/]/).pop());
    for (const key of keys) expect(remaining).not.toContain(key);
    expect((await albumOf(vehicleA, album.id)).photoCount).toBe(0);
    const rows = await administrative.pool.query(
      "select 1 from gallery_photos where id = any($1::uuid[])",
      [photos.map((p) => p.id)]
    );
    expect(rows.rowCount).toBe(0);
    const audit = await administrative.pool.query<{ safe_summary: string }>(
      "select safe_summary from audit_records where owner_id = $1 and action = 'gallery.photos_deleted' order by created_at desc limit 1",
      [ownerA]
    );
    expect(audit.rows[0]?.safe_summary).toBe("Owner deleted 3 gallery photos.");
  });
});

describe("ordering and pagination", () => {
  it("pages with a stable cursor in capture-time order, ties broken by created time and id", async () => {
    // Synthetic rows with ties (same capture time, same created time) written directly.
    const client = await administrative.pool.connect();
    const ids: string[] = [];
    try {
      for (let index = 0; index < 53; index += 1) {
        const id = randomUUID();
        ids.push(id);
        const taken = index % 3 === 0 ? null : `2025-0${1 + (index % 5)}-10 12:00:00`;
        const created = `2026-11-${10 + (index % 4)}T08:00:00.${String(index % 2).padStart(6, "0")}Z`;
        await client.query(
          "insert into gallery_photos (id, owner_id, vehicle_id, storage_key, thumbnail_storage_key, byte_size, thumbnail_byte_size, sha256, width, height, thumbnail_width, thumbnail_height, taken_local, created_at, updated_at) values ($1, $2, $3, $4, $5, 10, 5, $6, 100, 80, 100, 80, $7, $8, $8)",
          [id, ownerA, vehicleA2, randomUUID(), randomUUID(), "e".repeat(64), taken, created]
        );
      }
    } finally {
      client.release();
    }
    session.currentPrincipal.mockResolvedValue(A);
    const first = await overview(A, vehicleA2);
    expect(first.photoCount).toBe(53);
    // M12c: 30 per page (was 48).
    expect(first.photos).toHaveLength(30);
    expect(first.nextCursor).toMatch(/^g1_/);
    const next = await photosRoute.GET(
      json("GET", `${base(vehicleA2)}/photos?cursor=${encodeURIComponent(first.nextCursor ?? "")}`),
      ctx(vehicleA2)
    );
    const second = (await body<{ data: { photos: PhotoData[]; nextCursor: string | null } }>(next))
      .data;
    expect(second.photos).toHaveLength(23);
    expect(second.nextCursor).toBeNull();
    const all = [...first.photos, ...second.photos];
    expect(new Set(all.map((p) => p.id)).size).toBe(53);
    const expected = [...all]
      .map((p) => ({ id: p.id, takenLocal: p.takenLocal, createdAt: new Date(p.createdAt) }))
      .sort(compareGalleryPhotos)
      .map((p) => p.id);
    expect(all.map((p) => p.id)).toEqual(expected);
    // A deep link loads enough whole pages to include the photo: the 31st photo needs two pages,
    // the 30th only one.
    const last = all.at(-1);
    if (!last) throw new Error("No photos.");
    const through = await gallery.overview(A, vehicleA2, last.id);
    expect(through?.page.photos.length).toBe(53);
    const thirtyFirst = all[30];
    const thirtieth = all[29];
    if (!thirtyFirst || !thirtieth) throw new Error("Too few photos.");
    const throughSecond = await gallery.overview(A, vehicleA2, thirtyFirst.id);
    expect(throughSecond?.page.photos.length).toBe(53);
    expect(throughSecond?.page.photos.map((p) => p.id)).toContain(thirtyFirst.id);
    const throughFirst = await gallery.overview(A, vehicleA2, thirtieth.id);
    expect(throughFirst?.page.photos.length).toBe(30);
    expect(throughFirst?.page.nextCursor).toMatch(/^g1_/);
    const bad = await photosRoute.GET(
      json("GET", `${base(vehicleA2)}/photos?cursor=not-a-cursor`),
      ctx(vehicleA2)
    );
    expect(bad.status).toBe(400);
    expect((await body<{ error: { code: string } }>(bad)).error.code).toBe("invalid_cursor");
    await administrative.pool.query("delete from gallery_photos where id = any($1::uuid[])", [ids]);
  });
});

describe("cross-vehicle and cross-tenant access", () => {
  it("treats another owner's or another vehicle's gallery like a missing one on every route", async () => {
    const photo = await upload(A, vehicleA, await syntheticPng(14, 14));
    const album = await createAlbum(vehicleA, "Private");
    const otherAlbum = await createAlbum(vehicleA2, "Other car");
    session.currentPrincipal.mockResolvedValue(B);
    const asB = [
      await galleryRoute.GET(json("GET", base(vehicleA)), ctx(vehicleA)),
      await photosRoute.GET(json("GET", `${base(vehicleA)}/photos`), ctx(vehicleA)),
      await photosRoute.POST(uploadRequest(vehicleA, await syntheticPng(8, 8)), ctx(vehicleA)),
      await deleteRoute.POST(
        json("POST", `${base(vehicleA)}/photos/delete`, { photoIds: [photo.id] }),
        ctx(vehicleA)
      ),
      await photoRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/photos/${photo.id}`, { caption: "x" }),
        photoCtx(vehicleA, photo.id)
      ),
      await photoRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/photos/${photo.id}`),
        photoCtx(vehicleA, photo.id)
      ),
      await contentRoute.GET(
        json("GET", `${base(vehicleA)}/photos/${photo.id}/content?size=full`),
        photoCtx(vehicleA, photo.id)
      ),
      await albumsRoute.POST(
        json("POST", `${base(vehicleA)}/albums`, { name: "x" }),
        ctx(vehicleA)
      ),
      await albumRoute.PATCH(
        json("PATCH", `${base(vehicleA)}/albums/${album.id}`, { name: "x" }),
        albumCtx(vehicleA, album.id)
      ),
      await albumRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/albums/${album.id}`),
        albumCtx(vehicleA, album.id)
      ),
      await albumPhotosRoute.POST(
        json("POST", `${base(vehicleA)}/albums/${album.id}/photos`, { photoIds: [photo.id] }),
        albumCtx(vehicleA, album.id)
      ),
      await albumPhotosRoute.DELETE(
        json("DELETE", `${base(vehicleA)}/albums/${album.id}/photos`, { photoIds: [photo.id] }),
        albumCtx(vehicleA, album.id)
      )
    ];
    for (const response of asB) expect(response.status).toBe(404);
    // B's own vehicle path with A's photo and album IDs.
    const viaOwnVehicle = [
      await contentRoute.GET(
        json("GET", `${base(vehicleB)}/photos/${photo.id}/content?size=thumb`),
        photoCtx(vehicleB, photo.id)
      ),
      await photoRoute.PATCH(
        json("PATCH", `${base(vehicleB)}/photos/${photo.id}`, { caption: "x" }),
        photoCtx(vehicleB, photo.id)
      ),
      await photoRoute.DELETE(
        json("DELETE", `${base(vehicleB)}/photos/${photo.id}`),
        photoCtx(vehicleB, photo.id)
      ),
      await albumRoute.DELETE(
        json("DELETE", `${base(vehicleB)}/albums/${album.id}`),
        albumCtx(vehicleB, album.id)
      )
    ];
    for (const response of viaOwnVehicle) expect(response.status).toBe(404);
    const foreignAlbumUpload = await photosRoute.POST(
      uploadRequest(vehicleB, await syntheticPng(8, 8), { albumId: album.id }),
      ctx(vehicleB)
    );
    expect(foreignAlbumUpload.status).toBe(400);
    expect((await body<{ error: { code: string } }>(foreignAlbumUpload)).error.code).toBe(
      "invalid_album"
    );

    // The same owner, another vehicle: photos and albums do not cross vehicles.
    session.currentPrincipal.mockResolvedValue(A);
    const crossContent = await contentRoute.GET(
      json("GET", `${base(vehicleA2)}/photos/${photo.id}/content?size=full`),
      photoCtx(vehicleA2, photo.id)
    );
    expect(crossContent.status).toBe(404);
    const crossLink = await albumPhotosRoute.POST(
      json("POST", `${base(vehicleA2)}/albums/${otherAlbum.id}/photos`, { photoIds: [photo.id] }),
      albumCtx(vehicleA2, otherAlbum.id)
    );
    expect(crossLink.status).toBe(400);
    expect((await body<{ error: { code: string } }>(crossLink)).error.code).toBe("invalid_photos");
    const crossAlbumUpload = await photosRoute.POST(
      uploadRequest(vehicleA, await syntheticPng(8, 8), { albumId: otherAlbum.id }),
      ctx(vehicleA)
    );
    expect(crossAlbumUpload.status).toBe(400);
    const crossCover = await albumRoute.PATCH(
      json("PATCH", `${base(vehicleA2)}/albums/${otherAlbum.id}`, { coverPhotoId: photo.id }),
      albumCtx(vehicleA2, otherAlbum.id)
    );
    expect(crossCover.status).toBe(400);
    const crossAlbumPage = await photosRoute.GET(
      json("GET", `${base(vehicleA)}/photos?album=${otherAlbum.id}`),
      ctx(vehicleA)
    );
    expect(crossAlbumPage.status).toBe(404);
    // A's photo is untouched by every attempt.
    const kept = await gallery.findPhoto(A, vehicleA, photo.id);
    expect(kept).toMatchObject({ caption: null, albumIds: [] });
    // Mutations need the exact origin.
    const noOrigin = await albumsRoute.POST(
      new Request(`${base(vehicleA)}/albums`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://attacker.example" },
        body: JSON.stringify({ name: "x" })
      }),
      ctx(vehicleA)
    );
    expect(noOrigin.status).toBe(403);
  });
});

describe("photo location (town name only, M10b follow-up)", () => {
  // Synthetic positions only: Tartu town hall (public), the mid-Atlantic and 0, 0.
  const TARTU_TOWN_HALL = { latitude: 58.38, longitude: 26.722 };
  const COORDINATE_TEXT = /58[.,]3|26[.,]7|58\/1|26\/1|latitude|longitude|gps/i;

  async function placeColumns(photoId: string) {
    const row = await administrative.pool.query<{
      place_name: string | null;
      place_country_code: string | null;
    }>("select place_name, place_country_code from gallery_photos where id = $1", [photoId]);
    return row.rows[0];
  }

  it("names the town from EXIF GPS, stores only the name and country, and strips EXIF", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level)
    );
    const jpeg = await syntheticJpegWithExifDates({
      dateTimeOriginal: "2025:08:01 10:00:00",
      gps: TARTU_TOWN_HALL,
      colour: { r: 120, g: 30, b: 60 }
    });
    const photo = await upload(A, vehicleA, jpeg);
    expect(photo.place).toEqual({ name: "Tartu", countryCode: "EE" });
    expect(JSON.stringify(photo)).not.toMatch(COORDINATE_TEXT);
    expect(await placeColumns(photo.id)).toEqual({ place_name: "Tartu", place_country_code: "EE" });
    // No coordinate in any column of the row.
    const row = await administrative.pool.query<{ row: string }>(
      "select to_jsonb(p)::text as row from gallery_photos p where id = $1",
      [photo.id]
    );
    expect(row.rows[0]?.row).not.toMatch(COORDINATE_TEXT);
    // Nothing about the position was logged.
    for (const spy of logs) {
      for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(COORDINATE_TEXT);
      spy.mockRestore();
    }
    // The GET payloads carry the place too.
    const listed = (await overview(A, vehicleA)).photos.find((entry) => entry.id === photo.id);
    expect(listed?.place).toEqual({ name: "Tartu", countryCode: "EE" });
    session.currentPrincipal.mockResolvedValue(A);
    const page = await photosRoute.GET(json("GET", `${base(vehicleA)}/photos`), ctx(vehicleA));
    const paged = (await body<{ data: { photos: PhotoData[] } }>(page)).data.photos.find(
      (entry) => entry.id === photo.id
    );
    expect(paged?.place).toEqual({ name: "Tartu", countryCode: "EE" });
    const caption = await photoRoute.PATCH(
      json("PATCH", `${base(vehicleA)}/photos/${photo.id}`, { caption: "Town hall square" }),
      photoCtx(vehicleA, photo.id)
    );
    expect((await body<{ data: PhotoData }>(caption)).data.place).toEqual({
      name: "Tartu",
      countryCode: "EE"
    });
    // The stored WebP files (full and thumbnail) carry no EXIF and so no GPS.
    for (const key of await storageKeys(photo.id)) {
      const file = (await storedFiles()).find((path) => path.endsWith(key));
      if (!file) throw new Error("Stored file missing.");
      const bytes = new Uint8Array(await readFile(file));
      expect(await imageMetadataPresence(bytes)).toMatchObject({ format: "webp", exif: false });
    }
  });

  it("stores no place far from any town, at 0, 0, for malformed GPS or without GPS", async () => {
    for (const [index, gps] of [
      { latitude: 30, longitude: -40 },
      { latitude: 0, longitude: 0 },
      { fields: { GPSLatitudeRef: "N", GPSLatitude: "58/1 22/1 48/1", GPSLongitudeRef: "E" } },
      false
    ].entries()) {
      const photo = await upload(
        A,
        vehicleA,
        await syntheticJpegWithExifDates({ gps, colour: { r: 10 + index, g: 200, b: 90 } })
      );
      expect(photo.place, JSON.stringify(gps)).toBeNull();
      expect(await placeColumns(photo.id)).toEqual({ place_name: null, place_country_code: null });
    }
  });

  it("refuses a half-set or malformed place in the database", async () => {
    const photo = await upload(A, vehicleA, await syntheticPng(24, 16));
    for (const [name, code] of [
      ["Tartu", null],
      [null, "EE"],
      ["Tartu", "ee"],
      [" Tartu", "EE"]
    ]) {
      await expect(
        administrative.pool.query(
          "update gallery_photos set place_name = $1, place_country_code = $2 where id = $3",
          [name, code, photo.id]
        )
      ).rejects.toMatchObject({ code: "23514" });
    }
  });
});
