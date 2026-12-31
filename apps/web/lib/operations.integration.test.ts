import { randomUUID } from "node:crypto";

import {
  OperationsStatusRepository,
  createDatabase,
  createOperationsDatabase,
  databaseReport,
  newestShippedMigration,
  purgeAfterRestore,
  purgeAfterTransfer,
  readDatabaseEnvironment,
  transferTargetUserCount
} from "@mboard/db";
import type { ApplicationPrincipal } from "@mboard/domain";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/*
 * Milestone 12a through the real routes and repositories on the guarded mboard_test: the
 * operations status (grants, heartbeat, Administration → Health), the unauthenticated health
 * route, the database report used by restores, and the initial transfer's refusal and cleanup.
 * Only the session is mocked; every row is synthetic.
 */

const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));
vi.mock("@/lib/server/session", () => session);

const environment = readDatabaseEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("Operations integration requires APP_ENV=test.");
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Operations integration requires the guarded mboard_test database.");
const workerUrl = process.env.DATABASE_WORKER_URL;
if (!workerUrl || new URL(workerUrl).username !== "mboard_test_worker")
  throw new Error("Operations integration requires the dedicated test worker role.");

const { database } = await import("@/lib/server/database");
const adminRoute = await import("@/app/api/v1/admin/overview/route");
const healthRoute = await import("@/app/api/health/route");

const administrative = createDatabase(migrationUrl);
const worker = createDatabase(workerUrl);
const ADMIN: ApplicationPrincipal = {
  userId: randomUUID(),
  role: "administrator",
  email: `operations-admin-${randomUUID()}@example.invalid`
};
const MEMBER: ApplicationPrincipal = {
  userId: randomUUID(),
  role: "member",
  email: `operations-member-${randomUUID()}@example.invalid`
};

async function refusal(query: Promise<unknown>): Promise<string | undefined> {
  try {
    await query;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

async function overview(who: ApplicationPrincipal) {
  session.currentPrincipal.mockResolvedValue(who);
  const response = await adminRoute.GET();
  return {
    status: response.status,
    body: (await response.json()) as { data?: { health: Record<string, unknown> } }
  };
}

beforeAll(async () => {
  for (const who of [ADMIN, MEMBER])
    await administrative.pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled, role) values ($1, 'Synthetic operations user', $2, true, true, $3)",
      [who.userId, who.email, who.role]
    );
});

afterAll(async () => {
  await Promise.all([administrative.pool.end(), worker.pool.end()]);
});

describe("operations status (migration 0021)", () => {
  it("lets the web read only and the worker write only its heartbeat", async () => {
    expect(await refusal(database.pool.query("select * from operations_status"))).toBeUndefined();
    for (const statement of [
      "update operations_status set last_seen_at = now() where component = 'worker'",
      "insert into operations_status (component) values ('worker')",
      "delete from operations_status",
      "select public.record_worker_heartbeat('v1')"
    ])
      expect(await refusal(database.pool.query(statement))).toBe("42501");
    for (const statement of [
      "select * from operations_status",
      "update operations_status set last_success_at = now() where component = 'backup'",
      "update operations_status set last_seen_at = now() where component = 'worker'"
    ])
      expect(await refusal(worker.pool.query(statement))).toBe("42501");
  });

  it("records the worker heartbeat through the function, with a bounded version", async () => {
    const repository = new OperationsStatusRepository(worker.db);
    const before = new Date(Date.now() - 1_000);
    await repository.recordWorkerHeartbeat("v0.12.0");
    const [row] = (
      await administrative.pool.query<{ last_seen_at: Date; version: string }>(
        "select last_seen_at, version from operations_status where component = 'worker'"
      )
    ).rows;
    expect(row?.version).toBe("v0.12.0");
    expect(row!.last_seen_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
    // A version outside the pattern is stored as null, never as free text.
    await repository.recordWorkerHeartbeat("not a version; drop table");
    const [unknown] = (
      await administrative.pool.query<{ version: string | null }>(
        "select version from operations_status where component = 'worker'"
      )
    ).rows;
    expect(unknown?.version).toBeNull();
    const backup = (
      await administrative.pool.query(
        "select last_seen_at, version from operations_status where component = 'backup' and last_seen_at is null and version is null"
      )
    ).rowCount;
    expect(backup).toBe(1);
  });

  it("shows backups and the worker in Administration → Health, admin only", async () => {
    await administrative.pool.query(
      "update operations_status set last_success_at = null, last_failure_at = null, backup_bytes = null, failure_code = null where component = 'backup'"
    );
    expect((await overview(ADMIN)).body.data?.health).toMatchObject({
      backup: { lastSuccessAt: null, lastFailureAt: null, backupBytes: null },
      worker: { lastSeenAt: expect.any(String) }
    });
    await administrative.pool.query(
      "update operations_status set last_success_at = '2026-12-14T01:10:00Z', backup_bytes = 42991616 where component = 'backup'"
    );
    await new OperationsStatusRepository(worker.db).recordWorkerHeartbeat("v0.12.0");
    const healthy = (await overview(ADMIN)).body.data?.health;
    expect(healthy).toMatchObject({
      backup: {
        lastSuccessAt: "2026-12-14T01:10:00.000Z",
        lastFailureAt: null,
        backupBytes: 42_991_616
      },
      worker: { lastSeenAt: expect.any(String), version: "v0.12.0" },
      email: "Development capture"
    });
    await administrative.pool.query(
      "update operations_status set last_failure_at = '2026-12-15T01:10:00Z', failure_code = 'restic_backup_failed' where component = 'backup'"
    );
    const failed = (await overview(ADMIN)).body.data?.health;
    expect(failed).toMatchObject({
      backup: { lastFailureAt: "2026-12-15T01:10:00.000Z" }
    });
    // The failure code stays in the database; the page shows the time only.
    expect(JSON.stringify(failed)).not.toContain("restic_backup_failed");
    expect(failed).toMatchObject({ backup: { diskLow: false } });
    // M12e: only the low-disk case is told apart, because that backup itself was saved.
    await administrative.pool.query(
      "update operations_status set failure_code = 'disk_low' where component = 'backup'"
    );
    expect((await overview(ADMIN)).body.data?.health).toMatchObject({ backup: { diskLow: true } });
    expect((await overview(MEMBER)).status).toBe(404);
  });
});

describe("GET /api/health (M12a)", () => {
  it("answers 200 ok without a session when the database answers", async () => {
    session.currentPrincipal.mockClear();
    const response = await healthRoute.GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    // No session is looked up at all.
    expect(session.currentPrincipal).not.toHaveBeenCalled();
  });

  it("answers 503 with nothing else when the database does not", async () => {
    const spy = vi
      .spyOn(database.pool, "query")
      .mockRejectedValueOnce(new Error("synthetic: connection refused to postgres:5432") as never);
    try {
      const response = await healthRoute.GET();
      expect(response.status).toBe(503);
      expect(await response.text()).toBe('{"status":"unavailable"}');
    } finally {
      spy.mockRestore();
    }
  });
});

describe("restore checks and the initial transfer (M12a)", () => {
  /** One connection of the migration owner (the helpers run their own transactions). */
  async function connect() {
    const client = await administrative.pool.connect();
    return { query: client.query.bind(client), end: async () => client.release() };
  }

  it("reports every table's count, stable checksums and the newest migration", async () => {
    const client = await connect();
    try {
      const first = await databaseReport(client);
      const second = await databaseReport(client);
      expect(second).toEqual(first);
      expect(first.latestMigration).toBe(newestShippedMigration());
      expect(first.expectedMigration).toBe("0027_m12i_vehicle_image_source");
      expect(first.tables.operations_status).toBe(4);
      expect(first.tables.users).toBeGreaterThanOrEqual(2);
      expect(Object.keys(first.checksums)).toContain("vehicles");
      for (const checksum of Object.values(first.checksums))
        expect(checksum).toMatch(/^[0-9a-f]{32}$/);
      // A change to a canonical row changes its checksum.
      await client.query("update users set name = name || ' (changed)' where id = $1", [
        MEMBER.userId
      ]);
      expect((await databaseReport(client)).checksums.users).not.toBe(first.checksums.users);
    } finally {
      await client.end();
    }
  });

  it("reports exactly the exported snapshot a pg_dump of the backup reads", async () => {
    const holder = await connect();
    const reader = await connect();
    try {
      await holder.query("begin isolation level repeatable read read only");
      const exported = await holder.query<{ snapshot: string }>(
        "select pg_export_snapshot() as snapshot"
      );
      const snapshot = exported.rows[0]!.snapshot;
      const before = await databaseReport(reader, { snapshot });
      // A change committed after the export is invisible to the snapshot's report.
      await administrative.pool.query("update users set name = name || ' (later)' where id = $1", [
        MEMBER.userId
      ]);
      const atSnapshot = await databaseReport(reader, { snapshot });
      expect(atSnapshot).toEqual(before);
      expect((await databaseReport(reader)).checksums.users).not.toBe(before.checksums.users);
      await expect(
        databaseReport(reader, { snapshot: "1'; drop table users; --" })
      ).rejects.toThrow("invalid_snapshot");
      await holder.query("commit");
    } finally {
      await holder.end();
      await reader.end();
    }
  });

  it("refuses a target that already has an account", async () => {
    const client = await connect();
    try {
      expect(await transferTargetUserCount(client)).toBeGreaterThan(0);
    } finally {
      await client.end();
    }
  });

  it("gives operations no statement limit but a lock timeout, and the web its 10 seconds", async () => {
    const operations = createOperationsDatabase(migrationUrl);
    const limits = async (pool: typeof operations.pool) =>
      (
        await pool.query<{ statement: string; lock: string }>(
          "select current_setting('statement_timeout') as statement, current_setting('lock_timeout') as lock"
        )
      ).rows[0];
    try {
      expect(await limits(operations.pool)).toEqual({ statement: "0", lock: "15s" });
      expect(await limits(database.pool)).toEqual({ statement: "10s", lock: "0" });
      expect(await limits(worker.pool)).toEqual({ statement: "10s", lock: "0" });
    } finally {
      await operations.pool.end();
    }
  });

  it("signs everyone out after a disaster restore and keeps two-factor sign-in and all else (M12e)", async () => {
    const client = await connect();
    try {
      await client.query(
        "insert into sessions (id, expires_at, token, user_id) values ($1, now() + interval '1 day', $2, $3)",
        [randomUUID(), `synthetic-session-${randomUUID()}`, MEMBER.userId]
      );
      // A remembered device and a password-reset token are both rows of this table.
      await client.query(
        "insert into verifications (identifier, value, expires_at) values ('trust-device-synthetic', $1, now() + interval '30 days'), ('reset-password:synthetic', $1, now() + interval '1 hour')",
        [MEMBER.userId]
      );
      await client.query(
        "insert into two_factors (user_id, secret, backup_codes, verified) values ($1, 'synthetic-secret', 'synthetic-codes', true)",
        [MEMBER.userId]
      );
      await client.query("update users set two_factor_enabled = true where id = $1", [
        MEMBER.userId
      ]);
      const before = await databaseReport(client);
      const result = await purgeAfterRestore(client);
      expect(result.sessions).toBe(before.tables.sessions);
      expect(result.verifications).toBe(before.tables.verifications);
      const after = await databaseReport(client);
      expect(after.tables).toEqual({ ...before.tables, sessions: 0, verifications: 0 });
      // The checksum of `users` covers the two-factor flag.
      expect(after.checksums).toEqual(before.checksums);
      await client.query("delete from two_factors where user_id = $1", [MEMBER.userId]);
      await client.query("update users set two_factor_enabled = false where id = $1", [
        MEMBER.userId
      ]);
    } finally {
      await client.end();
    }
  });

  it("purges sessions, captured emails, unconsumed tokens and two-factor secrets, and nothing else", async () => {
    const client = await connect();
    try {
      const pendingInvitation = randomUUID();
      const consumedInvitation = randomUUID();
      await client.query(
        "insert into sessions (id, expires_at, token, user_id) values ($1, now() + interval '1 day', $2, $3)",
        [randomUUID(), `synthetic-session-${randomUUID()}`, MEMBER.userId]
      );
      await client.query(
        "insert into development_emails (recipient, purpose, subject, action_url) values ($1, 'password-reset', 'Synthetic', 'http://127.0.0.1:3100/reset-password/synthetic')",
        [MEMBER.email]
      );
      await client.query(
        "insert into verifications (identifier, value, expires_at) values ('synthetic-verification', 'synthetic', now() + interval '1 hour')"
      );
      await client.query(
        "insert into invitations (id, email, token_hash, invited_by_user_id, expires_at) values ($1, 'pending-transfer@example.invalid', $2, $3, now() + interval '7 days')",
        [pendingInvitation, randomUUID().replaceAll("-", ""), ADMIN.userId]
      );
      await client.query(
        "insert into invitations (id, email, token_hash, invited_by_user_id, expires_at, consumed_at, consumed_by_user_id) values ($1, $2, $3, $4, now() + interval '7 days', now(), $5)",
        [
          consumedInvitation,
          MEMBER.email,
          randomUUID().replaceAll("-", ""),
          ADMIN.userId,
          MEMBER.userId
        ]
      );
      // M12b: a member with two-factor sign-in on (synthetic, not decryptable).
      await client.query(
        "insert into two_factors (user_id, secret, backup_codes, verified) values ($1, 'synthetic-secret', 'synthetic-codes', true)",
        [MEMBER.userId]
      );
      await client.query("update users set two_factor_enabled = true where id = $1", [
        MEMBER.userId
      ]);
      const usersWithoutFlags = async () =>
        (
          await client.query<{ checksum: string }>(
            "select md5(string_agg(concat_ws('|', id, email, name, role, email_verified, application_access_enabled, created_at), E'\\n' order by id)) as checksum from users"
          )
        ).rows[0]?.checksum;
      const usersBefore = await usersWithoutFlags();
      const before = await databaseReport(client);
      const result = await purgeAfterTransfer(client);
      expect(result.twoFactorSecrets).toBeGreaterThanOrEqual(1);
      expect(result.sessions).toBeGreaterThanOrEqual(1);
      expect(result.developmentEmails).toBeGreaterThanOrEqual(1);
      expect(result.verifications).toBeGreaterThanOrEqual(1);
      expect(result.invitations).toBeGreaterThanOrEqual(1);
      const after = await databaseReport(client);
      for (const table of ["sessions", "development_emails", "verifications", "two_factors"])
        expect(after.tables[table]).toBe(0);
      const flagged = await client.query("select 1 from users where two_factor_enabled");
      expect(flagged.rowCount).toBe(0);
      expect(await usersWithoutFlags()).toBe(usersBefore);
      const invitations = await client.query<{ id: string }>("select id from invitations");
      expect(invitations.rows.map(({ id }) => id)).toContain(consumedInvitation);
      expect(invitations.rows.map(({ id }) => id)).not.toContain(pendingInvitation);
      // Everything else is exactly as it was.
      for (const [table, count] of Object.entries(before.tables))
        if (
          ![
            "sessions",
            "development_emails",
            "verifications",
            "invitations",
            "two_factors"
          ].includes(table)
        )
          expect(after.tables[table], table).toBe(count);
      // Only the two-factor flags (and their `updated_at`) of `users` changed.
      expect({ ...after.checksums, users: "" }).toEqual({ ...before.checksums, users: "" });
    } finally {
      await client.end();
    }
  });
});
