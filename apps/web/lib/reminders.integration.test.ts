import { randomUUID } from "node:crypto";

import {
  OperationsStatusRepository,
  ReminderRunRepository,
  ReminderSettingsRepository,
  createDatabase
} from "@mboard/db";
import type { ApplicationPrincipal } from "@mboard/domain";
import { EmailDeliveryError, type OutgoingEmail } from "@mboard/integrations/email";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startWorker } from "../../worker/src/index";
import { remindersForClaim, runReminderPass } from "../../worker/src/reminders";

/*
 * Milestone 12d (ADR-028) end to end on the guarded mboard_test: the worker's daily pass through
 * the real repositories and database functions with a stubbed sender, the preferences and preview
 * routes, grants and RLS. The clock is passed in, so every date is fixed. Other test files' users
 * also get (stubbed) emails in a pass; each test looks only at its own synthetic users.
 */

const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));
vi.mock("@/lib/server/session", () => session);

const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const workerUrl = process.env.DATABASE_WORKER_URL;
if (process.env.APP_ENV !== "test") throw new Error("Reminder integration requires APP_ENV=test.");
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Reminder integration requires the guarded mboard_test database.");
if (!workerUrl || new URL(workerUrl).username !== "mboard_test_worker")
  throw new Error("Reminder integration requires the dedicated test worker role.");

const { database } = await import("@/lib/server/database");
const { getServerEnvironment } = await import("@/lib/server/env");
const { sendReminderPreview } = await import("@/lib/server/reminder-preview");
const preferencesRoute = await import("@/app/api/v1/reminder-preferences/route");
const previewRoute = await import("@/app/api/v1/reminder-preferences/preview/route");
const adminRoute = await import("@/app/api/v1/admin/overview/route");

const administrative = createDatabase(migrationUrl);
const worker = createDatabase(workerUrl);
const secondWorker = createDatabase(workerUrl);
const runs = new ReminderRunRepository(worker.db);
const settings = new ReminderSettingsRepository(database.db);
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;

const DAY = "2026-12-26";
/** 08:00 in Tallinn on DAY, plus minutes. */
const at = (minutes = 0, day = DAY) =>
  new Date(new Date(`${day}T06:00:00Z`).getTime() + minutes * 60_000);

const rows = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;

async function createUser(
  overrides: { access?: boolean; verified?: boolean; role?: "member" | "administrator" } = {}
): Promise<ApplicationPrincipal> {
  const userId = randomUUID();
  const email = `reminders-${userId}@example.invalid`;
  const role = overrides.role ?? "member";
  await rows(
    "insert into users (id, name, email, email_verified, application_access_enabled, role) values ($1, 'Synthetic reminders', $2, $3, $4, $5)",
    [userId, email, overrides.verified ?? true, overrides.access ?? true, role]
  );
  return { userId, email, role };
}

async function createVehicle(owner: ApplicationPrincipal, model: string, km: number | null = null) {
  const vehicleId = randomUUID();
  await rows("insert into vehicles (id, owner_id, model) values ($1, $2, $3)", [
    vehicleId,
    owner.userId,
    model
  ]);
  if (km !== null) await addReading(owner, vehicleId, km, "2026-12-01T10:00:00Z");
  return vehicleId;
}

const addReading = (owner: ApplicationPrincipal, vehicleId: string, km: number, when: string) =>
  rows(
    "insert into odometer_readings (owner_id, created_by_user_id, vehicle_id, km, measured_at, provenance, review_status) values ($1, $1, $2, $3, $4, 'manual', 'accepted')",
    [owner.userId, vehicleId, km, when]
  );

/** Every 12 months or 10,000 km from the baseline. */
async function createSchedule(
  owner: ApplicationPrincipal,
  vehicleId: string,
  key: string,
  baselineOn: string,
  baselineKm: number | null = null
) {
  const id = randomUUID();
  await rows(
    "insert into maintenance_schedules (id, owner_id, vehicle_id, catalogue_key, interval_months, interval_km, baseline_on, baseline_km) values ($1, $2, $3, $4, 12, $5, $6, $7)",
    [id, owner.userId, vehicleId, key, baselineKm === null ? null : 10_000, baselineOn, baselineKm]
  );
  return id;
}

async function createItem(
  owner: ApplicationPrincipal,
  vehicleId: string,
  title: string,
  deadlineOn: string,
  status = "open"
) {
  const id = randomUUID();
  await rows(
    "insert into action_items (id, owner_id, vehicle_id, kind, title, status, priority, deadline_on, completed_at, idempotency_key) values ($1, $2, $3, 'task', $4, $5::action_item_status, 'medium', $6, case when $5 = 'completed' then now() end, gen_random_uuid())",
    [id, owner.userId, vehicleId, title, status, deadlineOn]
  );
  return id;
}

async function breakConnection(owner: ApplicationPrincipal, vehicleId: string) {
  const id = randomUUID();
  await rows(
    "insert into bmw_connections (id, owner_id, provider_mode, status, state_version, updated_at) values ($1, $2, 'mock', 'reauthorization_required', 4, '2026-12-25T20:00:00Z')",
    [id, owner.userId]
  );
  await rows(
    "insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, enabled, verified_at) values ($1, $2, 'mock', $3, $4, true, now())",
    [
      owner.userId,
      vehicleId,
      id,
      `WBSTEST${randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`
    ]
  );
  return id;
}

type Sent = { to: string; subject: string; text: string; key: string; repeats: boolean };

/** A stand-in for Resend: records every accepted message; `refuse` decides the failures. */
function mailbox(refuse?: (message: OutgoingEmail) => Error | null) {
  const sent: Sent[] = [];
  const deliver = async (message: OutgoingEmail) => {
    const error = refuse?.(message);
    if (error) throw error;
    sent.push({
      to: message.to,
      subject: message.email.subject,
      text: message.email.text,
      key: message.idempotencyKey ?? "",
      repeats: message.repeatsEarlierAttempt === true
    });
  };
  return {
    deliver,
    of: (owner: ApplicationPrincipal) => sent.filter(({ to }) => to === owner.email)
  };
}

const pass = (
  now: Date,
  deliver: (message: OutgoingEmail) => Promise<void>,
  repository: Parameters<typeof runReminderPass>[0]["repository"] = runs
) =>
  runReminderPass({
    repository,
    deliver,
    appBaseUrl: "https://mboard.example.invalid",
    now: () => now,
    log: () => undefined
  });

const digestOf = async (owner: ApplicationPrincipal, day = DAY) =>
  (
    await rows<{ status: string; attempts: number; failure_code: string | null }>(
      "select status, attempts, failure_code from reminder_digests where owner_id = $1 and digest_on = $2",
      [owner.userId, day]
    )
  )[0];
const kindsOf = async (owner: ApplicationPrincipal) =>
  (
    await rows<{ kind: string }>(
      "select kind from reminder_records where owner_id = $1 order by kind, created_at",
      [owner.userId]
    )
  ).map(({ kind }) => kind);
const lines = (message: Sent | undefined) =>
  (message?.text.split("\n") ?? []).filter((line) => line.startsWith("- "));

const sqlState = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: unknown) => (error as { code?: string }).code ?? "unknown"
  );

beforeEach(() => session.currentPrincipal.mockReset());
afterAll(async () => {
  await Promise.all([administrative.pool.end(), worker.pool.end(), secondWorker.pool.end()]);
});

describe("the daily reminder email", () => {
  it("sends one email with everything already due on the first run, then nothing twice", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic M2", 59_200);
    await createSchedule(owner, car, "cabin_filter", "2025-09-23");
    await createSchedule(owner, car, "brake_fluid", "2025-12-20");
    await createSchedule(owner, car, "engine_oil_filter", "2026-10-01", 50_000);
    await createSchedule(owner, car, "air_filter", "2026-11-01");
    const task = await createItem(owner, car, "Replace the wiper", "2027-01-01");
    await createItem(owner, car, "Done already", "2026-12-26", "completed");
    await breakConnection(owner, car);
    const mail = mailbox();

    // Before 08:00 nothing happens at all.
    await pass(at(-1), mail.deliver);
    expect(mail.of(owner)).toEqual([]);
    expect(await digestOf(owner)).toBeUndefined();

    await pass(at(), mail.deliver);
    await pass(at(1), mail.deliver);
    await pass(at(600), mail.deliver);
    const [message, ...more] = mail.of(owner);
    expect(more).toEqual([]);
    expect(message?.subject).toBe("MBoard: 5 reminders for Synthetic M2");
    expect(lines(message).sort()).toEqual([
      "- BMW connection needs you to sign in again",
      "- Brake fluid · overdue since 20 Dec 2026",
      "- Cabin filter · overdue since 23 Sept 2026",
      "- Engine oil and filter · due in 800 km or by 1 Oct 2027",
      "- Replace the wiper · deadline 1 Jan 2027"
    ]);
    expect(message?.text).toContain(`https://mboard.example.invalid/maintenance?item=${task}`);
    expect(await digestOf(owner)).toEqual({ status: "sent", attempts: 1, failure_code: null });

    // The next days: only the BMW follow-up (day 3) and the deadline day are new.
    const days = ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-01"];
    for (const day of days) await pass(at(0, day), mail.deliver);
    expect(mail.of(owner).slice(1).map(lines)).toEqual([
      ["- BMW connection still needs you to sign in again"],
      ["- Replace the wiper · deadline today, 1 Jan 2027"]
    ]);
    expect((await digestOf(owner, "2026-12-27"))?.status).toBe("nothing");
  });

  it("starts a new cycle when the work is logged, with the newest accepted odometer", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic cycle", 59_500);
    const schedule = await createSchedule(owner, car, "engine_oil_filter", "2026-06-01", 50_000);
    const mail = mailbox();
    await pass(at(), mail.deliver);
    const eventId = randomUUID();
    await rows(
      "insert into service_events (id, owner_id, vehicle_id, occurred_on, odometer_km, odometer_precision, idempotency_key) values ($1, $2, $3, '2026-12-27', 60000, 'exact', gen_random_uuid())",
      [eventId, owner.userId, car]
    );
    await rows(
      "insert into service_event_work_items (owner_id, vehicle_id, event_id, position, description, schedule_id, performed) values ($1, $2, $3, 0, 'Synthetic oil', $4, true)",
      [owner.userId, car, eventId, schedule]
    );
    await addReading(owner, car, 60_100, "2026-12-27T10:00:00Z");
    await pass(at(0, "2026-12-28"), mail.deliver);
    expect(mail.of(owner)).toHaveLength(1);
    await addReading(owner, car, 69_000, "2027-02-01T10:00:00Z");
    await pass(at(0, "2027-02-02"), mail.deliver);
    await addReading(owner, car, 70_000, "2027-02-10T10:00:00Z");
    await pass(at(0, "2027-02-11"), mail.deliver);
    expect(mail.of(owner).map(lines)).toEqual([
      ["- Engine oil and filter · due in 500 km or by 1 Jun 2027"],
      ["- Engine oil and filter · due in 1,000 km or by 27 Dec 2027"],
      ["- Engine oil and filter · due now"]
    ]);
  });

  it("keeps to one email under two concurrent workers", async () => {
    const owners = await Promise.all(Array.from({ length: 4 }, () => createUser()));
    for (const owner of owners) {
      const car = await createVehicle(owner, "Synthetic race");
      await createItem(owner, car, "Race item", DAY);
    }
    const mail = mailbox();
    const other = new ReminderRunRepository(secondWorker.db);
    await Promise.all([
      pass(at(), mail.deliver),
      pass(at(), mail.deliver, other),
      pass(at(), mail.deliver)
    ]);
    // A user another worker held for a moment is looked at again a minute later.
    await pass(at(1), mail.deliver);
    for (const owner of owners) {
      expect(mail.of(owner)).toHaveLength(1);
      expect(await kindsOf(owner)).toEqual(["deadline_due"]);
      expect(await digestOf(owner)).toMatchObject({ status: "sent", attempts: 1 });
    }
  });

  it("repeats a crashed attempt the same day with the same delivery key", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic crash");
    await createItem(owner, car, "Crash item", DAY);
    const others = (
      await rows<{ id: string }>("select id from users where id <> $1", [owner.userId])
    ).map(({ id }) => id);
    // The worker stops after the claim committed: maybe before, maybe after the send.
    const crashed = await runs.claimNext({ day: DAY, now: at(), skipOwnerIds: others }, (claim) =>
      remindersForClaim(claim, DAY)
    );
    expect(crashed?.reminders).toHaveLength(1);
    expect(await digestOf(owner)).toMatchObject({ status: "claimed", attempts: 1 });
    expect(await kindsOf(owner)).toEqual(["deadline_due"]);

    // New work meanwhile stays out of the repeated email: it waits for tomorrow's.
    await createItem(owner, car, "Later item", DAY);
    const mail = mailbox();
    await pass(at(4), mail.deliver);
    expect(mail.of(owner)).toEqual([]);
    await pass(at(5), mail.deliver);
    await pass(at(30), mail.deliver);
    expect(mail.of(owner)).toMatchObject([
      { key: `mboard-reminders-${crashed?.claim.deliveryKey}`, repeats: true }
    ]);
    expect(lines(mail.of(owner)[0])).toEqual(["- Crash item · deadline today, 26 Dec 2026"]);
    expect(await digestOf(owner)).toMatchObject({ status: "sent", attempts: 2 });
    // The crashed worker comes back: its claim is gone, so it can't change the result.
    expect(
      await runs.finish(crashed!.claim, { status: "failed", failureCode: "email_network" }, at(31))
    ).toBe(false);
    expect(await kindsOf(owner)).toEqual(["deadline_due"]);
    await pass(at(0, "2026-12-27"), mail.deliver);
    expect(lines(mail.of(owner)[1])).toEqual(["- Later item · deadline was 26 Dec 2026"]);
  });

  it("retries a refused email later the same day without duplicate lines", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic refused");
    await createItem(owner, car, "Refused item", DAY);
    let refusals = 1;
    const keys: string[] = [];
    const mail = mailbox((message) => {
      if (message.to !== owner.email) return null;
      keys.push(message.idempotencyKey ?? "");
      return refusals-- > 0 ? new EmailDeliveryError(422, "refused") : null;
    });
    await pass(at(), mail.deliver);
    expect(await digestOf(owner)).toEqual({
      status: "failed",
      attempts: 1,
      failure_code: "email_http_422"
    });
    expect(await kindsOf(owner)).toEqual([]);
    await pass(at(14), mail.deliver);
    expect(keys).toHaveLength(1);
    await pass(at(15), mail.deliver);
    await pass(at(60), mail.deliver);
    expect(mail.of(owner).map(lines)).toEqual([["- Refused item · deadline today, 26 Dec 2026"]]);
    expect(new Set(keys).size).toBe(2);
    expect(await kindsOf(owner)).toEqual(["deadline_due"]);
    expect(await digestOf(owner)).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("carries a day of refusals over to the next day's email, never a late one", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic outage");
    await createItem(owner, car, "Outage item", DAY);
    let attempts = 0;
    const down = mailbox((message) => {
      if (message.to === owner.email) attempts += 1;
      return new EmailDeliveryError("network", "refused");
    });
    for (let minutes = 0; minutes < 15 * 60; minutes += 15) await pass(at(minutes), down.deliver);
    // 08:00, then after 15, 30, 60, 120 and 240 minutes.
    expect(attempts).toBe(6);
    expect(await kindsOf(owner)).toEqual([]);
    const mail = mailbox();
    await pass(at(-60, "2026-12-27"), mail.deliver);
    expect(mail.of(owner)).toEqual([]);
    await pass(at(0, "2026-12-27"), mail.deliver);
    expect(mail.of(owner).map(lines)).toEqual([["- Outage item · deadline was 26 Dec 2026"]]);
  }, 60_000);

  it("never sends a possibly delivered email again on another day", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic uncertain");
    await createItem(owner, car, "Uncertain item", DAY);
    const keys: string[] = [];
    const timeout = mailbox((message) => {
      if (message.to === owner.email) keys.push(message.idempotencyKey ?? "");
      return message.to === owner.email ? new EmailDeliveryError("network", "uncertain") : null;
    });
    await pass(at(), timeout.deliver);
    await pass(at(15), timeout.deliver);
    expect(await digestOf(owner)).toMatchObject({ status: "uncertain", attempts: 2 });
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(await kindsOf(owner)).toEqual(["deadline_due"]);
    const mail = mailbox();
    await pass(at(0, "2026-12-27"), mail.deliver);
    expect(mail.of(owner)).toEqual([]);
  });

  it("leaves out archived vehicles, other owners and users without access", async () => {
    const [owner, other, noAccess, unverified] = await Promise.all([
      createUser(),
      createUser(),
      createUser({ access: false }),
      createUser({ verified: false })
    ]);
    for (const user of [owner, other, noAccess, unverified]) {
      const car = await createVehicle(user, `Car of ${user.userId.slice(0, 8)}`);
      await createItem(user, car, `Item of ${user.userId.slice(0, 8)}`, DAY);
    }
    const second = await createVehicle(owner, "Synthetic second");
    await createItem(owner, second, "Second item", DAY);
    const archived = await createVehicle(owner, "Synthetic archived");
    await createItem(owner, archived, "Archived item", DAY);
    await breakConnection(owner, archived);
    await rows("update vehicles set archived_at = now() where id = $1", [archived]);
    const mail = mailbox();
    await pass(at(), mail.deliver);
    expect(mail.of(noAccess)).toEqual([]);
    expect(mail.of(unverified)).toEqual([]);
    expect(await digestOf(noAccess)).toBeUndefined();
    const [message] = mail.of(owner);
    expect(message?.subject).toBe("MBoard: 2 reminders for 2 vehicles");
    expect(message?.text).not.toContain(other.userId.slice(0, 8));
    expect(message?.text).not.toMatch(/archived|BMW/i);
    expect(lines(mail.of(other)[0])).toHaveLength(1);
  });
});

describe("a BMW sign-in that isn't finished (M12f)", () => {
  /** A connection in this state since the given time, with a sign-in started for the car. */
  async function startedSignIn(
    owner: ApplicationPrincipal,
    vehicleId: string,
    status: string,
    changedAt: Date
  ) {
    const id = randomUUID();
    await rows(
      "insert into bmw_connections (id, owner_id, provider_mode, status, state_version, status_changed_at) values ($1, $2, 'personal', $3::bmw_connection_status, 2, $4)",
      [id, owner.userId, status, changedAt]
    );
    await rows(
      "insert into bmw_authorization_attempts (owner_id, connection_id, intended_vehicle_id, status, verification_uri, poll_interval_seconds, next_poll_at, expected_connection_state_version, expires_at) values ($1, $2, $3, 'expired', 'https://customer.bmwgroup.com/device', 5, $4, 0, $4)",
      [owner.userId, id, vehicleId, changedAt]
    );
    return id;
  }
  // reminder_facts compares with the database's own clock.
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

  it.each(["authorization_pending", "mapping_required"])(
    "is mentioned once and once more after three days (%s)",
    async (status) => {
      const owner = await createUser();
      const car = await createVehicle(owner, "Synthetic unfinished");
      const id = await startedSignIn(owner, car, status, hoursAgo(2));
      const mail = mailbox();
      const days = ["2026-12-27", "2026-12-28", "2026-12-30", "2027-01-05"];
      for (const day of days) await pass(new Date(`${day}T07:00:00Z`), mail.deliver);
      expect(mail.of(owner).map((message) => lines(message)[0])).toEqual([
        expect.stringContaining("BMW sign-in not finished"),
        expect.stringContaining("BMW sign-in still not finished")
      ]);
      expect(await kindsOf(owner)).toEqual([
        "bmw_sign_in_unfinished",
        "bmw_sign_in_unfinished_followup"
      ]);
      // A refusal afterwards is a different message, so it isn't swallowed by the earlier one.
      await rows("update bmw_connections set status = 'reauthorization_required' where id = $1", [
        id
      ]);
      await rows(
        "insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, enabled, verified_at) values ($1, $2, 'personal', $3, 'WBADUMMY000000001', true, now())",
        [owner.userId, car, id]
      );
      await pass(new Date("2027-01-06T07:00:00Z"), mail.deliver);
      expect(lines(mail.of(owner)[2])[0]).toContain("BMW connection needs you to sign in again");
    }
  );

  it("isn't mentioned within the first hour, after finishing or after a disconnect", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic quick");
    const id = await startedSignIn(owner, car, "authorization_pending", hoursAgo(0.5));
    const mail = mailbox();
    await pass(at(), mail.deliver);
    for (const status of ["ready", "disconnected"]) {
      await rows(
        "update bmw_connections set status = $2::bmw_connection_status, status_changed_at = $3 where id = $1",
        [id, status, hoursAgo(5)]
      );
      await pass(new Date("2026-12-28T07:00:00Z"), mail.deliver);
    }
    expect(mail.of(owner)).toEqual([]);
  });
});

describe("the switches", () => {
  it("stop a type from the next run and don't send what was missed", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic switches", 59_500);
    await createSchedule(owner, car, "engine_oil_filter", "2026-06-01", 50_000);
    const item = await createItem(owner, car, "Switch item", "2027-01-05");
    await settings.update(owner.userId, { maintenance: false, deadlines: false }, at(-30));
    const mail = mailbox();
    await pass(at(), mail.deliver);
    expect(mail.of(owner)).toEqual([]);

    // Both come back after the run: the missed "coming up" stays silent, "due" still arrives.
    await pass(at(0, "2026-12-29"), mail.deliver);
    await settings.update(
      owner.userId,
      { maintenance: true, deadlines: true },
      at(60, "2026-12-29")
    );
    expect(await kindsOf(owner)).toEqual(["deadline_approaching", "maintenance_approaching"]);
    await pass(at(0, "2026-12-30"), mail.deliver);
    expect(mail.of(owner)).toEqual([]);
    await addReading(owner, car, 60_000, "2027-01-04T10:00:00Z");
    await pass(at(0, "2027-01-05"), mail.deliver);
    expect(mail.of(owner).map((message) => lines(message).length)).toEqual([2]);
    expect(mail.of(owner)[0]?.text).toContain(item);
  });

  it("change nothing when a type is off only between two runs", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic toggle");
    await createItem(owner, car, "Toggle item", DAY);
    await settings.update(owner.userId, { deadlines: false }, at(-120));
    await settings.update(owner.userId, { deadlines: true }, at(-60));
    expect(await kindsOf(owner)).toEqual([]);
    const mail = mailbox();
    await pass(at(), mail.deliver);
    expect(mail.of(owner)).toHaveLength(1);
  });
});

describe("the preferences and preview routes", () => {
  const request = (
    method: "GET" | "PATCH" | "POST",
    body?: unknown,
    from: string | null = origin
  ) =>
    new Request(`${origin}/api/v1/reminder-preferences`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(from ? { origin: from } : {})
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });

  it("read and change only the signed-in user's own switches, with an audit row", async () => {
    const [owner, other] = await Promise.all([createUser(), createUser()]);
    session.currentPrincipal.mockResolvedValue(owner);
    const all = { maintenance: true, deadlines: true, bmw: true };
    expect(await (await preferencesRoute.GET(request("GET"))).json()).toEqual({ data: all });
    const changed = await preferencesRoute.PATCH(request("PATCH", { bmw: false }));
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ data: { ...all, bmw: false } });
    expect(await settings.preferences(owner.userId)).toEqual({ ...all, bmw: false });
    expect(await settings.preferences(other.userId)).toEqual(all);
    // The same value again changes and audits nothing.
    await preferencesRoute.PATCH(request("PATCH", { bmw: false }));
    expect(
      await rows("select action, safe_summary from audit_records where owner_id = $1", [
        owner.userId
      ])
    ).toEqual([
      {
        action: "account.reminders_changed",
        safe_summary: "Owner changed email reminders (bmw: off)."
      }
    ]);
  });

  it("refuse a foreign origin, bad input and a visitor", async () => {
    const owner = await createUser();
    session.currentPrincipal.mockResolvedValue(owner);
    for (const from of [null, "https://evil.example.invalid"]) {
      expect((await preferencesRoute.PATCH(request("PATCH", { bmw: false }, from))).status).toBe(
        403
      );
      expect((await previewRoute.POST(request("POST", undefined, from))).status).toBe(403);
    }
    for (const body of [{}, { bmw: "no" }, { ownerId: randomUUID(), bmw: false }, []])
      expect((await preferencesRoute.PATCH(request("PATCH", body))).status).toBe(400);
    session.currentPrincipal.mockResolvedValue(null);
    expect((await preferencesRoute.GET(request("GET"))).status).toBe(401);
    expect((await previewRoute.POST(request("POST"))).status).toBe(401);
  });

  it("send three previews a day to the user's own address and record nothing", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic preview");
    await createItem(owner, car, "Preview item", DAY);
    session.currentPrincipal.mockResolvedValue(owner);
    const captured = () =>
      rows<{ subject: string; body_text: string; purpose: string }>(
        "select subject, body_text, purpose from development_emails where recipient = $1 order by created_at",
        [owner.email]
      );

    expect(await sendReminderPreview(owner, at(-120))).toEqual({ ok: true, empty: false });
    expect(await kindsOf(owner)).toEqual([]);
    expect(await digestOf(owner)).toBeUndefined();
    // After the day's real email the preview still shows what it said.
    const mail = mailbox();
    await pass(at(), mail.deliver);
    expect(await sendReminderPreview(owner, at(1))).toEqual({ ok: true, empty: false });
    // An hour before local midnight is still the same day; after it a new one starts.
    expect(await sendReminderPreview(owner, new Date("2026-12-26T21:00:00Z"))).toMatchObject({
      ok: true
    });
    expect(await sendReminderPreview(owner, new Date("2026-12-26T21:59:00Z"))).toEqual({
      ok: false,
      error: "limit"
    });
    expect(await captured()).toHaveLength(3);
    expect(await sendReminderPreview(owner, new Date("2026-12-26T22:01:00Z"))).toEqual({
      ok: true,
      empty: true
    });
    const messages = await captured();
    expect(messages[0]).toMatchObject({
      subject: "MBoard: 1 reminder for Synthetic preview",
      purpose: "reminder-preview"
    });
    expect(messages[1]?.body_text).toBe(messages[0]?.body_text);
    expect(messages[3]?.body_text).toContain("Nothing to remind you about today.");
    expect(mail.of(owner)).toHaveLength(1);
  });

  it("answer 429 with a message when the day's previews are used up", async () => {
    const owner = await createUser();
    session.currentPrincipal.mockResolvedValue(owner);
    const statuses: number[] = [];
    let last: unknown;
    for (let turn = 0; turn < 4; turn += 1) {
      const response = await previewRoute.POST(request("POST"));
      statuses.push(response.status);
      last = await response.json();
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(last).toEqual({
      error: {
        code: "preview_limit",
        message: "You can send 3 previews a day. Try again tomorrow."
      }
    });
  });
});

describe("migration 0023: rights", () => {
  it("lets the worker use its functions and read nothing else", async () => {
    for (const statement of [
      "select 1 from reminder_preferences",
      "select 1 from reminder_digests",
      "select 1 from reminder_records",
      "select 1 from users",
      "select 1 from maintenance_schedules",
      "select 1 from service_events",
      "select 1 from action_items",
      "select 1 from development_emails",
      "select public.reminder_facts()",
      "delete from reminder_records"
    ])
      expect(await sqlState(worker.pool.query(statement)), statement).toBe("42501");
  });

  it("lets the web read records, silence reminders and nothing more", async () => {
    const [owner, other] = await Promise.all([createUser(), createUser()]);
    const car = await createVehicle(owner, "Synthetic rights");
    await createItem(owner, car, "Rights item", DAY);
    await pass(at(), mailbox().deliver);
    await settings.update(owner.userId, { bmw: false }, at());
    for (const statement of [
      "select 1 from reminder_digests",
      "update reminder_records set recorded_on = '2026-01-01'",
      "delete from reminder_records",
      "delete from reminder_preferences",
      `insert into reminder_records (owner_id, vehicle_id, kind, subject_id, cycle_key, recorded_on, digest_id) values ('${owner.userId}', '${car}', 'deadline_due', gen_random_uuid(), 'on:1', '2026-01-01', null)`,
      `select public.claim_reminder_digest('${DAY}', now(), '{}')`,
      "select public.record_reminder_digest(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '[]')",
      "select public.finish_reminder_digest(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'sent', null, now())",
      `select public.record_reminder_run('${DAY}', now(), 1, null)`
    ])
      expect(await sqlState(database.pool.query(statement)), statement).toBe("42501");

    const visible = async (as: string | null) => {
      const client = await database.pool.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('mboard.owner_id', $1, true)", [as ?? ""]);
        const found = await client.query<{ records: number; preferences: number; facts: string }>(
          "select (select count(*)::int from reminder_records) as records, (select count(*)::int from reminder_preferences) as preferences, reminder_facts()::text as facts"
        );
        const { facts, ...counts } = found.rows[0]!;
        return { ...counts, item: facts.includes("Rights item") };
      } finally {
        await client.query("rollback");
        client.release();
      }
    };
    expect(await visible(owner.userId)).toEqual({ records: 1, preferences: 1, item: true });
    expect(await visible(other.userId)).toEqual({ records: 0, preferences: 0, item: false });
    expect(await visible(null)).toEqual({ records: 0, preferences: 0, item: false });
  });

  it("refuses a record without the held claim and restores the caller's context", async () => {
    expect(
      await sqlState(
        worker.pool.query(
          "select public.record_reminder_digest(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '[]')"
        )
      )
    ).toBe("MB409");
    const client = await worker.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('mboard.owner_id', 'synthetic-before', true)");
      await client.query("select public.claim_reminder_digest('2031-01-01', now(), '{}')");
      const after = await client.query<{ owner: string }>(
        "select current_setting('mboard.owner_id') as owner"
      );
      expect(after.rows[0]?.owner).toBe("synthetic-before");
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

describe("Administration → Health and the worker process", () => {
  it("records the day's emails and failures for administrators", async () => {
    const admin = await createUser({ role: "administrator" });
    session.currentPrincipal.mockResolvedValue(admin);
    const health = async () => {
      const body = (await (await adminRoute.GET()).json()) as {
        data: { health: { reminders: Record<string, unknown> } };
      };
      return body.data.health.reminders;
    };
    const day = "2027-05-10";
    const eight = new Date(`${day}T05:00:00Z`);
    const later = new Date(eight.getTime() + 15 * 60_000);
    await runs.recordRun({ day, now: eight, sent: 2, failureCode: "email_http_422" });
    expect(await health()).toMatchObject({
      lastFailureAt: eight.toISOString(),
      emailsSent: 2
    });
    await runs.recordRun({ day, now: later, sent: 1, failureCode: null });
    expect(await health()).toMatchObject({ lastSuccessAt: later.toISOString(), emailsSent: 3 });
    // A later pass without an email keeps the time of the last one.
    await runs.recordRun({
      day,
      now: new Date(later.getTime() + 3_600_000),
      sent: 0,
      failureCode: null
    });
    expect(await health()).toMatchObject({ lastSuccessAt: later.toISOString(), emailsSent: 3 });
    expect(JSON.stringify(await health())).not.toContain("email_http");
    await runs.recordRun({
      day: "2027-05-11",
      now: new Date("2027-05-11T05:00:00Z"),
      sent: 0,
      failureCode: null
    });
    expect(await health()).toMatchObject({
      lastSuccessAt: "2027-05-11T05:00:00.000Z",
      emailsSent: 0
    });
    const status = await new OperationsStatusRepository(database.db).read();
    expect(status.reminders.failureCode).toBeNull();
  });

  it("captures the email from the real worker process in tests", async () => {
    const owner = await createUser();
    const car = await createVehicle(owner, "Synthetic process");
    await createItem(owner, car, "Process item", DAY);
    const abort = new AbortController();
    const stopped = startWorker(
      {
        APP_ENV: "test",
        DATABASE_WORKER_URL: workerUrl,
        APP_BASE_URL: "http://127.0.0.1:3100",
        EMAIL_DELIVERY_MODE: "capture",
        EMAIL_FROM: "MBoard Test <no-reply@mboard.local>"
      },
      { signal: abort.signal, idlePollMs: 50, now: () => at() }
    );
    const captured = () =>
      rows<{ purpose: string; body_text: string }>(
        "select purpose, body_text from development_emails where recipient = $1",
        [owner.email]
      );
    try {
      await vi.waitFor(async () => expect(await captured()).toHaveLength(1), {
        timeout: 10_000,
        interval: 100
      });
    } finally {
      abort.abort();
      await stopped;
    }
    const [message] = await captured();
    expect(message?.purpose).toBe("reminders");
    expect(message?.body_text).toContain("- Process item · deadline today, 26 Dec 2026");
    expect(await digestOf(owner)).toMatchObject({ status: "sent" });
  });
});
