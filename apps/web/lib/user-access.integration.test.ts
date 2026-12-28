import { randomUUID } from "node:crypto";

import { createDatabase, InvitationRepository } from "@mboard/db";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GUEST_NEUTRAL_MESSAGE } from "./guest-page-rules";

/*
 * Milestone 12g (ADR-031) through the real routes, with real sessions: an administrator withdraws
 * a member's access and gives it back, and what the member, their guest and a new invitation for
 * their address see. The guarded mboard_test; every person is synthetic.
 */

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));

const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (
  process.env.APP_ENV !== "test" ||
  !migrationUrl ||
  new URL(migrationUrl).pathname !== "/mboard_test"
)
  throw new Error("User access tests require the guarded mboard_test database.");

const { auth } = await import("@/lib/auth");
const { database } = await import("@/lib/server/database");
const { getServerEnvironment } = await import("@/lib/server/env");
const withdrawRoute = await import("@/app/api/v1/admin/users/[userId]/withdraw-access/route");
const restoreRoute = await import("@/app/api/v1/admin/users/[userId]/restore-access/route");
const overviewRoute = await import("@/app/api/v1/admin/overview/route");
const invitationsRoute = await import("@/app/api/v1/invitations/route");
const registerRoute = await import("@/app/api/v1/auth/register/route");
const vehiclesRoute = await import("@/app/api/v1/vehicles/route");
const guestLinksRoute = await import("@/app/api/v1/guest-links/route");
const secretRoute = await import("@/app/share/[secret]/route");

const administrative = createDatabase(migrationUrl);
const invitations = new InvitationRepository(database.db);
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;
const PASSWORD = "Synthetic-access-123";

const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;

beforeEach(() => {
  request.headers = new Headers();
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await Promise.all([administrative.pool.end(), database.pool.end()]);
});

const post = (path: string, body?: unknown, from: string | null = origin) =>
  new Request(`${origin}${path}`, {
    method: "POST",
    headers: {
      ...(from ? { origin: from } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
const as = (cookie: string | null) => {
  request.headers = new Headers(cookie ? { cookie } : {});
};
const answer = async (response: Response) => {
  const body = (await response.json()) as { data?: unknown; error?: { code: string } };
  return { status: response.status, code: body.error?.code, body };
};

async function administrator() {
  const email = `access-admin-${randomUUID()}@example.invalid`;
  const id = await signUp(email);
  await rows(
    "update users set role = 'administrator', application_access_enabled = true where id = $1",
    [id]
  );
  return { id, email, cookie: await signIn(email) };
}

async function signUp(email: string) {
  const { user } = await auth.api.signUpEmail({
    body: { email, name: "Synthetic Access", password: PASSWORD },
    headers: new Headers({
      "x-mboard-internal-auth": getServerEnvironment().MBOARD_INTERNAL_AUTH_SECRET
    })
  });
  await rows("update users set email_verified = true where id = $1", [user.id]);
  return user.id;
}

const signInResponse = (email: string) =>
  auth.handler(post("/api/auth/sign-in/email", { email, password: PASSWORD, rememberMe: true }));
async function signIn(email: string) {
  const response = await signInResponse(email);
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
}

async function invite(email: string, inviterUserId: string) {
  return invitations.issue({ email, expiresAt: new Date(Date.now() + 60_000), inviterUserId });
}
const accept = (email: string, token: string) =>
  registerRoute.POST(
    post("/api/v1/auth/register", { email, name: "Synthetic Member", password: PASSWORD, token })
  );

/** A member who registered through an invitation, the way everyone does. */
async function member(inviterId: string) {
  const email = `access-member-${randomUUID()}@example.invalid`;
  const { token } = await invite(email, inviterId);
  expect((await accept(email, token)).status).toBe(201);
  const [user] = await rows<{ id: string }>(
    "update users set email_verified = true where email = $1 returning id",
    [email]
  );
  return { id: user!.id, email, cookie: await signIn(email) };
}

const context = (userId: string) => ({ params: Promise.resolve({ userId }) });
const withdraw = (userId: string, from?: string | null) =>
  withdrawRoute.POST(
    post(`/api/v1/admin/users/${userId}/withdraw-access`, undefined, from),
    context(userId)
  );
const restore = (userId: string) =>
  restoreRoute.POST(post(`/api/v1/admin/users/${userId}/restore-access`), context(userId));

const VEHICLE = {
  registrationNumber: null,
  vin: null,
  model: "Synthetic access car",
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

describe("withdrawing access in Administration", () => {
  it("ends the member's session and guest link, blocks sign-in, and gives it all back but the link", async () => {
    const admin = await administrator();
    const person = await member(admin.id);

    as(person.cookie);
    const created = await vehiclesRoute.POST(post("/api/v1/vehicles", VEHICLE));
    expect(created.status).toBe(201);
    const vehicleId = ((await created.json()) as { data: { id: string } }).data.id;
    const link = await answer(
      await guestLinksRoute.POST(
        post("/api/v1/guest-links", {
          name: "Synthetic",
          vehicleId,
          expiresInDays: 7,
          include: {
            vin: false,
            history: true,
            maintenance: false,
            modifications: false,
            wheelsTires: false,
            factory: false,
            costs: false,
            documents: false,
            photoPlaces: false
          },
          albumIds: []
        })
      )
    );
    const secret = JSON.stringify(link.body).match(/\/share\/([A-Za-z0-9_-]{20,})/)?.[1] ?? "";
    const openLink = () =>
      secretRoute.GET(new Request(`${origin}/share/${secret}`), {
        params: Promise.resolve({ secret })
      });
    expect((await openLink()).status).toBe(303);

    as(admin.cookie);
    const withdrawn = await answer(await withdraw(person.id));
    expect(withdrawn).toMatchObject({
      status: 200,
      body: { data: { sessions: 1, guestLinks: 1, bmwSignIns: 0, bmwConnections: 0 } }
    });
    const overview = (await (await overviewRoute.GET()).json()) as {
      data: { users: Array<{ id: string; status: string }> };
    };
    expect(overview.data.users.find(({ id }) => id === person.id)?.status).toBe("Access withdrawn");

    // The member: signed out at once, and no new sign-in, in the words for a wrong password.
    as(person.cookie);
    expect((await vehiclesRoute.GET(new Request(`${origin}/api/v1/vehicles`))).status).toBe(401);
    const refused = await signInResponse(person.email);
    expect([refused.status, (await refused.json()).code]).toEqual([
      401,
      "INVALID_EMAIL_OR_PASSWORD"
    ]);
    // The guest: the neutral page.
    const closed = await openLink();
    expect(closed.status).toBe(404);
    expect(await closed.text()).toContain(GUEST_NEUTRAL_MESSAGE.replace("'", "&#39;"));

    as(admin.cookie);
    expect(await answer(await withdraw(person.id))).toMatchObject({
      status: 409,
      code: "already_withdrawn"
    });
    expect((await answer(await restore(person.id))).body).toEqual({ data: { restored: true } });
    expect((await answer(await restore(person.id))).code).toBe("already_admitted");

    as(await signIn(person.email));
    const list = (await (
      await vehiclesRoute.GET(new Request(`${origin}/api/v1/vehicles`))
    ).json()) as { data: Array<{ id: string }> };
    expect(list.data.map(({ id }) => id)).toEqual([vehicleId]);
    expect((await openLink()).status).toBe(404);
  });

  it("is for administrators only, from MBoard's own pages, and never for oneself", async () => {
    const admin = await administrator();
    const person = await member(admin.id);
    const other = await member(admin.id);

    as(null);
    expect((await withdraw(person.id)).status).toBe(401);
    as(other.cookie);
    expect((await withdraw(person.id)).status).toBe(404);
    expect((await restore(person.id)).status).toBe(404);
    as(admin.cookie);
    expect(await answer(await withdraw(person.id, "https://attacker.invalid"))).toMatchObject({
      status: 403,
      code: "invalid_origin"
    });
    expect((await withdraw(person.id, null)).status).toBe(403);
    expect(await answer(await withdraw(admin.id))).toMatchObject({
      status: 409,
      code: "own_access"
    });
    expect((await withdraw("not-a-uuid")).status).toBe(400);
    expect(await answer(await withdraw(randomUUID()))).toMatchObject({
      status: 404,
      code: "not_found"
    });
    expect(
      await rows("select 1 from users where application_access_enabled and id = any($1)", [
        [admin.id, person.id, other.id]
      ])
    ).toHaveLength(3);
  });

  it("stops a session that was created while access was being withdrawn", async () => {
    const admin = await administrator();
    const person = await member(admin.id);
    as(admin.cookie);
    expect((await withdraw(person.id)).status).toBe(200);
    const token = randomUUID();
    await rows(
      "insert into sessions (token, user_id, expires_at) values ($1, $2, now() + interval '1 day')",
      [token, person.id]
    );
    // Giving access back must not bring it to life.
    expect((await restore(person.id)).status).toBe(200);
    expect(await rows("select 1 from sessions where token = $1", [token])).toEqual([]);
  });
});

describe("a new invitation for somebody who has an account", () => {
  const issue = (email: string) =>
    invitationsRoute.POST(post("/api/v1/invitations", { email, expiresInHours: 168 }));

  it("tells the administrator what to do instead", async () => {
    const admin = await administrator();
    const person = await member(admin.id);
    as(admin.cookie);
    expect(await answer(await issue(person.email))).toMatchObject({
      status: 409,
      code: "account_exists"
    });
    expect((await withdraw(person.id)).status).toBe(200);
    expect(await answer(await issue(person.email.toUpperCase()))).toMatchObject({
      status: 409,
      body: {
        error: {
          code: "access_withdrawn",
          message: "This person already has an account; give access back in Administration."
        }
      }
    });
    expect((await issue(`new-${randomUUID()}@example.invalid`)).status).toBe(201);
  });

  it("keeps the account when an earlier invitation is used after the withdrawal", async () => {
    const admin = await administrator();
    const person = await member(admin.id);
    const { token } = await invite(person.email, admin.id);
    as(admin.cookie);
    expect((await withdraw(person.id)).status).toBe(200);

    const refused = await answer(await accept(person.email, token));
    expect(refused).toMatchObject({ status: 409, code: "account_exists" });
    expect(await rows("select id from users where email = $1", [person.email])).toEqual([
      { id: person.id }
    ]);
    // The invitation wasn't used up by the refusal.
    expect((await answer(await accept(person.email, token))).code).toBe("account_exists");
  });
});
