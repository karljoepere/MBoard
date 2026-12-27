import { randomUUID } from "node:crypto";

import { BmwConnectionInUseError } from "@mboard/domain";
import { afterAll, describe, expect, it } from "vitest";

import { approveSignIn, linkVehicle, signIn, startSignIn } from "../test/bmw-sign-in";

import { BmwConnectionRepository, STREAM_RECONNECT_GAP_MS } from "./bmw-repositories";
import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { DataAlarmRepository, OperationsStatusRepository } from "./operations-repository";

/*
 * Milestone 12f (ADR-030): the database side of the BMW reliability rules. Synthetic rows only; no
 * request leaves the machine.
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
  throw new Error("The BMW reliability tests require the guarded mboard_test database.");

const administrative = createDatabase(migrationUrl);
const runtime = createDatabase(environment.DATABASE_URL);
const worker = createDatabase(workerUrl);
const web = new BmwConnectionRepository(runtime.db);
const connections = new BmwConnectionRepository(worker.db);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const createdOwners: string[] = [];

afterAll(async () => {
  // The other suites claim work from the same queue and list the same connections.
  await administrative.pool.query("delete from sync_runs where owner_id = any($1)", [
    createdOwners
  ]);
  await administrative.pool.query(
    "update bmw_connections set status = 'disconnected', live_enabled = false where owner_id = any($1)",
    [createdOwners]
  );
  await Promise.all([administrative.pool.end(), runtime.pool.end(), worker.pool.end()]);
});

const rows = async <T extends object>(query: string, values: unknown[] = []) =>
  (await administrative.pool.query(query, values)).rows as T[];

const syntheticVin = () => `WBADUMMY${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

async function createOwner() {
  const ownerId = randomUUID();
  createdOwners.push(ownerId);
  await rows(
    "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic M12f', $2, true, true)",
    [ownerId, `m12f-${ownerId}@example.invalid`]
  );
  const vehicle = async (model: string) => {
    const vehicleId = randomUUID();
    const vin = syntheticVin();
    await rows("insert into vehicles (id, owner_id, model, vin) values ($1, $2, $3, $4)", [
      vehicleId,
      ownerId,
      model,
      vin
    ]);
    return { vehicleId, vin };
  };
  return { ownerId, vehicle };
}

/** An owner whose car is linked and whose first sync is done. */
async function createReadyConnection() {
  const { ownerId, vehicle } = await createOwner();
  const { vehicleId, vin } = await vehicle("Synthetic 330i");
  const connectionId = randomUUID();
  const input = { ownerId, vehicleId, connectionId, personalOwnerHash: `gate-${ownerId}` };
  const attemptId = await signIn(web, input);
  expect(await linkVehicle(web, { ownerId, vehicleId, connectionId, attemptId, vin })).toBe(true);
  await rows("delete from sync_runs where owner_id = $1", [ownerId]);
  return { ...input, vin, vehicle };
}

const connectionRow = async (connectionId: string) =>
  (
    await rows<Record<string, unknown>>("select * from bmw_connections where id = $1", [
      connectionId
    ])
  )[0]!;

describe("the stream lease across restarts", () => {
  it("waits out the 65 seconds since the last disconnect, whichever process had it", async () => {
    const { ownerId, connectionId } = await createReadyConnection();
    const start = new Date();
    const acquire = (workerId: string, now: Date) =>
      connections.acquireLease({
        ownerId,
        connectionId,
        workerId,
        now,
        durationMs: 95_000,
        workerStartedAt: start
      });
    const first = await acquire("before-the-deploy", start);
    expect(first).toMatchObject({ generation: 1, lastStreamDisconnectedAt: null });
    const endedAt = new Date(start.getTime() + 1_000);
    await connections.recordStreamDisconnected({ ownerId, connectionId, at: endedAt });
    await connections.releaseLease({
      ownerId,
      connectionId,
      workerId: "before-the-deploy",
      generation: first!.generation
    });
    // The lease itself is free, so without the rule the new container would connect at once.
    for (const wait of [2_000, 30_000, STREAM_RECONNECT_GAP_MS - 1])
      expect(await acquire("after", new Date(endedAt.getTime() + wait)), String(wait)).toBeNull();
    expect(
      await acquire("after", new Date(endedAt.getTime() + STREAM_RECONNECT_GAP_MS))
    ).toMatchObject({ generation: 2, lastStreamDisconnectedAt: endedAt });
  });

  it("counts from the worker's start for a connection last used before M12f", async () => {
    const { ownerId, connectionId } = await createReadyConnection();
    await rows("update bmw_connections set lease_generation = 7 where id = $1", [connectionId]);
    const start = new Date();
    const acquire = (after: number) =>
      connections.acquireLease({
        ownerId,
        connectionId,
        workerId: "upgraded",
        now: new Date(start.getTime() + after),
        durationMs: 95_000,
        workerStartedAt: start
      });
    expect(await acquire(5_000)).toBeNull();
    expect(await acquire(STREAM_RECONNECT_GAP_MS)).toMatchObject({ generation: 8 });
  });

  it("ignores a disconnect time far in the future, from a clock that was set back", async () => {
    const { ownerId, connectionId } = await createReadyConnection();
    const now = new Date();
    await connections.recordStreamDisconnected({
      ownerId,
      connectionId,
      at: new Date(now.getTime() + 24 * HOUR)
    });
    expect(
      await connections.acquireLease({
        ownerId,
        connectionId,
        workerId: "clock",
        now,
        durationMs: 95_000
      })
    ).not.toBeNull();
  });
});

describe("the sync after an interrupted stream", () => {
  const setup = async () => {
    const { ownerId, connectionId, vehicleId } = await createReadyConnection();
    const now = new Date();
    const add = (status: string, ago: number) =>
      rows(
        "insert into sync_runs (owner_id, connection_id, vehicle_id, kind, status, requested_at, started_at, completed_at) values ($1, $2, $3, 'reconcile', $4::sync_run_status, $5, $5, case when $4 = 'succeeded' then $5::timestamptz end)",
        [ownerId, connectionId, vehicleId, status, new Date(now.getTime() - ago)]
      );
    const request = (interrupted: boolean, at = now) =>
      connections.requestReconcile(ownerId, connectionId, vehicleId, at, { interrupted });
    const open = () =>
      rows<{ next_attempt_at: Date | null }>(
        "select next_attempt_at from sync_runs where owner_id = $1 and status = 'requested'",
        [ownerId]
      );
    return { now, add, request, open };
  };

  it("isn't skipped because of a sync within six hours; the routine one is", async () => {
    const { add, request, open } = await setup();
    await add("succeeded", 2 * HOUR);
    await request(false);
    expect(await open()).toEqual([]);
    await request(true);
    expect(await open()).toEqual([{ next_attempt_at: null }]);
    // One waiting sync covers every further interruption.
    await request(true);
    expect(await open()).toHaveLength(1);
  });

  it("runs an hour after the last one, so a flapping stream stays inside BMW's limit", async () => {
    const { now, add, request, open } = await setup();
    await add("succeeded", 20 * MINUTE);
    await request(true);
    expect(await open()).toEqual([{ next_attempt_at: new Date(now.getTime() + 40 * MINUTE) }]);
  });
});

describe("Sync now with BMW's daily limit used up", () => {
  it("says when it will run and queues it only once", async () => {
    const { ownerId, connectionId, vehicleId } = await createReadyConnection();
    const now = new Date("2031-03-04T21:30:00Z");
    expect(await web.requestSync(ownerId, connectionId, vehicleId, now)).toEqual({
      delayedUntil: null
    });
    for (let request = 0; request < 50; request += 1)
      await connections.reserveRestRequest(ownerId, connectionId, now);
    expect((await connections.reserveRestRequest(ownerId, connectionId, now)).allowed).toBe(false);
    expect(await web.requestSync(ownerId, connectionId, vehicleId, now)).toEqual({
      delayedUntil: new Date("2031-03-05T00:00:00Z")
    });
    expect(
      await rows("select 1 from sync_runs where owner_id = $1 and status = 'requested'", [ownerId])
    ).toHaveLength(1);
    // The next UTC day starts with a new budget.
    expect(
      await web.requestSync(ownerId, connectionId, vehicleId, new Date("2031-03-05T00:00:01Z"))
    ).toEqual({ delayedUntil: null });
  });
});

describe("a new sign-in for a working connection", () => {
  it("changes nothing until it is complete: an abandoned one leaves the old as it was", async () => {
    const ready = await createReadyConnection();
    const lease = await connections.acquireLease({
      ownerId: ready.ownerId,
      connectionId: ready.connectionId,
      workerId: "live",
      now: new Date(),
      durationMs: 95_000
    });
    const before = await connectionRow(ready.connectionId);
    expect(before).toMatchObject({ status: "ready", lease_owner: "live" });
    const attemptId = await startSignIn(web, ready);
    // The page asks BMW, the owner never answers, and the code expires.
    expect((await web.claimAuthorizationPoll(ready.ownerId, attemptId)).kind).toBe("claimed");
    expect(
      (
        await web.claimAuthorizationPoll(
          ready.ownerId,
          attemptId,
          new Date(Date.now() + 21 * MINUTE)
        )
      ).kind
    ).toBe("expired");
    expect(await connectionRow(ready.connectionId)).toEqual(before);
    expect(lease).not.toBeNull();
    expect(
      await connections.getWorkerContext(ready.ownerId, ready.connectionId, ready.vehicleId)
    ).not.toBeNull();
  });

  it("replaces the tokens in one step, keeps the car's link and offers the car choice again", async () => {
    const ready = await createReadyConnection();
    await web.requestSync(ready.ownerId, ready.connectionId, ready.vehicleId);
    const attemptId = await startSignIn(web, ready);
    expect(
      await approveSignIn(web, attemptId, { ...ready, encrypt: (kind) => `renewed-${kind}` })
    ).toBe(true);
    expect(await connectionRow(ready.connectionId)).toMatchObject({
      status: "mapping_required",
      encrypted_refresh_token: "renewed-refresh_token",
      encrypted_streaming_username: "renewed-streaming_username",
      token_refresh_failing_since: null,
      status_changed_at: expect.any(Date)
    });
    // The choice survives a reload of the page, without another sign-in.
    expect(await web.listSafe(ready.ownerId)).toMatchObject([
      {
        status: "mapping_required",
        vehicle: { id: ready.vehicleId, linked: true },
        openSignIn: { attemptId, vehicleId: ready.vehicleId }
      }
    ]);
    // A sync with the old tokens is closed; linking asks for a first one with the new.
    expect(
      await rows("select error_code from sync_runs where owner_id = $1 and status = 'cancelled'", [
        ready.ownerId
      ])
    ).toEqual([{ error_code: "authorization_replaced" }]);
    expect(await linkVehicle(web, { ...ready, attemptId })).toBe(true);
    expect(await web.listSafe(ready.ownerId)).toMatchObject([
      { status: "ready", openSignIn: null, vehicle: { id: ready.vehicleId, linked: true } }
    ]);
  });

  it("creates the connection of a first sign-in only once BMW has answered", async () => {
    const { ownerId, vehicle } = await createOwner();
    const { vehicleId } = await vehicle("Synthetic first");
    expect(await web.canStartAuthorization(ownerId, vehicleId)).toBe(true);
    expect(await web.listSafe(ownerId)).toEqual([]);
    const connectionId = randomUUID();
    await startSignIn(web, { ownerId, vehicleId, connectionId, personalOwnerHash: "gate" });
    expect(await web.listSafe(ownerId)).toMatchObject([
      { id: connectionId, status: "authorization_pending", vehicle: null, openSignIn: null }
    ]);
  });
});

describe("one car per BMW connection", () => {
  it("refuses a second car before BMW is asked, while saving and while linking", async () => {
    const ready = await createReadyConnection();
    const second = await ready.vehicle("Synthetic second");
    const refusal = new BmwConnectionInUseError("Synthetic 330i");
    await expect(web.canStartAuthorization(ready.ownerId, second.vehicleId)).rejects.toThrow(
      refusal.message
    );
    await expect(
      startSignIn(web, { ...ready, vehicleId: second.vehicleId })
    ).rejects.toBeInstanceOf(BmwConnectionInUseError);
    // A second link that got in another way doesn't get past the last step either.
    const attemptId = await signIn(web, ready);
    await rows("update bmw_authorization_attempts set intended_vehicle_id = $1 where id = $2", [
      second.vehicleId,
      attemptId
    ]);
    await expect(linkVehicle(web, { ...ready, ...second, attemptId })).rejects.toBeInstanceOf(
      BmwConnectionInUseError
    );
    expect(
      await rows("select vehicle_id from bmw_vehicle_links where owner_id = $1", [ready.ownerId])
    ).toEqual([{ vehicle_id: ready.vehicleId }]);
  });

  it("allows the other car after a disconnect, and the same car always", async () => {
    const ready = await createReadyConnection();
    const second = await ready.vehicle("Synthetic second");
    expect(await web.canStartAuthorization(ready.ownerId, ready.vehicleId)).toBe(true);
    expect(await web.disconnect(ready.ownerId, ready.connectionId)).toBe(true);
    expect(await web.canStartAuthorization(ready.ownerId, second.vehicleId)).toBe(true);
    const attemptId = await signIn(web, { ...ready, vehicleId: second.vehicleId });
    expect(await linkVehicle(web, { ...ready, ...second, attemptId })).toBe(true);
    expect(await web.listSafe(ready.ownerId)).toMatchObject([
      { status: "ready", vehicle: { id: second.vehicleId, linked: true } }
    ]);
  });

  it("applies to the mock provider too, and another owner's car stays unknown", async () => {
    const { ownerId, vehicle } = await createOwner();
    const [first, second] = [await vehicle("Synthetic mock"), await vehicle("Synthetic other")];
    expect(await web.createMock(ownerId, first.vehicleId)).toMatchObject({
      vehicle: { model: "Synthetic mock", linked: true }
    });
    await expect(web.createMock(ownerId, second.vehicleId)).rejects.toBeInstanceOf(
      BmwConnectionInUseError
    );
    const stranger = await createOwner();
    expect(await web.canStartAuthorization(stranger.ownerId, first.vehicleId)).toBe(false);
    expect(await web.createMock(stranger.ownerId, first.vehicleId)).toBeNull();
  });
});

describe("a failing token refresh", () => {
  it("remembers since when, keeps the tokens and is cleared by the next success", async () => {
    const ready = await createReadyConnection();
    const { ownerId, connectionId } = ready;
    const now = new Date();
    const lease = await connections.acquireLease({
      ownerId,
      connectionId,
      workerId: "refreshing",
      now,
      durationMs: 95_000
    });
    const before = await connectionRow(connectionId);
    const failure = (at: Date, tokenVersion = Number(before.token_version)) =>
      connections.recordRefreshFailure({
        ownerId,
        connectionId,
        expectedStateVersion: Number(before.state_version),
        expectedTokenVersion: tokenVersion,
        at
      });
    await failure(new Date(now.getTime() + 1), Number(before.token_version) - 1);
    expect((await connectionRow(connectionId)).token_refresh_failing_since).toBeNull();
    await failure(now);
    await failure(new Date(now.getTime() + HOUR));
    expect(await connectionRow(connectionId)).toEqual({
      ...before,
      token_refresh_failing_since: now
    });
    await connections.withSerializedRefresh({
      ownerId,
      connectionId,
      now,
      streamFence: { leaseOwner: "refreshing", leaseGeneration: lease!.generation },
      refresh: async () => ({
        value: null,
        encryptedAccessToken: "new-access",
        encryptedIdToken: "new-id",
        accessTokenExpiresAt: new Date(now.getTime() + HOUR),
        idTokenExpiresAt: new Date(now.getTime() + HOUR)
      })
    });
    expect(await connectionRow(connectionId)).toMatchObject({
      encrypted_access_token: "new-access",
      token_refresh_failing_since: null
    });
  });

  it("can be refreshed while the car is being chosen, only for that sign-in", async () => {
    const ready = await createReadyConnection();
    await signIn(web, ready);
    const row = await connectionRow(ready.connectionId);
    const refresh = (stateVersion: number) =>
      web.withSerializedRefresh({
        ownerId: ready.ownerId,
        connectionId: ready.connectionId,
        now: new Date(),
        mappingFence: { stateVersion },
        refresh: async () => ({
          value: "renewed",
          encryptedAccessToken: "mapping-access",
          encryptedIdToken: "mapping-id",
          accessTokenExpiresAt: new Date(Date.now() + HOUR),
          idTokenExpiresAt: new Date(Date.now() + HOUR)
        })
      });
    await expect(refresh(Number(row.state_version) - 1)).rejects.toThrow(
      "refresh_scope_unavailable"
    );
    await expect(refresh(Number(row.state_version))).resolves.toBe("renewed");
  });
});

/** Runs as the migrator inside a transaction that is always rolled back. */
async function rolledBack<T>(
  work: (
    query: (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>
  ) => Promise<T>
): Promise<T> {
  const client = await administrative.pool.connect();
  try {
    await client.query("begin");
    return await work(async (sql, values = []) => (await client.query(sql, values)).rows);
  } finally {
    await client.query("rollback");
    client.release();
  }
}

describe("migration 0024: the data alarm", () => {
  it("reports states and times of personal connections, without anything that names them", async () => {
    const ready = await createReadyConnection();
    const broken = await createReadyConnection();
    const left = await createReadyConnection();
    // Distinct times stand in for the IDs that the function leaves out.
    const at = (id: string) =>
      new Date(1_900_000_000_000 + (Number.parseInt(id.slice(0, 6), 16) % 1e6) * 1_000);
    const mark = (id: string, status: string) =>
      rows(
        "update bmw_connections set status = $2::bmw_connection_status, status_changed_at = $3 where id = $1",
        [id, status, at(id)]
      );
    await mark(ready.connectionId, "ready");
    await mark(broken.connectionId, "reauthorization_required");
    await mark(left.connectionId, "disconnected");
    const receivedAt = new Date("2031-01-01T10:00:00Z");
    await rows(
      "insert into telemetry_availability (owner_id, vehicle_id, provider_mode, descriptor, state, observed_at, updated_at) values ($1, $2, 'personal', 'vehicle.vehicle.travelledDistance', 'available', $3, $3)",
      [ready.ownerId, ready.vehicleId, receivedAt]
    );
    const repository = new DataAlarmRepository(worker.db);
    const { connections: found } = await repository.facts(new Date());
    const of = (id: string) => found.filter(({ since }) => since.getTime() === at(id).getTime());
    expect(of(ready.connectionId)).toEqual([
      {
        status: "ready",
        since: at(ready.connectionId),
        lastDataAt: receivedAt,
        refreshFailingSince: null
      }
    ]);
    expect(of(broken.connectionId)).toMatchObject([{ status: "reauthorization_required" }]);
    // A deliberate disconnect never alarms; nor does a car that is archived.
    expect(of(left.connectionId)).toEqual([]);
    await rows("update vehicles set archived_at = now() where id = $1", [ready.vehicleId]);
    const archived = await repository.facts(new Date());
    expect(
      archived.connections.filter(
        ({ since }) => since.getTime() === at(ready.connectionId).getTime()
      )
    ).toEqual([]);
    const text = JSON.stringify(await rows("select public.data_alarm_facts(now()) as facts"));
    for (const secret of [
      ready.connectionId,
      ready.ownerId,
      ready.vehicleId,
      ready.vin,
      "synthetic"
    ])
      expect(text).not.toContain(secret);
  });

  it("counts only a finally failed reminder run", async () => {
    const { ownerId } = await createOwner();
    const now = "2031-05-10T09:00:00Z";
    const failed = (
      digest: { on: string; status: string; attempts: number; code?: string } | null,
      run: { code: string | null; seen: string; success: string } = {
        code: null,
        seen: now,
        success: now
      }
    ) =>
      rolledBack(async (query) => {
        await query("delete from reminder_records");
        await query("delete from reminder_digests");
        await query(
          "update operations_status set failure_code = $1, last_seen_at = $2, last_success_at = $3 where component = 'reminders'",
          [run.code, run.seen, run.success]
        );
        if (digest)
          await query(
            "insert into reminder_digests (owner_id, digest_on, status, attempts, claim_token, claim_expires_at, delivery_key, failure_code) values ($1, $2, $3, $4, gen_random_uuid(), '2031-05-10T08:00:00Z', gen_random_uuid(), $5)",
            [ownerId, digest.on, digest.status, digest.attempts, digest.code ?? null]
          );
        const [row] = await query("select public.data_alarm_facts($1) as facts", [now]);
        return (row!.facts as { remindersFailed: boolean }).remindersFailed;
      });
    expect(await failed(null)).toBe(false);
    expect(await failed({ on: "2031-05-10", status: "sent", attempts: 1 })).toBe(false);
    // Tried again later the same day: not final.
    expect(await failed({ on: "2031-05-10", status: "failed", attempts: 2 })).toBe(false);
    expect(await failed({ on: "2031-05-10", status: "failed", attempts: 6 })).toBe(true);
    expect(await failed({ on: "2031-05-09", status: "failed", attempts: 2 })).toBe(true);
    expect(
      await failed({ on: "2031-05-09", status: "uncertain", attempts: 1, code: "no_longer_due" })
    ).toBe(false);
    // A whole run that failed: final once its day is over.
    expect(
      await failed(null, { code: "evaluation_failed", seen: now, success: "2031-05-09T05:00:00Z" })
    ).toBe(false);
    expect(
      await failed(null, {
        code: "evaluation_failed",
        seen: "2031-05-09T18:00:00Z",
        success: "2031-05-08T05:00:00Z"
      })
    ).toBe(true);
  });

  it("records the result for Administration, several codes included", async () => {
    const repository = new DataAlarmRepository(worker.db);
    const status = new OperationsStatusRepository(runtime.db);
    const now = new Date("2031-05-10T09:00:00Z");
    try {
      await repository.record(now, ["bmw_sign_in_needed", "reminders_failed"]);
      expect((await status.read()).dataAlarm).toEqual({
        lastCheckedAt: now,
        failureCodes: ["bmw_sign_in_needed", "reminders_failed"]
      });
      await repository.record(now, []);
      expect((await status.read()).dataAlarm).toEqual({ lastCheckedAt: now, failureCodes: [] });
      await expect(repository.record(now, ["owner@example.invalid"])).rejects.toThrow();
      // Only this component may hold more than one code.
      await expect(
        rows("update operations_status set failure_code = 'a,b' where component = 'worker'")
      ).rejects.toThrow(/failure_code_valid/);
    } finally {
      await rows(
        "update operations_status set last_seen_at = null, last_success_at = null, last_failure_at = null, failure_code = null where component = 'data_alarm'"
      );
    }
  });

  it("is the worker's only, restores the caller's context and hardens its functions", async () => {
    const state = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: { code?: string }) => error.code
      );
    for (const call of [
      "select public.data_alarm_facts(now())",
      "select public.record_data_alarm(now(), null)"
    ])
      expect(await state(runtime.pool.query(call)), call).toBe("42501");
    // The worker still can't read the tables the functions look at.
    for (const table of ["reminder_digests", "operations_status"])
      expect(await state(worker.pool.query(`select 1 from ${table}`)), table).toBe("42501");
    const client = await worker.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', 'synthetic-before', true)");
      await client.query("select public.data_alarm_facts(now())");
      const after = await client.query<{ owner: string }>(
        "select current_setting('mboard.owner_id') as owner"
      );
      expect(after.rows[0]?.owner).toBe("synthetic-before");
    } finally {
      await client.query("rollback");
      client.release();
    }
    expect(
      await rows(
        "select proname, prosecdef, proconfig from pg_proc where proname in ('data_alarm_facts', 'record_data_alarm') order by proname"
      )
    ).toEqual(
      ["data_alarm_facts", "record_data_alarm"].map((proname) => ({
        proname,
        prosecdef: true,
        proconfig: ["search_path=pg_catalog, public, pg_temp"]
      }))
    );
  });
});
