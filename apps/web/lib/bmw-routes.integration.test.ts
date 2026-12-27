import { randomUUID } from "node:crypto";

import { createDatabase, readDatabaseEnvironment } from "@mboard/db";
import type { ApplicationPrincipal } from "@mboard/domain";
import {
  PersonalBmwCarDataProvider,
  decryptCredential,
  liveDescriptorAllowlist,
  parseCredentialKeyring
} from "@mboard/integrations";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Milestone 12f: the BMW sign-in through the real routes and the real provider code. BMW itself is
 * a function that answers from a list; no request leaves the machine.
 */

const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));
vi.mock("@/lib/server/session", () => session);
vi.mock("@/lib/server/bmw-gate", () => ({
  personalBmwAccessAllowed: () => true,
  mockBmwConnectionAllowed: () => true
}));
const bmw = vi.hoisted(() => ({
  /** Its own for each owner: a BMW account belongs to one connection only. */
  account: "",
  requests: [] as string[],
  answer: (_url: string, _init: RequestInit): Response | Promise<Response> => {
    void _url;
    void _init;
    throw new Error("unexpected synthetic request");
  }
}));
const keyring = parseCredentialKeyring(`1:${Buffer.alloc(32, 9).toString("base64")}`, 1);
vi.mock("@/lib/server/bmw-personal", () => ({
  personalBmwConfiguration: (beforeRestRequest?: () => Promise<void>) => ({
    provider: new PersonalBmwCarDataProvider(
      "synthetic-client",
      async (url, init) => {
        bmw.requests.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);
        return bmw.answer(url, init);
      },
      beforeRestRequest
    ),
    keyring,
    clientId: "synthetic-client",
    streamingUsername: bmw.account
  })
}));

const authorizeRoute = await import("@/app/api/v1/bmw/authorize/route");
const pollRoute = await import("@/app/api/v1/bmw/authorize/[attemptId]/poll/route");
const vehiclesRoute = await import("@/app/api/v1/bmw/authorize/[attemptId]/vehicles/route");
const linkRoute = await import("@/app/api/v1/bmw/authorize/[attemptId]/link/route");
const connectionsRoute = await import("@/app/api/v1/bmw/connections/route");
const syncRoute = await import("@/app/api/v1/bmw/connections/[connectionId]/sync/route");

const environment = readDatabaseEnvironment();
if (
  environment.APP_ENV !== "test" ||
  new URL(environment.DATABASE_MIGRATION_URL ?? "postgres://x/none").pathname !== "/mboard_test"
)
  throw new Error("The BMW route tests require the guarded mboard_test database.");
const administrative = createDatabase(environment.DATABASE_MIGRATION_URL!);
const rows = async <T extends object>(query: string, values: unknown[] = []) =>
  (await administrative.pool.query(query, values)).rows as T[];

const owners: string[] = [];
afterAll(async () => {
  await rows("delete from sync_runs where owner_id = any($1)", [owners]);
  await rows(
    "update bmw_connections set status = 'disconnected', live_enabled = false where owner_id = any($1)",
    [owners]
  );
  await administrative.pool.end();
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
const jwt = (secondsFromNow: number) =>
  `header.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1_000) + secondsFromNow })).toString("base64url")}.signature`;
const tokens = (name: string, overrides: Record<string, unknown> = {}) =>
  json({
    access_token: `${name}-access`,
    id_token: jwt(3_600),
    refresh_token: `${name}-refresh`,
    expires_in: 3_600,
    gcid: bmw.account,
    scope: "openid cardata:api:read cardata:streaming:read",
    ...overrides
  });
const deviceCode = () =>
  json({
    device_code: "synthetic-device-code",
    user_code: "ABCD-EFGH",
    verification_uri: "https://customer.bmwgroup.com/device",
    interval: 5,
    expires_in: 600
  });
const lost = () => {
  throw new TypeError("fetch failed");
};

/** Answers by the last part of the path, in order; the last answer repeats. */
function answers(by: Record<string, Array<() => Response>>) {
  bmw.answer = (url, init) => {
    const path = new URL(url).pathname;
    const key = Object.keys(by).find((suffix) => path.endsWith(suffix));
    const list = key ? by[key]! : [];
    const next = list.length > 1 ? list.shift() : list[0];
    if (!next) throw new Error(`unexpected synthetic request: ${init.method} ${path}`);
    return next();
  };
}

const vinOf = () => `WBADUMMY${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

async function createOwner() {
  const ownerId = randomUUID();
  owners.push(ownerId);
  bmw.account = `synthetic-account-${ownerId}`;
  const principal: ApplicationPrincipal = {
    userId: ownerId,
    email: `bmw-routes-${ownerId}@example.invalid`,
    role: "administrator"
  };
  await rows(
    "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic routes', $2, true, true)",
    [ownerId, principal.email]
  );
  const vehicle = async (model: string) => {
    const [id, vin] = [randomUUID(), vinOf()];
    await rows("insert into vehicles (id, owner_id, model, vin) values ($1, $2, $3, $4)", [
      id,
      ownerId,
      model,
      vin
    ]);
    return { id, vin };
  };
  session.currentPrincipal.mockResolvedValue(principal);
  return { ownerId, vehicle, car: await vehicle("Synthetic 330i") };
}

const request = (body?: unknown) =>
  new Request("http://127.0.0.1:3100/api/v1/bmw", {
    method: "POST",
    headers: {
      origin: process.env.APP_BASE_URL ?? "http://127.0.0.1:3100",
      "content-type": "application/json"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
type Answer = {
  status: number;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
};
const read = async (response: Response): Promise<Answer> => ({
  status: response.status,
  ...((await response.json()) as object)
});
const attempt = (attemptId: string) => ({ params: Promise.resolve({ attemptId }) });
const authorize = async (vehicleId: string) =>
  read(await authorizeRoute.POST(request({ vehicleId })));
const poll = async (attemptId: string) => {
  await rows(
    "update bmw_authorization_attempts set next_poll_at = now() - interval '1 minute' where id = $1",
    [attemptId]
  );
  return read(await pollRoute.POST(request(), attempt(attemptId)));
};
const loadVehicles = async (attemptId: string) =>
  read(await vehiclesRoute.POST(request(), attempt(attemptId)));
const link = async (attemptId: string, car: { id: string; vin: string }) =>
  read(
    await linkRoute.POST(
      request({ vehicleId: car.id, vin: car.vin, allowCreateContainer: false }),
      attempt(attemptId)
    )
  );
const connectionOf = async (ownerId: string) =>
  (
    await rows<Record<string, unknown>>("select * from bmw_connections where owner_id = $1", [
      ownerId
    ])
  )[0];

const carAnswers = (vin: string) => ({
  "/mappings": [() => json([{ vin, mappingType: "PRIMARY" }])],
  "/customers/containers": [
    () =>
      json({
        containers: [
          {
            containerId: "synthetic",
            name: "Synthetic",
            purpose: "Synthetic test",
            state: "ACTIVE",
            created: "2026-11-26T09:00:00.000Z"
          }
        ]
      })
  ],
  "/containers/synthetic": [
    () =>
      json({
        containerId: "synthetic",
        name: "Synthetic",
        purpose: "Synthetic test",
        state: "ACTIVE",
        created: "2026-11-26T09:00:00.000Z",
        technicalDescriptors: liveDescriptorAllowlist()
      })
  ]
});

/** An owner with a working connection, signed in through the routes. */
async function createConnected() {
  const owner = await createOwner();
  answers({
    "/device/code": [deviceCode],
    "/token": [() => tokens("first")],
    ...carAnswers(owner.car.vin)
  });
  const attemptId = String((await authorize(owner.car.id)).data!.attemptId);
  expect((await poll(attemptId)).data).toEqual({
    status: "mapping_required",
    intendedVehicleId: owner.car.id
  });
  expect((await loadVehicles(attemptId)).data).toMatchObject({
    mappings: [{ vin: owner.car.vin }]
  });
  expect(await link(attemptId, owner.car)).toMatchObject({ status: 200, data: { linked: true } });
  expect(await connectionOf(owner.ownerId)).toMatchObject({ status: "ready" });
  return owner;
}

beforeEach(() => {
  bmw.requests.length = 0;
  answers({});
});

describe("Start personal authorization", () => {
  it.each([
    ["no answer", lost, 503, "bmw_unavailable"],
    ["a 503", () => json({}, 503), 503, "bmw_unavailable"],
    ["a refused client", () => json({ error: "invalid_client" }, 400), 502, "bmw_sign_in_refused"]
  ])("changes nothing when BMW gives %s", async (_name, answer, status, code) => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const owner = await createConnected();
    const before = await connectionOf(owner.ownerId);
    answers({ "/device/code": [answer] });
    const result = await authorize(owner.car.id);
    expect(result).toMatchObject({ status, error: { code } });
    expect(result.error!.message).toContain("nothing was changed");
    expect(await connectionOf(owner.ownerId)).toEqual(before);
    // A first sign-in leaves no half connection behind either.
    const fresh = await createOwner();
    answers({ "/device/code": [answer] });
    expect((await authorize(fresh.car.id)).status).toBe(status);
    expect(await connectionOf(fresh.ownerId)).toBeUndefined();
    write.mockRestore();
  });

  it("keeps the working connection until the new sign-in is complete", async () => {
    const owner = await createConnected();
    const before = await connectionOf(owner.ownerId);
    answers({
      "/device/code": [deviceCode],
      "/token": [
        () => json({ error: "authorization_pending" }, 400),
        () => json({}, 503),
        lost as () => Response,
        () => tokens("second")
      ]
    });
    const attemptId = String((await authorize(owner.car.id)).data!.attemptId);
    expect(await connectionOf(owner.ownerId)).toEqual(before);
    expect(await poll(attemptId)).toMatchObject({
      status: 202,
      data: { status: "pending", unanswered: false }
    });
    // BMW's own trouble isn't a refusal: the sign-in stays open.
    for (let outage = 0; outage < 2; outage += 1)
      expect(await poll(attemptId)).toMatchObject({
        status: 202,
        data: { status: "pending", unanswered: true }
      });
    expect(await connectionOf(owner.ownerId)).toEqual(before);
    expect((await poll(attemptId)).data).toMatchObject({ status: "mapping_required" });
    const after = await connectionOf(owner.ownerId);
    expect(after).toMatchObject({ status: "mapping_required" });
    expect(
      decryptCredential(
        String(after!.encrypted_refresh_token),
        { ownerId: owner.ownerId, connectionId: String(after!.id), kind: "refresh_token" },
        keyring
      )
    ).toBe("second-refresh");
    // The answer got lost on its way to the page: asking again says the same.
    expect((await poll(attemptId)).data).toMatchObject({ status: "mapping_required" });
  });

  it.each([
    ["denied by the owner", () => json({ error: "access_denied" }, 400), 403],
    ["for another BMW account", () => tokens("other", { gcid: "someone-else" }), 502]
  ])(
    "leaves the old connection as it was when the new sign-in is %s",
    async (_name, answer, status) => {
      const owner = await createConnected();
      const before = await connectionOf(owner.ownerId);
      answers({ "/device/code": [deviceCode], "/token": [answer] });
      const attemptId = String((await authorize(owner.car.id)).data!.attemptId);
      expect((await poll(attemptId)).status).toBe(status);
      expect(await connectionOf(owner.ownerId)).toEqual(before);
    }
  );

  it("refuses a second car before BMW is asked, with the first one's name", async () => {
    const owner = await createConnected();
    const second = await owner.vehicle("Synthetic X3");
    bmw.requests.length = 0;
    const result = await authorize(second.id);
    expect(result).toMatchObject({ status: 409, error: { code: "bmw_connection_in_use" } });
    expect(result.error!.message).toContain("already used by Synthetic 330i");
    expect(bmw.requests).toEqual([]);
  });
});

describe("the vehicle list after the sign-in", () => {
  it("can be repeated after an outage, without a new sign-in", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const owner = await createOwner();
    answers({ "/device/code": [deviceCode], "/token": [() => tokens("kept")] });
    const attemptId = String((await authorize(owner.car.id)).data!.attemptId);
    await poll(attemptId);
    answers({ "/mappings": [() => json({}, 503)] });
    const failed = await loadVehicles(attemptId);
    expect(failed).toMatchObject({ status: 503, error: { code: "bmw_provider_unavailable" } });
    expect(failed.error!.message).toContain("Your sign-in is kept");
    // As after a reload of the page: the connection itself knows the open step.
    const listed = (await (await connectionsRoute.GET()).json()) as { data: unknown[] };
    expect(listed.data).toMatchObject([{ openSignIn: { attemptId, vehicleId: owner.car.id } }]);
    answers(carAnswers(owner.car.vin));
    expect(await loadVehicles(attemptId)).toMatchObject({
      status: 200,
      data: { mappings: [{ vin: owner.car.vin, mappingType: "PRIMARY" }] }
    });
    expect(await link(attemptId, owner.car)).toMatchObject({ status: 200 });
    // Once linked the step is over.
    expect((await loadVehicles(attemptId)).status).toBe(409);
    write.mockRestore();
  });

  it("renews an access token that ended meanwhile, and says when BMW refuses it", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const owner = await createOwner();
    answers({ "/device/code": [deviceCode], "/token": [() => tokens("old")] });
    const attemptId = String((await authorize(owner.car.id)).data!.attemptId);
    await poll(attemptId);
    const expire = () =>
      rows(
        "update bmw_connections set access_token_expires_at = now() - interval '1 minute' where owner_id = $1",
        [owner.ownerId]
      );
    await expire();
    answers({ "/token": [() => tokens("new")], ...carAnswers(owner.car.vin) });
    expect((await loadVehicles(attemptId)).status).toBe(200);
    expect(await connectionOf(owner.ownerId)).toMatchObject({
      status: "mapping_required",
      token_version: 2
    });
    await expire();
    answers({ "/token": [() => json({}, 503), () => json({ error: "invalid_grant" }, 400)] });
    expect((await loadVehicles(attemptId)).status).toBe(503);
    expect(await connectionOf(owner.ownerId)).toMatchObject({ status: "mapping_required" });
    expect(await loadVehicles(attemptId)).toMatchObject({
      status: 409,
      error: { code: "bmw_authorization_failed" }
    });
    expect(await connectionOf(owner.ownerId)).toMatchObject({
      status: "reauthorization_required",
      last_error_code: "invalid_grant"
    });
    write.mockRestore();
  });

  it("is only the owner's own", async () => {
    const owner = await createOwner();
    answers({ "/device/code": [deviceCode], "/token": [() => tokens("own")] });
    const attemptId = String((await authorize(owner.car.id)).data!.attemptId);
    await poll(attemptId);
    await createOwner();
    bmw.requests.length = 0;
    expect((await loadVehicles(attemptId)).status).toBe(404);
    session.currentPrincipal.mockResolvedValue(null);
    expect((await loadVehicles(attemptId)).status).toBe(401);
    expect(bmw.requests).toEqual([]);
  });
});

describe("Sync now and the synthetic mock", () => {
  it("returns when a sync over the daily limit runs", async () => {
    const owner = await createConnected();
    const connection = await connectionOf(owner.ownerId);
    const context = { params: Promise.resolve({ connectionId: String(connection!.id) }) };
    const sync = async () =>
      read(await syncRoute.POST(request({ vehicleId: owner.car.id }), context));
    expect(await sync()).toEqual({ status: 202, data: { requested: true, delayedUntil: null } });
    await rows("update bmw_rest_budgets set used = 50 where owner_id = $1", [owner.ownerId]);
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    expect(await sync()).toEqual({
      status: 202,
      data: { requested: true, delayedUntil: midnight.toISOString() }
    });
  });

  it("refuses a second car for the mock too", async () => {
    const owner = await createOwner();
    const second = await owner.vehicle("Synthetic second");
    expect((await connectionsRoute.POST(request({ vehicleId: owner.car.id }))).status).toBe(201);
    expect(
      await read(await connectionsRoute.POST(request({ vehicleId: second.id })))
    ).toMatchObject({ status: 409, error: { code: "bmw_connection_in_use" } });
  });
});
