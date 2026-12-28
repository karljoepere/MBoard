import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it, vi } from "vitest";

import { startWorker } from "../../../apps/worker/src/index";
import { linkVehicle, signIn, startSignIn } from "../test/bmw-sign-in";

import { AccessRepository } from "./access-repository";
import { BmwConnectionRepository } from "./bmw-repositories";
import { createDatabase, transactionScopedDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { hashGuestSecret } from "./guest-link-repository";
import { DatabaseQueryError } from "./query-errors";
import { DatabaseRateLimiter, deleteExpiredRateLimits } from "./rate-limiter";

/*
 * Milestone 12g (ADR-031): withdrawing and restoring access, the rolling rate limits, their daily
 * clean-up and migration 0025, with the real roles of the web and the worker. Synthetic rows only.
 */

const environment = readDatabaseEnvironment();
const migrationUrl = environment.DATABASE_MIGRATION_URL;
const workerUrl = process.env.DATABASE_WORKER_URL;
if (
  environment.APP_ENV !== "test" ||
  !migrationUrl ||
  new URL(migrationUrl).pathname !== "/mboard_test" ||
  !workerUrl ||
  new URL(workerUrl).pathname !== "/mboard_test"
)
  throw new Error("The access tests require the guarded mboard_test database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl);
const access = new AccessRepository(runtime.db);
const bmw = new BmwConnectionRepository(runtime.db);
const stream = new BmwConnectionRepository(worker.db);

const HOUR = 60 * 60_000;
const created: string[] = [];

const rows = async <T extends object>(query: string, values: unknown[] = []) =>
  (await administrative.pool.query(query, values)).rows as T[];

afterAll(async () => {
  // Later suites list connections and claim syncs from the same database.
  await rows("delete from sync_runs where owner_id = any($1)", [created]);
  await rows("update users set application_access_enabled = false where id = any($1)", [created]);
  await rows(
    "update bmw_connections set status = 'disconnected', live_enabled = false where owner_id = any($1)",
    [created]
  );
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

async function person(role: "member" | "administrator" = "member", admitted = true) {
  const userId = randomUUID();
  created.push(userId);
  const email = `m12g-${userId}@example.invalid`;
  await rows(
    "insert into users (id, name, email, email_verified, role, application_access_enabled) values ($1, 'Synthetic M12g', $2, true, $3, $4)",
    [userId, email, role, admitted]
  );
  return { userId, email };
}

/** Members are "ever admitted" through the invitation they used. */
async function usedInvitation(userId: string, inviterId: string) {
  await rows(
    "insert into invitations (email, token_hash, invited_by_user_id, expires_at, consumed_at, consumed_by_user_id) values ($1, $2, $3, now() + interval '1 day', now(), $4)",
    [
      `m12g-${userId}@example.invalid`,
      randomUUID().replaceAll("-", "").repeat(2),
      inviterId,
      userId
    ]
  );
}

const admitted = async (userId: string) =>
  (
    await rows<{ application_access_enabled: boolean }>(
      "select application_access_enabled from users where id = $1",
      [userId]
    )
  )[0]?.application_access_enabled;

const audits = (userId: string) =>
  rows<{ action: string; actor_user_id: string | null; safe_summary: string }>(
    "select action, actor_user_id, safe_summary from audit_records where owner_id = $1 and action like 'account.access%' order by created_at",
    [userId]
  );

/** A person with a car, two sessions, a guest link, a linked BMW account and a second sign-in. */
async function equippedPerson() {
  const { userId, email } = await person();
  const vehicleId = randomUUID();
  const vin = `WBADUMMY${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
  await rows(
    "insert into vehicles (id, owner_id, model, vin) values ($1, $2, 'Synthetic M3', $3)",
    [vehicleId, userId, vin]
  );
  await rows(
    "insert into odometer_readings (owner_id, created_by_user_id, vehicle_id, km, measured_at, provenance) values ($1, $1, $2, 1000, now(), 'manual')",
    [userId, vehicleId]
  );
  for (const token of [randomUUID(), randomUUID()])
    await rows(
      "insert into sessions (token, user_id, expires_at) values ($1, $2, now() + interval '30 days')",
      [token, userId]
    );
  const secret = randomUUID();
  await rows(
    "insert into guest_links (owner_id, created_by_user_id, vehicle_id, name, token_hash, expires_at, include_vin, include_factory, include_history, include_maintenance, include_modifications, include_wheels_tires, include_costs, include_documents, include_photo_places) values ($1, $1, $2, 'Synthetic', $3, now() + interval '7 days', false, true, true, true, true, true, false, false, false)",
    [userId, vehicleId, hashGuestSecret(secret)]
  );
  const connectionId = randomUUID();
  const personalOwnerHash = `gate-${userId}`;
  const input = { ownerId: userId, vehicleId, connectionId, personalOwnerHash };
  const attemptId = await signIn(bmw, input);
  if (!(await linkVehicle(bmw, { ...input, attemptId, vin }))) throw new Error("Not linked.");
  const lease = await stream.acquireLease({
    ownerId: userId,
    connectionId,
    workerId: "synthetic-worker",
    now: new Date(),
    durationMs: 95_000
  });
  if (!lease) throw new Error("No lease.");
  const openAttemptId = await startSignIn(bmw, input);
  return {
    userId,
    email,
    vehicleId,
    secret,
    connectionId,
    personalOwnerHash,
    lease,
    openAttemptId
  };
}

const resolved = async (secret: string) =>
  (
    await runtime.pool.query("select link_id from public.resolve_guest_link($1)", [
      hashGuestSecret(secret)
    ])
  ).rows.length;

describe("withdrawing access", () => {
  it("signs out, revokes the links and stops BMW in one step, and keeps every record", async () => {
    const administrator = await person("administrator");
    const member = await equippedPerson();
    await usedInvitation(member.userId, administrator.userId);
    expect(await resolved(member.secret)).toBe(1);
    expect(await stream.listReadyPersonalStreams(member.personalOwnerHash)).toHaveLength(1);

    const result = await access.withdraw({ userId: member.userId }, administrator.userId);
    expect(result).toEqual({
      ok: true,
      value: { sessions: 2, guestLinks: 1, bmwSignIns: 1, bmwConnections: 1 }
    });

    expect(await admitted(member.userId)).toBe(false);
    expect(await rows("select 1 from sessions where user_id = $1", [member.userId])).toEqual([]);
    expect(await resolved(member.secret)).toBe(0);
    // The worker's next pass: nothing to connect, and the running stream loses its lease.
    expect(await stream.listReadyPersonalStreams(member.personalOwnerHash)).toEqual([]);
    expect(
      await stream.renewLease({
        ownerId: member.userId,
        connectionId: member.connectionId,
        workerId: "synthetic-worker",
        generation: member.lease.generation,
        now: new Date(),
        durationMs: 95_000
      })
    ).toBe(false);
    expect(
      await rows("select status from bmw_authorization_attempts where id = $1", [
        member.openAttemptId
      ])
    ).toEqual([{ status: "cancelled" }]);
    const [connection] = await rows<Record<string, unknown>>(
      "select * from bmw_connections where id = $1",
      [member.connectionId]
    );
    expect(connection).toMatchObject({ status: "disconnected", live_enabled: false });
    expect(connection?.encrypted_access_token).toBeNull();
    expect(connection?.encrypted_refresh_token).toBeNull();

    // The person's own records are all still there.
    for (const [table, count] of [
      ["vehicles", 1],
      ["odometer_readings", 1],
      ["guest_links", 1],
      ["bmw_connections", 1]
    ] as const)
      expect(
        await rows(`select count(*)::int as count from ${table} where owner_id = $1`, [
          member.userId
        ]),
        table
      ).toEqual([{ count }]);
    expect(await audits(member.userId)).toEqual([
      {
        action: "account.access_withdrawn",
        actor_user_id: administrator.userId,
        safe_summary:
          "Access was withdrawn by an administrator (sessions: 2, guest links: 1, BMW sign-ins: 1, BMW connections: 1)."
      }
    ]);
    expect(await access.status({ userId: member.userId })).toBe("withdrawn");

    // Again: nothing to do, and no second audit row.
    expect(await access.withdraw({ userId: member.userId }, administrator.userId)).toEqual({
      ok: false,
      error: "already_withdrawn"
    });

    // Given back: only the sign-in. Links and BMW stay as they are.
    expect(await access.restore({ userId: member.userId }, administrator.userId)).toEqual({
      ok: true,
      value: true
    });
    expect(await admitted(member.userId)).toBe(true);
    expect(await resolved(member.secret)).toBe(0);
    expect(await stream.listReadyPersonalStreams(member.personalOwnerHash)).toEqual([]);
    expect((await audits(member.userId)).map(({ action }) => action)).toEqual([
      "account.access_withdrawn",
      "account.access_restored"
    ]);
    expect(await access.restore({ userId: member.userId }, administrator.userId)).toEqual({
      ok: false,
      error: "already_admitted"
    });
  });

  it("touches nobody else", async () => {
    const [one, other] = [await equippedPerson(), await equippedPerson()];
    expect((await access.withdraw({ email: one.email.toUpperCase() }, null)).ok).toBe(true);
    expect(await admitted(other.userId)).toBe(true);
    expect(await rows("select 1 from sessions where user_id = $1", [other.userId])).toHaveLength(2);
    expect(await resolved(other.secret)).toBe(1);
    expect(await stream.listReadyPersonalStreams(other.personalOwnerHash)).toHaveLength(1);
    expect((await audits(one.userId))[0]).toMatchObject({ actor_user_id: null });
    expect(await audits(other.userId)).toEqual([]);
  });

  it("refuses the own account, a non-administrator and an unknown or unfinished account", async () => {
    const administrator = await person("administrator");
    const member = await person();
    const pending = await person("member", false);
    const attempt = (target: string, actor: string) => access.withdraw({ userId: target }, actor);
    expect(await attempt(administrator.userId, administrator.userId)).toEqual({
      ok: false,
      error: "own_access"
    });
    expect(await attempt(administrator.userId, member.userId)).toEqual({
      ok: false,
      error: "forbidden"
    });
    expect(await attempt(randomUUID(), administrator.userId)).toEqual({
      ok: false,
      error: "not_found"
    });
    for (const change of [
      attempt(pending.userId, administrator.userId),
      access.restore({ userId: pending.userId }, administrator.userId)
    ])
      expect(await change).toEqual({ ok: false, error: "never_admitted" });
    expect(await admitted(administrator.userId)).toBe(true);
  });

  it("never withdraws the last administrator, also from the server command", async () => {
    const administrator = await person("administrator");
    const rollback = new Error("rollback");
    await expect(
      administrative.db.transaction(async (tx) => {
        const inside = new AccessRepository(transactionScopedDatabase(tx));
        await tx.execute(
          `update users set application_access_enabled = false where role = 'administrator' and id <> '${administrator.userId}'`
        );
        expect(await inside.withdraw({ email: administrator.email }, null)).toEqual({
          ok: false,
          error: "last_administrator"
        });
        throw rollback;
      })
    ).rejects.toBe(rollback);
  });

  it("lets only one of two administrators win who withdraw each other at once", async () => {
    const [a, b] = [await person("administrator"), await person("administrator")];
    const results = await Promise.all([
      access.withdraw({ userId: a.userId }, b.userId),
      access.withdraw({ userId: b.userId }, a.userId)
    ]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, error: "forbidden" });
  });
});

describe("migration 0025", () => {
  it("resolves a guest link only for an admitted owner with a verified address", async () => {
    const { userId, secret } = await equippedPerson();
    const set = (enabled: boolean, verified: boolean) =>
      rows("update users set application_access_enabled = $2, email_verified = $3 where id = $1", [
        userId,
        enabled,
        verified
      ]);
    expect(await resolved(secret)).toBe(1);
    await set(false, true);
    expect(await resolved(secret)).toBe(0);
    await set(true, false);
    expect(await resolved(secret)).toBe(0);
    await set(true, true);
    expect(await resolved(secret)).toBe(1);
  });

  it("hardens both functions and grants each to one role only", async () => {
    const functions = await rows<Record<string, unknown>>(
      `select p.proname as name, p.prosecdef as definer, p.proconfig as config,
         has_function_privilege('mboard_test_app', p.oid, 'execute') as web,
         has_function_privilege('mboard_test_worker', p.oid, 'execute') as worker,
         exists (select 1 from aclexplode(p.proacl) as a where a.grantee = 0) as public
       from pg_proc as p where p.pronamespace = 'public'::regnamespace
         and p.proname in ('delete_expired_rate_limits', 'resolve_guest_link') order by p.proname`
    );
    const hardened = {
      definer: true,
      config: ["search_path=pg_catalog, public, pg_temp"],
      public: false
    };
    expect(functions).toEqual([
      { name: "delete_expired_rate_limits", ...hardened, web: false, worker: true },
      { name: "resolve_guest_link", ...hardened, web: true, worker: false }
    ]);
    for (const [role, pool] of [
      ["web", runtime.pool],
      ["worker", worker.pool]
    ] as const)
      await expect(pool.query("delete from endpoint_rate_limits"), role).rejects.toThrow(
        /permission denied/
      );
    await expect(runtime.pool.query("select public.delete_expired_rate_limits(1)")).rejects.toThrow(
      /permission denied/
    );
  });
});

describe("rolling rate limits", () => {
  const limiter = new DatabaseRateLimiter(runtime.db);

  it("allows no burst at the edge of a clock minute", async () => {
    const key = randomUUID();
    const minute = Math.ceil(Date.now() / 60_000) * 60_000;
    const take = (at: number) =>
      limiter.take({ key, bucket: "m12g-roll", max: 3, windowSeconds: 60, now: new Date(at) });
    for (const at of [minute - 3_000, minute - 2_000, minute - 1_000])
      expect(await take(at)).toBe(true);
    // A fixed window would start again here.
    expect(await take(minute + 1_000)).toBe(false);
    expect(await take(minute + 50_000)).toBe(false);
    expect(await take(minute + 63_000)).toBe(true);
  });

  it("counts against every rule or none, and exactly, also at the same moment", async () => {
    const [one, other] = [randomUUID(), randomUUID()];
    const rule = (key: string, max: number) => ({
      key,
      bucket: "m12g-all",
      max,
      windowSeconds: 60
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => limiter.takeAll([rule(one, 3), rule(other, 5)]))
    );
    expect(results.filter(Boolean)).toHaveLength(3);
    // The five refused requests used nothing of the other rule: two of five are left.
    const left = [];
    for (let request = 0; request < 3; request += 1)
      left.push(await limiter.takeAll([rule(other, 5)]));
    expect(left).toEqual([true, true, false]);
  });

  it("deletes expired rows in batches and leaves the ones that still count", async () => {
    const key = randomUUID();
    await rows(
      `insert into endpoint_rate_limits (key_hash, bucket, window_started_at, attempts, expires_at)
       select md5($1 || n) || md5(n::text), 'm12g-expired', now() - interval '2 days', 1, now() - interval '1 day'
       from generate_series(1, 25) as n`,
      [key]
    );
    expect(
      await limiter.take({ key, bucket: "m12g-open", max: 1, windowSeconds: HOUR / 1000 })
    ).toBe(true);
    expect(await deleteExpiredRateLimits(worker.db, { signal: AbortSignal.abort() })).toBe(0);
    expect(await deleteExpiredRateLimits(worker.db, { batch: 10 })).toBeGreaterThanOrEqual(25);
    expect(await rows("select 1 from endpoint_rate_limits where bucket = 'm12g-expired'")).toEqual(
      []
    );
    expect(
      await limiter.take({ key, bucket: "m12g-open", max: 1, windowSeconds: HOUR / 1000 })
    ).toBe(false);
  });
});

describe("the worker's daily clean-up", () => {
  /** Runs the real worker until its log has the event, and returns everything it logged. */
  async function workerLog(event: string): Promise<string> {
    const lines: string[] = [];
    const written = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    const abort = new AbortController();
    const stopped = startWorker(
      { APP_ENV: "test", DATABASE_WORKER_URL: workerUrl },
      { signal: abort.signal, idlePollMs: 50 }
    );
    try {
      await vi.waitFor(() => expect(lines.join("")).toContain(event), {
        timeout: 10_000,
        interval: 50
      });
    } finally {
      abort.abort();
      await stopped;
      written.mockRestore();
    }
    return lines.join("");
  }
  const expired = async () => {
    const key = randomUUID().replaceAll("-", "");
    await rows(
      "insert into endpoint_rate_limits (key_hash, bucket, window_started_at, expires_at) values ($1, 'm12g-daily', now() - interval '2 hours', now() - interval '1 hour')",
      [key + key]
    );
    return () =>
      rows("select 1 from endpoint_rate_limits where key_hash = $1", [key + key]).then(
        ({ length }) => length
      );
  };

  it("deletes expired rows when the worker starts", async () => {
    const left = await expired();
    expect(await workerLog("rate_limit_cleanup_completed")).toMatch(/"deleted":\d+/);
    expect(await left()).toBe(0);
  });

  it("logs one fixed code when it fails, and the worker goes on", async () => {
    const left = await expired();
    const rename = (from: string, to: string) =>
      rows(`alter function public.${from}(integer) rename to ${to}`);
    await rename("delete_expired_rate_limits", "delete_expired_unavailable");
    let output: string;
    try {
      output = await workerLog("rate_limit_cleanup_failed");
    } finally {
      await rename("delete_expired_unavailable", "delete_expired_rate_limits");
    }
    expect(output).toContain("worker_stopped");
    expect(output).not.toMatch(/select |function public/i);
    expect(await left()).toBe(1);
  });
});

describe("errors of failed statements", () => {
  it("keep the code, constraint and table, and nothing of the statement", async () => {
    const { email } = await person();
    const secret = `token-${randomUUID()}`;
    for (const [name, database] of [
      ["web", runtime],
      ["worker", worker]
    ] as const) {
      const missing = await database.db.execute(`select '${secret}' from nowhere`).catch((e) => e);
      expect(missing, name).toBeInstanceOf(DatabaseQueryError);
      expect(missing.code).toBe("42P01");
      expect(`${missing.stack}${JSON.stringify(missing)}`).not.toContain(secret);
      expect(missing.cause).toBeUndefined();
    }
    const duplicate = await runtime.db
      .transaction(async (tx) => {
        const { users } = await import("./schema");
        return tx.insert(users).values({ email, name: secret });
      })
      .catch((e) => e);
    expect(duplicate).toMatchObject({ code: "23505", table: "users" });
    expect(duplicate.constraint).toMatch(/email/);
    expect(`${duplicate.stack}${JSON.stringify(duplicate)}`).not.toMatch(
      new RegExp(`${secret}|${email}`)
    );
  });
});
