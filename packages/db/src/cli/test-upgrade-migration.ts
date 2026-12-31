import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import { createDatabase } from "../client";
import { readDatabaseEnvironment } from "../config";
import { waitForDatabase } from "./wait";

const environment = readDatabaseEnvironment();
const connectionString = environment.DATABASE_MIGRATION_URL;
if (
  environment.APP_ENV !== "test" ||
  !connectionString ||
  new URL(connectionString).pathname !== "/mboard_test"
) {
  throw new Error("Upgrade migration test is restricted to the exact mboard_test database.");
}

await waitForDatabase(connectionString);
const administrativePool = new Pool({ connectionString, max: 1 });
const migrations = resolve(import.meta.dirname, "../../migrations");
const baseline = await mkdtemp(join(tmpdir(), "mboard-baseline-migrations-"));
try {
  const identity = await administrativePool.query<{ current_database: string }>(
    "select current_database()"
  );
  if (identity.rows[0]?.current_database !== "mboard_test")
    throw new Error("Upgrade migration test database identity mismatch.");
  await administrativePool.query(
    "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
  );
  await mkdir(join(baseline, "meta"));
  for (const filename of [
    "0000_thin_ricochet.sql",
    "0001_complete_bucky.sql",
    "0002_magical_bastion.sql"
  ]) {
    await copyFile(join(migrations, filename), join(baseline, filename));
  }
  const journal = JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
    entries: Array<{ idx: number }>;
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 2);
  await writeFile(join(baseline, "meta", "_journal.json"), JSON.stringify(journal));

  const baselineDatabase = createDatabase(connectionString);
  try {
    await migrate(baselineDatabase.db, { migrationsFolder: baseline });
  } finally {
    await baselineDatabase.pool.end();
  }

  const ownerId = randomUUID();
  const vehicleId = randomUUID();
  const readingId = randomUUID();
  await administrativePool.query(
    "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic Upgrade Owner', 'upgrade-owner@example.invalid', true, true)",
    [ownerId]
  );
  await administrativePool.query(
    "insert into vehicles (id, owner_id, nickname, model) values ($1, $2, 'Legacy nickname', null)",
    [vehicleId, ownerId]
  );
  await administrativePool.query(
    "insert into odometer_readings (id, owner_id, vehicle_id, km, measured_at, provenance, created_by_user_id) values ($1, $2, $3, 12345, '2026-01-01T10:00:00Z', 'manual', $2)",
    [readingId, ownerId, vehicleId]
  );

  const currentDatabase = createDatabase(connectionString);
  try {
    await migrate(currentDatabase.db, { migrationsFolder: migrations })
      .then(() => {
        throw new Error("Migration unexpectedly accepted a missing vehicle model.");
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error) || !error.message.includes("Vehicle model preflight failed"))
          throw error;
      });
  } finally {
    await currentDatabase.pool.end();
  }

  await administrativePool.query("update vehicles set model = 'Synthetic Model' where id = $1", [
    vehicleId
  ]);
  const retryDatabase = createDatabase(connectionString);
  try {
    await migrate(retryDatabase.db, { migrationsFolder: migrations });
  } finally {
    await retryDatabase.pool.end();
  }
  const preserved = await administrativePool.query<{
    id: string;
    owner_id: string;
    model: string;
    odometer_id: string;
  }>(
    "select v.id, v.owner_id, v.model, o.id as odometer_id from vehicles v join odometer_readings o on o.owner_id = v.owner_id and o.vehicle_id = v.id where v.id = $1",
    [vehicleId]
  );
  if (
    preserved.rows[0]?.id !== vehicleId ||
    preserved.rows[0]?.owner_id !== ownerId ||
    preserved.rows[0]?.model !== "Synthetic Model" ||
    preserved.rows[0]?.odometer_id !== readingId
  ) {
    throw new Error("Vehicle identity migration did not preserve synthetic relationships.");
  }
  const nicknameColumn = await administrativePool.query(
    "select 1 from information_schema.columns where table_schema = 'public' and table_name = 'vehicles' and column_name = 'nickname'"
  );
  if (nicknameColumn.rowCount !== 0) throw new Error("Vehicle nickname column still exists.");
  process.stdout.write(
    "Verified guarded upgrade migration preflight, nickname removal, and relationship preservation.\n"
  );

  await verifyMilestone5aUpgrade();
  await verifyMilestone5bUpgrade();
  await verifyMilestone5cUpgrade();
  await verifyMilestone6Upgrade();
  await verifyMilestone7Upgrade();
  await verifyMilestone9Upgrade();
  await verifyMilestone10aUpgrade();
  await verifyMilestone10bUpgrade();
  await verifyMilestone10bLocationUpgrade();
  await verifyMilestone11aUpgrade();
  await verifyMilestone11bUpgrade();
  await verifyMilestone12aUpgrade();
  await verifyMilestone12bUpgrade();
  await verifyMilestone12dUpgrade();
  await verifyMilestone12fUpgrade();
  await verifyMilestone12gUpgrade();
  await verifyMilestone12hUpgrade();
  await verifyMilestone12iUpgrade();
} finally {
  await administrativePool.end();
  await rm(baseline, { recursive: true, force: true });
}

/**
 * Milestone 5a upgrade: apply the applied history 0000–0009, seed synthetic vehicle, odometer
 * and telemetry rows, then apply the current forward migrations and verify every row survives
 * unchanged while the new maintenance tables arrive with forced RLS.
 */
async function verifyMilestone5aUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0009-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 9);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const readingId = randomUUID();
    const sampleId = randomUUID();
    const descriptor = "vehicle.drivetrain.fuelSystem.remainingFuel";
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0009 Owner', 'upgrade-0009-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model, vin) values ($1, $2, 'Synthetic 0009 Model', 'WBAUPGRD000000009')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into odometer_readings (id, owner_id, vehicle_id, km, measured_at, provenance, created_by_user_id) values ($1, $2, $3, 23456, '2026-02-01T10:00:00Z', 'manual', $2)",
      [readingId, ownerId, vehicleId]
    );
    await pool.query(
      "insert into telemetry_samples (id, owner_id, vehicle_id, provider_mode, descriptor, measured_at, received_at, normalized_value, canonical_unit, source, availability, dedup_key) values ($1, $2, $3, 'mock', $4, '2026-02-01T09:00:00Z', '2026-02-01T09:00:05Z', 21.5, 'litres', 'mock', 'available', 'synthetic-upgrade-0009')",
      [sampleId, ownerId, vehicleId, descriptor]
    );
    await pool.query(
      "insert into telemetry_latest (owner_id, vehicle_id, provider_mode, descriptor, sample_id, measured_at) values ($1, $2, 'mock', $3, $4, '2026-02-01T09:00:00Z')",
      [ownerId, vehicleId, descriptor, sampleId]
    );
    const before = await pool.query<{ snapshot: string }>(
      `select concat_ws('|',
         (select row(v.id, v.owner_id, v.model, v.vin)::text from vehicles v where v.id = $1),
         (select row(o.id, o.km, o.measured_at, o.provenance, o.review_status)::text from odometer_readings o where o.id = $2),
         (select row(s.id, s.normalized_value, s.measured_at, s.availability)::text from telemetry_samples s where s.id = $3),
         (select row(l.sample_id, l.measured_at)::text from telemetry_latest l where l.vehicle_id = $1)
       ) as snapshot`,
      [vehicleId, readingId, sampleId]
    );

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(
      `select concat_ws('|',
         (select row(v.id, v.owner_id, v.model, v.vin)::text from vehicles v where v.id = $1),
         (select row(o.id, o.km, o.measured_at, o.provenance, o.review_status)::text from odometer_readings o where o.id = $2),
         (select row(s.id, s.normalized_value, s.measured_at, s.availability)::text from telemetry_samples s where s.id = $3),
         (select row(l.sample_id, l.measured_at)::text from telemetry_latest l where l.vehicle_id = $1)
       ) as snapshot`,
      [vehicleId, readingId, sampleId]
    );
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error(
        "Milestone 5a upgrade did not preserve vehicle, odometer and telemetry rows."
      );
    const forced = await pool.query<{ relname: string }>(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [
        [
          "maintenance_custom_types",
          "maintenance_schedules",
          "service_events",
          "service_event_work_items",
          "expenses",
          "action_items"
        ]
      ]
    );
    if (forced.rowCount !== 6)
      throw new Error("Milestone 5a tables are missing or lack forced row-level security.");
    const seeded = await pool.query<{ count: string }>(
      "select (select count(*) from maintenance_schedules) + (select count(*) from service_events) + (select count(*) from expenses) + (select count(*) from action_items) + (select count(*) from maintenance_custom_types) as count"
    );
    if (seeded.rows[0]?.count !== "0")
      throw new Error("Milestone 5a migration must not seed maintenance or history rows.");
    process.stdout.write(
      "Verified guarded 0009 → current upgrade: vehicle, odometer and telemetry rows preserved; maintenance tables empty with forced RLS.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 5b upgrade: apply the applied history 0000–0010, seed synthetic M5a maintenance and
 * history rows, then apply the current forward migrations and verify every row survives
 * unchanged while the attachment tables arrive empty with forced RLS.
 */
async function verifyMilestone5bUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0010-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 10);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const scheduleId = randomUUID();
    const eventId = randomUUID();
    const expenseId = randomUUID();
    const itemId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0010 Owner', 'upgrade-0010-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0010 Model')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into maintenance_schedules (id, owner_id, vehicle_id, catalogue_key, interval_months, baseline_on) values ($1, $2, $3, 'brake_fluid', 24, '2025-01-10')",
      [scheduleId, ownerId, vehicleId]
    );
    await pool.query(
      "insert into service_events (id, owner_id, vehicle_id, occurred_on, odometer_km, performer, idempotency_key) values ($1, $2, $3, '2026-02-14', 41000, 'Synthetic Garage', $4)",
      [eventId, ownerId, vehicleId, randomUUID()]
    );
    await pool.query(
      "insert into service_event_work_items (owner_id, vehicle_id, event_id, position, description, schedule_id) values ($1, $2, $3, 0, 'Synthetic flush', $4)",
      [ownerId, vehicleId, eventId, scheduleId]
    );
    await pool.query(
      "insert into expenses (id, owner_id, vehicle_id, occurred_on, category, amount_cents, event_id, idempotency_key) values ($1, $2, $3, '2026-02-14', 'maintenance', 9500, $4, $5)",
      [expenseId, ownerId, vehicleId, eventId, randomUUID()]
    );
    await pool.query(
      "insert into action_items (id, owner_id, vehicle_id, kind, title, status, completed_at, resolved_by_event_id, idempotency_key) values ($1, $2, $3, 'issue', 'Synthetic squeak', 'completed', '2026-02-15T10:00:00Z', $4, $5)",
      [itemId, ownerId, vehicleId, eventId, randomUUID()]
    );
    const snapshotQuery = `select concat_ws('|',
         (select row(s.id, s.catalogue_key, s.interval_months, s.baseline_on)::text from maintenance_schedules s where s.id = $1),
         (select row(e.id, e.occurred_on, e.odometer_km, e.performer)::text from service_events e where e.id = $2),
         (select row(w.description, w.schedule_id, w.performed)::text from service_event_work_items w where w.event_id = $2),
         (select row(x.id, x.amount_cents, x.event_id, x.category)::text from expenses x where x.id = $3),
         (select row(a.id, a.status, a.resolved_by_event_id, a.completed_at)::text from action_items a where a.id = $4)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [
      scheduleId,
      eventId,
      expenseId,
      itemId
    ]);

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [
      scheduleId,
      eventId,
      expenseId,
      itemId
    ]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("Milestone 5b upgrade did not preserve the Milestone 5a rows.");
    const tables = [
      "attachments",
      "service_event_attachments",
      "expense_attachments",
      "action_item_attachments"
    ];
    const forced = await pool.query<{ relname: string }>(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    if (forced.rowCount !== 4)
      throw new Error("Milestone 5b tables are missing or lack forced row-level security.");
    const keys = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [["expenses_owner_vehicle_id_unique", "action_items_owner_vehicle_id_unique"]]
    );
    if (keys.rowCount !== 2) throw new Error("Milestone 5b composite keys are missing.");
    const seeded = await pool.query<{ count: string }>(
      "select (select count(*) from attachments) + (select count(*) from service_event_attachments) + (select count(*) from expense_attachments) + (select count(*) from action_item_attachments) as count"
    );
    if (seeded.rows[0]?.count !== "0")
      throw new Error("Milestone 5b migration must not seed attachment rows.");
    process.stdout.write(
      "Verified guarded 0010 → current upgrade: maintenance and history rows preserved; attachment tables empty with forced RLS.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 5c upgrade: apply the applied history 0000–0011, seed synthetic M5a/M5b rows (an
 * event with and one without an odometer, a linked and a standalone expense, an attachment with
 * its link), then apply the current forward migrations. Every existing value must survive
 * unchanged, the new columns must take their documented defaults (odometer precision `exact`
 * only where km is set) and the new constraints must exist.
 */
async function verifyMilestone5cUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0011-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 11);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const eventWithKm = randomUUID();
    const eventWithoutKm = randomUUID();
    const linkedExpense = randomUUID();
    const standaloneExpense = randomUUID();
    const attachmentId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0011 Owner', 'upgrade-0011-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0011 Model')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into service_events (id, owner_id, vehicle_id, occurred_on, odometer_km, performer, notes, idempotency_key) values ($1, $2, $3, '2026-03-14', 52000, 'Synthetic Garage', 'Synthetic note', $4), ($5, $2, $3, '2025-11-02', null, null, null, $6)",
      [eventWithKm, ownerId, vehicleId, randomUUID(), eventWithoutKm, randomUUID()]
    );
    await pool.query(
      "insert into expenses (id, owner_id, vehicle_id, occurred_on, category, amount_cents, description, event_id, idempotency_key) values ($1, $2, $3, '2026-03-14', 'maintenance', 18950, 'Synthetic invoice', $4, $5), ($6, $2, $3, '2026-01-05', 'insurance', null, null, null, $7)",
      [
        linkedExpense,
        ownerId,
        vehicleId,
        eventWithKm,
        randomUUID(),
        standaloneExpense,
        randomUUID()
      ]
    );
    await pool.query(
      "insert into attachments (id, owner_id, vehicle_id, storage_key, display_name, media_type, kind, byte_size, sha256) values ($1, $2, $3, $4, 'Synthetic invoice.pdf', 'application/pdf', 'document', 1234, $5)",
      [attachmentId, ownerId, vehicleId, randomUUID(), "a".repeat(64)]
    );
    await pool.query(
      "insert into service_event_attachments (owner_id, vehicle_id, attachment_id, service_event_id) values ($1, $2, $3, $4)",
      [ownerId, vehicleId, attachmentId, eventWithKm]
    );
    const snapshotQuery = `select concat_ws('|',
         (select string_agg(row(e.id, e.occurred_on, e.odometer_km, e.performer, e.notes, e.idempotency_key, e.created_at, e.updated_at)::text, ';' order by e.id) from service_events e where e.vehicle_id = $1),
         (select string_agg(row(x.id, x.occurred_on, x.category, x.amount_cents, x.description, x.event_id, x.idempotency_key, x.created_at)::text, ';' order by x.id) from expenses x where x.vehicle_id = $1),
         (select row(a.id, a.storage_key, a.display_name, a.byte_size, a.sha256)::text from attachments a where a.vehicle_id = $1),
         (select row(l.attachment_id, l.service_event_id)::text from service_event_attachments l where l.vehicle_id = $1)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("Milestone 5c upgrade did not preserve the Milestone 5a/5b rows.");

    const events = await pool.query<{
      id: string;
      ownership_scope: string;
      occurred_on_latest: string | null;
      odometer_precision: string | null;
      coverage: string;
      source: string;
      source_reference: string | null;
    }>(
      "select id, ownership_scope, occurred_on_latest, odometer_precision, coverage, source, source_reference from service_events where vehicle_id = $1",
      [vehicleId]
    );
    const withKm = events.rows.find((row) => row.id === eventWithKm);
    const withoutKm = events.rows.find((row) => row.id === eventWithoutKm);
    if (
      events.rowCount !== 2 ||
      !withKm ||
      !withoutKm ||
      withKm.odometer_precision !== "exact" ||
      withoutKm.odometer_precision !== null ||
      events.rows.some(
        (row) =>
          row.ownership_scope !== "owner" ||
          row.occurred_on_latest !== null ||
          row.coverage !== "none" ||
          row.source !== "app" ||
          row.source_reference !== null
      )
    )
      throw new Error("Milestone 5c event defaults or the odometer precision backfill are wrong.");
    const expenseRows = await pool.query<{
      occurred_on_latest: string | null;
      amount_precision: string;
      source: string;
      source_reference: string | null;
      event_ownership_scope: string;
    }>(
      "select occurred_on_latest, amount_precision, source, source_reference, event_ownership_scope from expenses where vehicle_id = $1",
      [vehicleId]
    );
    if (
      expenseRows.rowCount !== 2 ||
      expenseRows.rows.some(
        (row) =>
          row.occurred_on_latest !== null ||
          row.amount_precision !== "exact" ||
          row.source !== "app" ||
          row.source_reference !== null ||
          row.event_ownership_scope !== "owner"
      )
    )
      throw new Error("Milestone 5c expense defaults are wrong.");
    const constraints = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [
        [
          "service_events_owner_vehicle_id_scope_unique",
          "expenses_owner_event_scope_fk",
          "expenses_event_scope_owner",
          "expenses_date_range_valid",
          "expenses_approximate_amount_known",
          "expenses_source_reference_valid",
          "service_events_date_range_valid",
          "service_events_odometer_precision_consistent",
          "service_events_source_reference_valid"
        ]
      ]
    );
    if (constraints.rowCount !== 9) throw new Error("Milestone 5c constraints are missing.");
    const forced = await pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [["service_events", "expenses"]]
    );
    if (forced.rowCount !== 2)
      throw new Error("Milestone 5c tables lost forced row-level security.");
    process.stdout.write(
      "Verified guarded 0011 → current upgrade: maintenance, history and attachment rows preserved; M5c defaults, precision backfill and constraints present.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 6 upgrade: apply the applied history 0000–0012, seed synthetic M5a–M5c rows (an event,
 * a linked and a standalone expense with M5c values, an attachment with its link), then apply the
 * current forward migrations. Every existing value must survive unchanged, existing expenses get
 * a null tire set, and the four new tables arrive empty with forced RLS and their constraints.
 */
async function verifyMilestone6Upgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0012-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 12);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const eventId = randomUUID();
    const linkedExpense = randomUUID();
    const standaloneExpense = randomUUID();
    const attachmentId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0012 Owner', 'upgrade-0012-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0012 Model')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into service_events (id, owner_id, vehicle_id, occurred_on, occurred_on_latest, odometer_km, odometer_precision, performer, coverage, source, source_reference, idempotency_key) values ($1, $2, $3, '2025-12-01', '2025-12-31', 61500, 'approximate', 'Synthetic Garage', 'warranty', 'invoice', 'SYN-1', $4)",
      [eventId, ownerId, vehicleId, randomUUID()]
    );
    await pool.query(
      "insert into expenses (id, owner_id, vehicle_id, occurred_on, category, amount_cents, amount_precision, description, event_id, idempotency_key) values ($1, $2, $3, '2025-12-01', 'maintenance', 10400, 'approximate', 'Synthetic invoice', $4, $5), ($6, $2, $3, '2026-01-05', 'wheels_tires', 32000, 'exact', 'Synthetic tyres', null, $7)",
      [linkedExpense, ownerId, vehicleId, eventId, randomUUID(), standaloneExpense, randomUUID()]
    );
    await pool.query(
      "insert into attachments (id, owner_id, vehicle_id, storage_key, display_name, media_type, kind, byte_size, sha256) values ($1, $2, $3, $4, 'Synthetic tyres.pdf', 'application/pdf', 'document', 2345, $5)",
      [attachmentId, ownerId, vehicleId, randomUUID(), "b".repeat(64)]
    );
    await pool.query(
      "insert into expense_attachments (owner_id, vehicle_id, attachment_id, expense_id) values ($1, $2, $3, $4)",
      [ownerId, vehicleId, attachmentId, standaloneExpense]
    );
    const snapshotQuery = `select concat_ws('|',
         (select string_agg(row(e.id, e.occurred_on, e.occurred_on_latest, e.odometer_km, e.odometer_precision, e.performer, e.coverage, e.source, e.source_reference, e.ownership_scope, e.created_at, e.updated_at)::text, ';' order by e.id) from service_events e where e.vehicle_id = $1),
         (select string_agg(row(x.id, x.occurred_on, x.category, x.amount_cents, x.amount_precision, x.description, x.event_id, x.idempotency_key, x.source, x.event_ownership_scope, x.created_at)::text, ';' order by x.id) from expenses x where x.vehicle_id = $1),
         (select row(a.id, a.storage_key, a.display_name, a.byte_size, a.sha256)::text from attachments a where a.vehicle_id = $1),
         (select row(l.attachment_id, l.expense_id)::text from expense_attachments l where l.vehicle_id = $1)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("Milestone 6 upgrade did not preserve the Milestone 5a–5c rows.");
    const tireLinks = await pool.query<{ count: string }>(
      "select count(*) as count from expenses where vehicle_id = $1 and tire_set_id is not null",
      [vehicleId]
    );
    if (tireLinks.rows[0]?.count !== "0")
      throw new Error("Milestone 6 upgrade must leave existing expenses without a tire set.");
    const tables = ["wheel_sets", "tire_sets", "tire_usage_periods", "tire_set_attachments"];
    const forced = await pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    if (forced.rowCount !== 4)
      throw new Error("Milestone 6 tables are missing or lack forced row-level security.");
    const seeded = await pool.query<{ count: string }>(
      "select (select count(*) from wheel_sets) + (select count(*) from tire_sets) + (select count(*) from tire_usage_periods) + (select count(*) from tire_set_attachments) as count"
    );
    if (seeded.rows[0]?.count !== "0")
      throw new Error("Milestone 6 migration must not seed wheel, tire or period rows.");
    const constraints = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [
        [
          "expenses_owner_tire_set_fk",
          "tire_sets_owner_wheel_set_fk",
          "tire_sets_distance_before_consistent",
          "tire_usage_periods_owner_tire_set_fk",
          "tire_usage_periods_owner_wheel_set_fk",
          "tire_usage_periods_date_order",
          "tire_usage_periods_km_order",
          "tire_set_attachments_tire_set_fk",
          "wheel_sets_name_required"
        ]
      ]
    );
    if (constraints.rowCount !== 9) throw new Error("Milestone 6 constraints are missing.");
    const indexes = await pool.query(
      "select indexname from pg_indexes where indexname = any($1::text[])",
      [["tire_usage_periods_one_open_per_vehicle", "tire_sets_current_wheels_unique"]]
    );
    if (indexes.rowCount !== 2) throw new Error("Milestone 6 partial unique indexes are missing.");
    process.stdout.write(
      "Verified guarded 0012 → current upgrade: maintenance, history and attachment rows preserved; expenses without a tire set; M6 tables empty with forced RLS and constraints.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 7 upgrade: apply the applied history 0000–0013, seed synthetic M5a–M6 rows (an event
 * with a linked expense, a standalone fuel expense, a tire set with a linked expense), then apply
 * the current forward migrations. Every existing value must survive unchanged (existing fuel
 * expenses stay ordinary expenses), and the two new tables arrive empty with forced RLS, their
 * constraints and the web grants.
 */
async function verifyMilestone7Upgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0013-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 13);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const eventId = randomUUID();
    const tireSetId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0013 Owner', 'upgrade-0013-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model, fuel_type, preferred_fuel_grade) values ($1, $2, 'Synthetic 0013 Model', 'gasoline', '98')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into service_events (id, owner_id, vehicle_id, occurred_on, odometer_km, odometer_precision, performer, idempotency_key) values ($1, $2, $3, '2026-02-01', 64000, 'exact', 'Synthetic Garage', $4)",
      [eventId, ownerId, vehicleId, randomUUID()]
    );
    await pool.query(
      "insert into tire_sets (id, owner_id, vehicle_id, brand, model, type, front_width_mm, front_aspect_ratio, front_rim_in, rear_width_mm, rear_aspect_ratio, rear_rim_in, distance_before_kind, distance_before_km, idempotency_key) values ($1, $2, $3, 'Synthetic', 'Grip', 'summer', 245, 40, 18, 265, 35, 18, 'new', 0, $4)",
      [tireSetId, ownerId, vehicleId, randomUUID()]
    );
    await pool.query(
      "insert into expenses (id, owner_id, vehicle_id, occurred_on, category, amount_cents, description, event_id, tire_set_id, idempotency_key) values ($1, $2, $3, '2026-02-01', 'maintenance', 21000, 'Synthetic service', $4, null, $5), ($6, $2, $3, '2026-03-02', 'fuel', 7350, 'Synthetic fuel receipt', null, null, $7), ($8, $2, $3, '2026-04-03', 'wheels_tires', 4000, 'Synthetic fitting', null, $9, $10)",
      [
        randomUUID(),
        ownerId,
        vehicleId,
        eventId,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        tireSetId,
        randomUUID()
      ]
    );
    const snapshotQuery = `select concat_ws('|',
         (select row(v.id, v.model, v.fuel_type, v.preferred_fuel_grade, v.updated_at)::text from vehicles v where v.id = $1),
         (select string_agg(row(e.id, e.occurred_on, e.odometer_km, e.performer, e.updated_at)::text, ';' order by e.id) from service_events e where e.vehicle_id = $1),
         (select string_agg(row(x.id, x.occurred_on, x.category, x.amount_cents, x.amount_precision, x.description, x.event_id, x.tire_set_id, x.idempotency_key, x.source, x.created_at, x.updated_at)::text, ';' order by x.id) from expenses x where x.vehicle_id = $1),
         (select string_agg(row(t.id, t.brand, t.model, t.updated_at)::text, ';' order by t.id) from tire_sets t where t.vehicle_id = $1)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("Milestone 7 upgrade did not preserve the Milestone 5a–6 rows.");
    const tables = ["fuel_stations", "refuels"];
    const forced = await pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    if (forced.rowCount !== 2)
      throw new Error("Milestone 7 tables are missing or lack forced row-level security.");
    const seeded = await pool.query<{ count: string }>(
      "select (select count(*) from fuel_stations) + (select count(*) from refuels) as count"
    );
    if (seeded.rows[0]?.count !== "0")
      throw new Error("Milestone 7 migration must not seed station or refuel rows.");
    const constraints = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [
        [
          "expenses_owner_vehicle_id_category_unique",
          "refuels_owner_vehicle_fk",
          "refuels_owner_station_fk",
          "refuels_owner_expense_fk",
          "refuels_expense_unique",
          "refuels_owner_idempotency_unique",
          "refuels_expense_category_fuel",
          "refuels_litres_valid",
          "refuels_total_valid",
          "fuel_stations_location_valid"
        ]
      ]
    );
    if (constraints.rowCount !== 10) throw new Error("Milestone 7 constraints are missing.");
    const indexes = await pool.query(
      "select indexname from pg_indexes where indexname = any($1::text[])",
      [["fuel_stations_owner_chain_location_unique", "refuels_owner_vehicle_time_idx"]]
    );
    if (indexes.rowCount !== 2) throw new Error("Milestone 7 indexes are missing.");
    process.stdout.write(
      "Verified guarded 0013 → current upgrade: vehicles, events, expenses (including a standalone fuel expense) and tire sets preserved; M7 tables empty with forced RLS and constraints.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 9 upgrade: apply the applied history 0000–0014, seed synthetic rows that predate the
 * migration (an event with a linked expense, a tire set with a linked expense, a standalone fuel
 * expense and an expense with an attached file), then apply the current forward migrations. Every
 * existing value must survive unchanged, every expense must arrive without a modification, and
 * the two new tables arrive empty with forced RLS, their constraints, index and web grants only.
 */
async function verifyMilestone9Upgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0014-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 14);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const eventId = randomUUID();
    const tireSetId = randomUUID();
    const otherExpenseId = randomUUID();
    const attachmentId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0014 Owner', 'upgrade-0014-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model, fuel_type, preferred_fuel_grade, acquired_on, acquisition_km) values ($1, $2, 'Synthetic 0014 Model', 'gasoline', '98', '2024-07-08', 60000)",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into service_events (id, owner_id, vehicle_id, occurred_on, odometer_km, odometer_precision, performer, idempotency_key) values ($1, $2, $3, '2026-02-01', 64000, 'exact', 'Synthetic Garage', $4)",
      [eventId, ownerId, vehicleId, randomUUID()]
    );
    await pool.query(
      "insert into tire_sets (id, owner_id, vehicle_id, brand, model, type, front_width_mm, front_aspect_ratio, front_rim_in, rear_width_mm, rear_aspect_ratio, rear_rim_in, distance_before_kind, distance_before_km, idempotency_key) values ($1, $2, $3, 'Synthetic', 'Grip', 'summer', 245, 40, 18, 265, 35, 18, 'new', 0, $4)",
      [tireSetId, ownerId, vehicleId, randomUUID()]
    );
    await pool.query(
      "insert into expenses (id, owner_id, vehicle_id, occurred_on, category, amount_cents, amount_precision, description, event_id, tire_set_id, idempotency_key) values ($1, $2, $3, '2026-02-01', 'maintenance', 21000, 'exact', 'Synthetic service', $4, null, $5), ($6, $2, $3, '2026-03-02', 'fuel', 7350, 'exact', 'Synthetic fuel receipt', null, null, $7), ($8, $2, $3, '2026-04-03', 'wheels_tires', 4000, 'exact', 'Synthetic fitting', null, $9, $10), ($11, $2, $3, '2026-05-04', 'other', null, 'exact', 'Synthetic exhaust purchase', null, null, $12)",
      [
        randomUUID(),
        ownerId,
        vehicleId,
        eventId,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        tireSetId,
        randomUUID(),
        otherExpenseId,
        randomUUID()
      ]
    );
    await pool.query(
      "insert into attachments (id, owner_id, vehicle_id, storage_key, display_name, media_type, kind, byte_size, sha256) values ($1, $2, $3, $4, 'Synthetic invoice.pdf', 'application/pdf', 'document', 3456, $5)",
      [attachmentId, ownerId, vehicleId, randomUUID(), "c".repeat(64)]
    );
    await pool.query(
      "insert into expense_attachments (owner_id, vehicle_id, attachment_id, expense_id) values ($1, $2, $3, $4)",
      [ownerId, vehicleId, attachmentId, otherExpenseId]
    );
    const snapshotQuery = `select concat_ws('|',
         (select row(v.id, v.model, v.fuel_type, v.acquired_on, v.acquisition_km, v.updated_at)::text from vehicles v where v.id = $1),
         (select string_agg(row(e.id, e.occurred_on, e.odometer_km, e.performer, e.updated_at)::text, ';' order by e.id) from service_events e where e.vehicle_id = $1),
         (select string_agg(row(x.id, x.occurred_on, x.occurred_on_latest, x.category, x.amount_cents, x.amount_precision, x.description, x.event_id, x.tire_set_id, x.idempotency_key, x.source, x.source_reference, x.created_at, x.updated_at)::text, ';' order by x.id) from expenses x where x.vehicle_id = $1),
         (select string_agg(row(t.id, t.brand, t.model, t.updated_at)::text, ';' order by t.id) from tire_sets t where t.vehicle_id = $1),
         (select row(a.id, a.storage_key, a.display_name, a.byte_size, a.sha256)::text from attachments a where a.vehicle_id = $1),
         (select row(l.attachment_id, l.expense_id)::text from expense_attachments l where l.vehicle_id = $1)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("Milestone 9 upgrade did not preserve the Milestone 5a–8 rows.");
    const links = await pool.query<{ total: string; linked: string }>(
      "select count(*) as total, count(modification_id) as linked from expenses where vehicle_id = $1",
      [vehicleId]
    );
    if (links.rows[0]?.total !== "4" || links.rows[0]?.linked !== "0")
      throw new Error("Milestone 9 upgrade must leave existing expenses without a modification.");
    const tables = ["modifications", "modification_attachments"];
    const forced = await pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    if (forced.rowCount !== 2)
      throw new Error("Milestone 9 tables are missing or lack forced row-level security.");
    const seeded = await pool.query<{ count: string }>(
      "select (select count(*) from modifications) + (select count(*) from modification_attachments) as count"
    );
    if (seeded.rows[0]?.count !== "0")
      throw new Error("Milestone 9 migration must not seed modification rows.");
    const constraints = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [
        [
          "modifications_owner_vehicle_fk",
          "modifications_owner_vehicle_id_unique",
          "modifications_owner_idempotency_unique",
          "modifications_name_valid",
          "modifications_url_valid",
          "modifications_removed_fields_only_when_removed",
          "modifications_date_order",
          "modifications_km_order",
          "modifications_custom_fields_valid",
          "modification_attachments_modification_fk",
          "expenses_owner_modification_fk",
          "expenses_single_link",
          "expenses_modification_not_fuel"
        ]
      ]
    );
    if (constraints.rowCount !== 13) throw new Error("Milestone 9 constraints are missing.");
    const indexes = await pool.query(
      "select indexname from pg_indexes where indexname = any($1::text[])",
      [["expenses_owner_modification_idx", "modification_attachments_target_idx"]]
    );
    if (indexes.rowCount !== 2) throw new Error("Milestone 9 indexes are missing.");
    const workerGrants = await pool.query(
      "select 1 from information_schema.role_table_grants where grantee in ('mboard_worker', 'mboard_test_worker') and table_name = any($1::text[])",
      [tables]
    );
    if (workerGrants.rowCount !== 0)
      throw new Error("The worker must have no grant on the Milestone 9 tables.");
    process.stdout.write(
      "Verified guarded 0014 → current upgrade: vehicles, events, expenses (fuel, tire-set, event and attachment links) and tire sets preserved; expenses without a modification; M9 tables empty with forced RLS, constraints and no worker grant.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 10a upgrade: apply the applied history 0000–0015, seed synthetic rows that predate the
 * migration (a vehicle with a VIN, a modification, an attachment linked to it and an expense),
 * then apply the current forward migrations. Every existing value must survive unchanged (the
 * vehicles table and My Garage are not modified), and the three new tables arrive empty with
 * forced RLS, their constraints, indexes, enum usage and web grants only.
 */
async function verifyMilestone10aUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0015-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 15);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const modificationId = randomUUID();
    const attachmentId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0015 Owner', 'upgrade-0015-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model, vin, chassis, engine, fuel_type, acquired_on, acquisition_km) values ($1, $2, 'Synthetic 0015 Model', 'WBSYNTH0000000001', 'F87', 'S55', 'gasoline', '2024-07-08', 60000)",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into modifications (id, owner_id, vehicle_id, name, category, idempotency_key) values ($1, $2, $3, 'Synthetic exhaust', 'exhaust', $4)",
      [modificationId, ownerId, vehicleId, randomUUID()]
    );
    await pool.query(
      "insert into attachments (id, owner_id, vehicle_id, storage_key, display_name, media_type, kind, byte_size, sha256) values ($1, $2, $3, $4, 'Synthetic photo.webp', 'image/webp', 'image', 2345, $5)",
      [attachmentId, ownerId, vehicleId, randomUUID(), "d".repeat(64)]
    );
    await pool.query(
      "insert into modification_attachments (owner_id, vehicle_id, attachment_id, modification_id) values ($1, $2, $3, $4)",
      [ownerId, vehicleId, attachmentId, modificationId]
    );
    await pool.query(
      "insert into expenses (id, owner_id, vehicle_id, occurred_on, category, amount_cents, amount_precision, description, modification_id, idempotency_key) values ($1, $2, $3, '2026-05-04', 'other', 150000, 'exact', 'Synthetic exhaust purchase', $4, $5)",
      [randomUUID(), ownerId, vehicleId, modificationId, randomUUID()]
    );
    const snapshotQuery = `select concat_ws('|',
         (select row(v.*)::text from vehicles v where v.id = $1),
         (select row(m.*)::text from modifications m where m.vehicle_id = $1),
         (select row(a.*)::text from attachments a where a.vehicle_id = $1),
         (select row(l.*)::text from modification_attachments l where l.vehicle_id = $1),
         (select string_agg(row(x.*)::text, ';' order by x.id) from expenses x where x.vehicle_id = $1)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    const vehicleColumns = async () =>
      (
        await pool.query<{ column_name: string }>(
          "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'vehicles' order by column_name"
        )
      ).rows
        .map((row) => row.column_name)
        .join(",");
    const columnsBefore = await vehicleColumns();

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("Milestone 10a upgrade did not preserve the existing rows.");
    if ((await vehicleColumns()) !== columnsBefore)
      throw new Error("Milestone 10a must not change the vehicles table.");
    const tables = ["factory_facts", "factory_options", "factory_attachments"];
    const forced = await pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    if (forced.rowCount !== 3)
      throw new Error("Milestone 10a tables are missing or lack forced row-level security.");
    const policies = await pool.query(
      "select tablename from pg_policies where tablename = any($1::text[])",
      [tables]
    );
    if (policies.rowCount !== 3) throw new Error("Milestone 10a owner policies are missing.");
    const seeded = await pool.query<{ count: string }>(
      "select (select count(*) from factory_facts) + (select count(*) from factory_options) + (select count(*) from factory_attachments) as count"
    );
    if (seeded.rows[0]?.count !== "0")
      throw new Error("Milestone 10a migration must not seed factory rows.");
    const constraints = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [
        [
          "factory_facts_owner_vehicle_fk",
          "factory_facts_owner_vehicle_id_unique",
          "factory_facts_label_valid",
          "factory_facts_value_valid",
          "factory_facts_code_valid",
          "factory_facts_raw_value_valid",
          "factory_facts_raw_value_import_only",
          "factory_options_owner_vehicle_fk",
          "factory_options_owner_vehicle_code_unique",
          "factory_options_code_valid",
          "factory_options_name_override_valid",
          "factory_attachments_pk",
          "factory_attachments_attachment_fk",
          "factory_attachments_vehicle_fk"
        ]
      ]
    );
    if (constraints.rowCount !== 14) throw new Error("Milestone 10a constraints are missing.");
    const indexes = await pool.query(
      "select indexname from pg_indexes where indexname = any($1::text[])",
      [
        [
          "factory_facts_standard_key_unique",
          "factory_facts_custom_label_unique",
          "factory_attachments_one_vehicle_image",
          "factory_attachments_target_idx"
        ]
      ]
    );
    if (indexes.rowCount !== 4) throw new Error("Milestone 10a indexes are missing.");
    const enums = await pool.query(
      "select typname from pg_type where typname = any($1::text[]) and typtype = 'e'",
      [["factory_source", "factory_fact_key", "factory_attachment_role"]]
    );
    if (enums.rowCount !== 3) throw new Error("Milestone 10a enums are missing.");
    const workerGrants = await pool.query(
      "select 1 from information_schema.role_table_grants where grantee in ('mboard_worker', 'mboard_test_worker') and table_name = any($1::text[])",
      [tables]
    );
    if (workerGrants.rowCount !== 0)
      throw new Error("The worker must have no grant on the Milestone 10a tables.");
    process.stdout.write(
      "Verified guarded 0015 → current upgrade: vehicles (columns and values), modifications, attachments, links and expenses preserved; M10a tables empty with forced RLS, policies, constraints, indexes, enums and no worker grant.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 10b upgrade: apply the applied history 0000–0016, seed a synthetic vehicle, a records
 * attachment and a factory option, then apply the current forward migrations and verify every row
 * survives unchanged while the three gallery tables arrive empty with forced RLS, owner policies,
 * constraints, indexes and no worker grant. The records attachments table is untouched.
 */
async function verifyMilestone10bUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0016-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 16);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0016 Owner', 'upgrade-0016-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query(
      "insert into vehicles (id, owner_id, model, vin, chassis, engine, fuel_type, acquired_on, acquisition_km) values ($1, $2, 'Synthetic 0016 Model', 'WBSYNTH0000000002', 'F87', 'S55', 'gasoline', '2024-07-08', 60000)",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into attachments (id, owner_id, vehicle_id, storage_key, display_name, media_type, kind, byte_size, sha256) values ($1, $2, $3, $4, 'Synthetic photo.webp', 'image/webp', 'image', 3456, $5)",
      [randomUUID(), ownerId, vehicleId, randomUUID(), "c".repeat(64)]
    );
    await pool.query(
      "insert into factory_options (owner_id, vehicle_id, code, source) values ($1, $2, '9ZZZ', 'owner')",
      [ownerId, vehicleId]
    );
    const snapshotQuery = `select concat_ws('|',
         (select row(v.*)::text from vehicles v where v.id = $1),
         (select row(a.*)::text from attachments a where a.vehicle_id = $1),
         (select row(o.*)::text from factory_options o where o.vehicle_id = $1)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    const columns = async (table: string) =>
      (
        await pool.query<{ column_name: string }>(
          "select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 order by column_name",
          [table]
        )
      ).rows
        .map((row) => row.column_name)
        .join(",");
    const vehicleColumnsBefore = await columns("vehicles");
    const attachmentColumnsBefore = await columns("attachments");

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("Milestone 10b upgrade did not preserve the existing rows.");
    if (
      (await columns("vehicles")) !== vehicleColumnsBefore ||
      (await columns("attachments")) !== attachmentColumnsBefore
    )
      throw new Error("Milestone 10b must not change the vehicles or attachments tables.");
    const tables = ["gallery_photos", "gallery_albums", "gallery_album_photos"];
    const forced = await pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    if (forced.rowCount !== 3)
      throw new Error("Milestone 10b tables are missing or lack forced row-level security.");
    const policies = await pool.query(
      "select tablename from pg_policies where tablename = any($1::text[])",
      [tables]
    );
    if (policies.rowCount !== 3) throw new Error("Milestone 10b owner policies are missing.");
    const seeded = await pool.query<{ count: string }>(
      "select (select count(*) from gallery_photos) + (select count(*) from gallery_albums) + (select count(*) from gallery_album_photos) as count"
    );
    if (seeded.rows[0]?.count !== "0")
      throw new Error("Milestone 10b migration must not seed gallery rows.");
    const expectedConstraints = [
      "gallery_photos_owner_vehicle_fk",
      "gallery_photos_owner_vehicle_id_unique",
      "gallery_photos_storage_key_unique",
      "gallery_photos_thumbnail_storage_key_unique",
      "gallery_photos_storage_keys_valid",
      "gallery_photos_byte_sizes_valid",
      "gallery_photos_sha256_valid",
      "gallery_photos_dimensions_valid",
      "gallery_photos_caption_valid",
      "gallery_photos_taken_local_plausible",
      "gallery_albums_owner_vehicle_fk",
      "gallery_albums_owner_vehicle_id_unique",
      "gallery_albums_cover_in_album_fk",
      "gallery_albums_name_valid",
      "gallery_album_photos_pk",
      "gallery_album_photos_owner_vehicle_unique",
      "gallery_album_photos_album_fk",
      "gallery_album_photos_photo_fk"
    ];
    const constraints = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [expectedConstraints]
    );
    if (constraints.rowCount !== expectedConstraints.length)
      throw new Error("Milestone 10b constraints are missing.");
    const indexes = await pool.query(
      "select indexname from pg_indexes where indexname = any($1::text[])",
      [
        [
          "gallery_photos_owner_idx",
          "gallery_photos_owner_vehicle_idx",
          "gallery_albums_owner_vehicle_name_unique",
          "gallery_album_photos_photo_idx"
        ]
      ]
    );
    if (indexes.rowCount !== 4) throw new Error("Milestone 10b indexes are missing.");
    const workerGrants = await pool.query(
      "select 1 from information_schema.role_table_grants where grantee in ('mboard_worker', 'mboard_test_worker') and table_name = any($1::text[])",
      [tables]
    );
    if (workerGrants.rowCount !== 0)
      throw new Error("The worker must have no grant on the Milestone 10b tables.");
    process.stdout.write(
      "Verified guarded 0016 → current upgrade: vehicles, attachments and factory options preserved (columns and values); M10b gallery tables empty with forced RLS, policies, constraints, indexes and no worker grant.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * M10b follow-up upgrade (photo location): apply the applied history 0000–0017, seed a synthetic
 * vehicle, a gallery photo (with a capture time and caption), an album with that photo as its cover
 * and the album link, then apply the current forward migrations and verify every existing value
 * survives unchanged, the existing photo has no place (no backfill), the two place columns and
 * their constraints exist, the constraints refuse a half-set or malformed place and accept a valid
 * one, and forced RLS and the worker's lack of a grant are unchanged.
 */
async function verifyMilestone10bLocationUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0017-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 17);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const photoId = randomUUID();
    const albumId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0017 Owner', 'upgrade-0017-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
    await pool.query(
      "insert into vehicles (id, owner_id, model, vin, chassis, engine, fuel_type, acquired_on, acquisition_km) values ($1, $2, 'Synthetic 0017 Model', 'WBSYNTH0000000003', 'F87', 'S55', 'gasoline', '2024-07-08', 60000)",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into gallery_photos (id, owner_id, vehicle_id, storage_key, thumbnail_storage_key, byte_size, thumbnail_byte_size, sha256, width, height, thumbnail_width, thumbnail_height, caption, taken_local) values ($1, $2, $3, $4, $5, 120000, 9000, $6, 2560, 1707, 480, 320, 'Synthetic caption', '2025-07-12 14:03:22')",
      [photoId, ownerId, vehicleId, randomUUID(), randomUUID(), "d".repeat(64)]
    );
    await pool.query(
      "insert into gallery_albums (id, owner_id, vehicle_id, name) values ($1, $2, $3, 'Synthetic album')",
      [albumId, ownerId, vehicleId]
    );
    await pool.query(
      "insert into gallery_album_photos (owner_id, vehicle_id, album_id, photo_id) values ($1, $2, $3, $4)",
      [ownerId, vehicleId, albumId, photoId]
    );
    await pool.query("update gallery_albums set cover_photo_id = $1 where id = $2", [
      photoId,
      albumId
    ]);
    const snapshotQuery = `select concat_ws('|',
         (select row(v.*)::text from vehicles v where v.id = $1),
         (select (to_jsonb(p) - 'place_name' - 'place_country_code')::text from gallery_photos p where p.vehicle_id = $1),
         (select row(a.*)::text from gallery_albums a where a.vehicle_id = $1),
         (select row(l.*)::text from gallery_album_photos l where l.vehicle_id = $1)
       ) as snapshot`;
    const before = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    const after = await pool.query<{ snapshot: string }>(snapshotQuery, [vehicleId]);
    if (!before.rows[0]?.snapshot || before.rows[0].snapshot !== after.rows[0]?.snapshot)
      throw new Error("The photo location upgrade did not preserve the existing gallery rows.");
    const place = await pool.query<{
      place_name: string | null;
      place_country_code: string | null;
    }>("select place_name, place_country_code from gallery_photos where id = $1", [photoId]);
    if (place.rows[0]?.place_name !== null || place.rows[0]?.place_country_code !== null)
      throw new Error("Existing photos must stay without a place (no backfill).");
    const columns = await pool.query<{
      column_name: string;
      is_nullable: string;
      data_type: string;
    }>(
      "select column_name, is_nullable, data_type from information_schema.columns where table_schema = 'public' and table_name = 'gallery_photos' and column_name in ('place_name', 'place_country_code') order by column_name"
    );
    if (
      columns.rowCount !== 2 ||
      columns.rows.some((row) => row.is_nullable !== "YES" || row.data_type !== "text")
    )
      throw new Error("The nullable text place columns are missing.");
    const coordinateColumns = await pool.query(
      "select 1 from information_schema.columns where table_schema = 'public' and table_name = 'gallery_photos' and (column_name like '%lat%' or column_name like '%lon%' or column_name like '%gps%')"
    );
    if (coordinateColumns.rowCount !== 0)
      throw new Error("The gallery must not have a coordinate column.");
    const expectedConstraints = [
      "gallery_photos_place_complete",
      "gallery_photos_place_name_valid",
      "gallery_photos_place_country_code_valid"
    ];
    const constraints = await pool.query(
      "select conname from pg_constraint where conname = any($1::text[])",
      [expectedConstraints]
    );
    if (constraints.rowCount !== expectedConstraints.length)
      throw new Error("The photo location constraints are missing.");
    const refused: Array<[string | null, string | null]> = [
      ["Tartu", null],
      [null, "EE"],
      ["Tartu", "ee"],
      ["Tartu", "EST"],
      [" Tartu", "EE"],
      ["", "EE"],
      ["x".repeat(101), "EE"],
      ["Tar\ttu", "EE"]
    ];
    for (const [name, code] of refused) {
      const attempt = await pool
        .query("update gallery_photos set place_name = $1, place_country_code = $2 where id = $3", [
          name,
          code,
          photoId
        ])
        .then(
          () => "accepted",
          (error: unknown) =>
            (error as { code?: string }).code === "23514" ? "refused" : String(error)
        );
      if (attempt !== "refused")
        throw new Error(`The place constraints accepted (${name}, ${code}): ${attempt}.`);
    }
    await pool.query(
      "update gallery_photos set place_name = 'Pärnu', place_country_code = 'EE' where id = $1",
      [photoId]
    );
    const tables = ["gallery_photos", "gallery_albums", "gallery_album_photos"];
    const forced = await pool.query(
      "select relname from pg_class where relname = any($1::text[]) and relrowsecurity and relforcerowsecurity",
      [tables]
    );
    if (forced.rowCount !== 3)
      throw new Error("The gallery tables lost forced row-level security.");
    const workerGrants = await pool.query(
      "select 1 from information_schema.role_table_grants where grantee in ('mboard_worker', 'mboard_test_worker') and table_name = any($1::text[])",
      [tables]
    );
    if (workerGrants.rowCount !== 0)
      throw new Error("The worker must have no grant on the gallery tables.");
    process.stdout.write(
      "Verified guarded 0017 → current upgrade: vehicle, gallery photo, album and link preserved; existing photo without a place; place columns nullable with complete/name/country-code CHECKs; no coordinate column; forced RLS and no worker grant unchanged.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 11a: 0018 → 0019 (0020 has its own check). The migration adds three SECURITY DEFINER functions and nothing
 * else: no existing row, table privilege or column changes, and no runtime role owns or can
 * replace the functions. The web role may execute them; PUBLIC and the worker may not.
 */
async function verifyMilestone11aUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0018-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    const through0019 = journal.entries.filter(({ idx }) => idx <= 19);
    const newest = Math.max(...through0019.map(({ when }) => when));
    journal.entries = journal.entries.filter(({ idx }) => idx <= 18);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0018 Owner', 'upgrade-0018-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
    await pool.query(
      "insert into vehicles (id, owner_id, model, archived_at) values ($1, $2, 'Synthetic 0018 Model', now())",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into odometer_readings (owner_id, vehicle_id, km, measured_at, provenance, created_by_user_id) values ($1, $2, 61000, '2026-01-01T10:00:00Z', 'manual', $1)",
      [ownerId, vehicleId]
    );
    await pool.query(
      "insert into expenses (owner_id, vehicle_id, occurred_on, category, amount_cents, idempotency_key) values ($1, $2, '2026-02-03', 'detailing', 1234, $3)",
      [ownerId, vehicleId, randomUUID()]
    );
    const rowsQuery = `select concat_ws('|',
         (select row(u.*)::text from users u where u.id = $2),
         (select row(v.*)::text from vehicles v where v.id = $1),
         (select row(o.*)::text from odometer_readings o where o.vehicle_id = $1),
         (select row(e.*)::text from expenses e where e.vehicle_id = $1)
       ) as snapshot`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public')
       ) as snapshot`;
    const rowsBefore = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId, ownerId]);
    const structureBefore = await pool.query<{ snapshot: string }>(structureQuery);

    // Add 0019 to the same history and apply only that.
    for (const { idx, tag } of through0019)
      if (idx === 19)
        await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0019 })
    );
    const upgraded = createDatabase(connectionString as string);
    try {
      await migrate(upgraded.db, { migrationsFolder: priorHistory });
    } finally {
      await upgraded.pool.end();
    }
    const rowsAfter = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId, ownerId]);
    if (
      !rowsBefore.rows[0]?.snapshot ||
      rowsBefore.rows[0].snapshot !== rowsAfter.rows[0]?.snapshot
    )
      throw new Error("The settings upgrade did not preserve the existing rows.");
    const structureAfter = await pool.query<{ snapshot: string }>(structureQuery);
    if (
      !structureBefore.rows[0]?.snapshot ||
      structureBefore.rows[0].snapshot !== structureAfter.rows[0]?.snapshot
    )
      throw new Error("The settings upgrade must not change a table, column, RLS flag or grant.");

    const functions = await pool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      owned_by_migrator: boolean;
      public_execute: boolean;
    }>(
      `select p.proname, p.prosecdef, p.proconfig,
         p.proowner = (select oid from pg_roles where rolname = current_user) as owned_by_migrator,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as public_execute
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef order by p.proname`
    );
    const expected = [
      "delete_archived_vehicle",
      "latest_applied_migration",
      "storage_usage_by_owner"
    ];
    if (functions.rows.map(({ proname }) => proname).join() !== expected.join())
      throw new Error("The SECURITY DEFINER functions are not exactly the three expected ones.");
    for (const row of functions.rows)
      if (
        !row.owned_by_migrator ||
        row.public_execute ||
        !row.proconfig?.includes("search_path=pg_catalog, public, pg_temp")
      )
        throw new Error(`${row.proname} is not hardened (owner, PUBLIC execute or search_path).`);
    const signatures = [
      "public.delete_archived_vehicle(uuid)",
      "public.storage_usage_by_owner()",
      "public.latest_applied_migration()"
    ];
    const privileges = await pool.query<{ rolname: string; allowed: boolean }>(
      "select r.rolname, has_function_privilege(r.rolname, s.signature, 'EXECUTE') as allowed from pg_roles r cross join unnest($1::text[]) as s(signature) where r.rolname in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker')",
      [signatures]
    );
    for (const { rolname, allowed } of privileges.rows)
      if (allowed !== rolname.endsWith("_app"))
        throw new Error(`${rolname} has the wrong EXECUTE privilege on a settings function.`);
    const applied = await pool.query<{ latest: string }>(
      "select public.latest_applied_migration()::text as latest"
    );
    if (applied.rows[0]?.latest !== String(newest))
      throw new Error("latest_applied_migration() does not report the newest migration.");
    process.stdout.write(
      "Verified guarded 0018 → 0019 upgrade: existing rows, tables, columns, RLS and grants unchanged; three hardened SECURITY DEFINER functions (web roles only, no PUBLIC or worker execute).\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 11b: 0019 → 0020 (0021 has its own check). The migration adds the two guest link
 * tables (forced RLS, web grants only), `resolve_guest_link` and a replaced
 * `delete_archived_vehicle`; every existing row, table, column, RLS flag and grant stays as it was.
 */
async function verifyMilestone11bUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0019-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    const through0020 = journal.entries.filter(({ idx }) => idx <= 20);
    journal.entries = journal.entries.filter(({ idx }) => idx <= 19);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    const albumId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0019 Owner', 'upgrade-0019-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0019 Model')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into gallery_albums (id, owner_id, vehicle_id, name) values ($1, $2, $3, 'Synthetic 0019 album')",
      [albumId, ownerId, vehicleId]
    );
    await pool.query(
      "insert into expenses (owner_id, vehicle_id, occurred_on, category, amount_cents, idempotency_key) values ($1, $2, '2026-02-03', 'detailing', 1234, $3)",
      [ownerId, vehicleId, randomUUID()]
    );
    const rowsQuery = `select concat_ws('|',
         (select row(u.*)::text from users u where u.id = $2),
         (select row(v.*)::text from vehicles v where v.id = $1),
         (select row(a.*)::text from gallery_albums a where a.vehicle_id = $1),
         (select row(e.*)::text from expenses e where e.vehicle_id = $1)
       ) as snapshot`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname not like 'guest\\_link%'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public' and table_name not like 'guest\\_link%'),
         (select string_agg(concat_ws(':', tablename, policyname, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public' and tablename not like 'guest\\_link%')
       ) as snapshot`;
    const rowsBefore = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId, ownerId]);
    const structureBefore = await pool.query<{ snapshot: string }>(structureQuery);

    // Add 0020 to the same history and apply only that.
    for (const { idx, tag } of through0020)
      if (idx === 20)
        await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0020 })
    );
    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: priorHistory });
    } finally {
      await current.pool.end();
    }
    const rowsAfter = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId, ownerId]);
    if (
      !rowsBefore.rows[0]?.snapshot ||
      rowsBefore.rows[0].snapshot !== rowsAfter.rows[0]?.snapshot
    )
      throw new Error("The guest link upgrade did not preserve the existing rows.");
    const structureAfter = await pool.query<{ snapshot: string }>(structureQuery);
    if (
      !structureBefore.rows[0]?.snapshot ||
      structureBefore.rows[0].snapshot !== structureAfter.rows[0]?.snapshot
    )
      throw new Error(
        "The guest link upgrade must not change an existing table, column, policy or grant."
      );

    const forced = await pool.query(
      "select 1 from pg_class c join pg_policies p on p.tablename = c.relname and p.schemaname = 'public' where c.relnamespace = 'public'::regnamespace and c.relname in ('guest_links', 'guest_link_albums') and c.relrowsecurity and c.relforcerowsecurity"
    );
    if (forced.rowCount !== 2)
      throw new Error("The guest link tables need forced row-level security and one policy each.");
    const grants = await pool.query<{ grantee: string; granted: string }>(
      `select grantee, string_agg(distinct table_name || ':' || privilege_type, ',' order by table_name || ':' || privilege_type) as granted
         from information_schema.role_table_grants
        where table_schema = 'public' and table_name in ('guest_links', 'guest_link_albums')
          and grantee in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker', 'PUBLIC')
        group by grantee`
    );
    const expectedGrants =
      "guest_link_albums:DELETE,guest_link_albums:INSERT,guest_link_albums:SELECT,guest_links:DELETE,guest_links:INSERT,guest_links:SELECT";
    if (grants.rows.length === 0) throw new Error("The web role has no guest link grants.");
    for (const { grantee, granted } of grants.rows)
      if (!grantee.endsWith("_app") || granted !== expectedGrants)
        throw new Error(`${grantee} has unexpected guest link grants: ${granted}.`);
    const updatable = await pool.query<{ columns: string }>(
      "select string_agg(distinct column_name, ',' order by column_name) as columns from information_schema.role_column_grants where table_name = 'guest_links' and privilege_type = 'UPDATE' and grantee in ('mboard_app', 'mboard_test_app')"
    );
    if (updatable.rows[0]?.columns !== "last_viewed_at,revoked_at,updated_at,view_count")
      throw new Error("The web role may update only a guest link's revocation and views.");

    const functions = await pool.query<{
      proname: string;
      proconfig: string[] | null;
      owned_by_migrator: boolean;
      public_execute: boolean;
    }>(
      `select p.proname, p.proconfig,
         p.proowner = (select oid from pg_roles where rolname = current_user) as owned_by_migrator,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as public_execute
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef order by p.proname`
    );
    const expected = [
      "delete_archived_vehicle",
      "latest_applied_migration",
      "resolve_guest_link",
      "storage_usage_by_owner"
    ];
    if (functions.rows.map(({ proname }) => proname).join() !== expected.join())
      throw new Error("The SECURITY DEFINER functions are not exactly the four expected ones.");
    for (const row of functions.rows)
      if (
        !row.owned_by_migrator ||
        row.public_execute ||
        !row.proconfig?.includes("search_path=pg_catalog, public, pg_temp")
      )
        throw new Error(`${row.proname} is not hardened (owner, PUBLIC execute or search_path).`);
    const privileges = await pool.query<{ rolname: string; allowed: boolean }>(
      "select r.rolname, has_function_privilege(r.rolname, s.signature, 'EXECUTE') as allowed from pg_roles r cross join unnest($1::text[]) as s(signature) where r.rolname in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker')",
      [["public.resolve_guest_link(text)", "public.delete_archived_vehicle(uuid)"]]
    );
    for (const { rolname, allowed } of privileges.rows)
      if (allowed !== rolname.endsWith("_app"))
        throw new Error(`${rolname} has the wrong EXECUTE privilege on a guest link function.`);

    // A link may last at most 30 days (plus the tolerance), and can't end before it starts.
    const insertLink = (hash: string, lifetime: string) =>
      pool.query(
        `insert into guest_links (owner_id, vehicle_id, name, token_hash, include_vin, include_factory, include_history, include_maintenance, include_modifications, include_wheels_tires, include_costs, include_documents, include_photo_places, created_at, expires_at, created_by_user_id)
         values ($1, $2, 'Synthetic link', $3, true, true, true, true, true, true, false, false, false, now(), now() + $4::interval, $1)`,
        [ownerId, vehicleId, hash, lifetime]
      );
    await insertLink("a".repeat(64), "720 hours");
    for (const lifetime of ["721 hours", "-1 hour"]) {
      let refused = false;
      try {
        await insertLink("b".repeat(64), lifetime);
      } catch (error) {
        refused = (error as { constraint?: string }).constraint === "guest_links_expiry_valid";
      }
      if (!refused) throw new Error(`A guest link lifetime of ${lifetime} must be refused.`);
    }
    process.stdout.write(
      "Verified guarded 0019 → 0020 upgrade: existing rows, tables, columns, policies and grants unchanged; guest link tables with forced RLS, web-only grants and a 30-day limit; four hardened SECURITY DEFINER functions.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 12a: 0020 → 0021 (0022 has its own check). The migration adds `operations_status` (no owner data, no RLS,
 * two seeded rows), the hardened `record_worker_heartbeat` and grants: web SELECT only, the worker
 * only EXECUTE on the function, nothing for PUBLIC. Every existing row, table, column, policy and
 * grant stays as it was.
 */
async function verifyMilestone12aUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0020-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 20);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0020 Owner', 'upgrade-0020-owner@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0020 Model')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into expenses (owner_id, vehicle_id, occurred_on, category, amount_cents, idempotency_key) values ($1, $2, '2026-03-04', 'detailing', 4321, $3)",
      [ownerId, vehicleId, randomUUID()]
    );
    const rowsQuery = `select concat_ws('|',
         (select row(u.*)::text from users u where u.id = $2),
         (select row(v.*)::text from vehicles v where v.id = $1),
         (select row(e.*)::text from expenses e where e.vehicle_id = $1)
       ) as snapshot`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname <> 'operations_status'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public' and table_name <> 'operations_status'),
         (select string_agg(concat_ws(':', tablename, policyname, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public')
       ) as snapshot`;
    const rowsBefore = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId, ownerId]);
    const structureBefore = await pool.query<{ snapshot: string }>(structureQuery);

    // Add 0021 to the same history and apply only that (0022 has its own check).
    const through0021 = (
      JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
        entries: Array<{ idx: number; tag: string; when: number }>;
      }
    ).entries.filter(({ idx }) => idx <= 21);
    for (const { tag } of through0021)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0021 })
    );
    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: priorHistory });
    } finally {
      await current.pool.end();
    }
    const rowsAfter = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId, ownerId]);
    if (
      !rowsBefore.rows[0]?.snapshot ||
      rowsBefore.rows[0].snapshot !== rowsAfter.rows[0]?.snapshot
    )
      throw new Error("The operations status upgrade did not preserve the existing rows.");
    const structureAfter = await pool.query<{ snapshot: string }>(structureQuery);
    if (
      !structureBefore.rows[0]?.snapshot ||
      structureBefore.rows[0].snapshot !== structureAfter.rows[0]?.snapshot
    )
      throw new Error(
        "The operations status upgrade must not change an existing table, column, policy or grant."
      );

    const seeded = await pool.query<{ components: string }>(
      "select string_agg(component, ',' order by component) as components from operations_status where last_seen_at is null and last_success_at is null and last_failure_at is null and failure_code is null and backup_bytes is null and version is null"
    );
    if (seeded.rows[0]?.components !== "backup,worker")
      throw new Error("operations_status must start with one empty row per component.");
    const rls = await pool.query(
      "select 1 from pg_class where oid = 'public.operations_status'::regclass and not relrowsecurity"
    );
    if (rls.rowCount !== 1)
      throw new Error("operations_status holds no owner data and has no RLS.");
    const grants = await pool.query<{ grantee: string; granted: string }>(
      `select grantee, string_agg(privilege_type, ',' order by privilege_type) as granted
         from information_schema.role_table_grants
        where table_schema = 'public' and table_name = 'operations_status'
          and grantee in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker', 'PUBLIC')
        group by grantee`
    );
    if (grants.rows.length === 0) throw new Error("The web role cannot read operations_status.");
    for (const { grantee, granted } of grants.rows)
      if (!grantee.endsWith("_app") || granted !== "SELECT")
        throw new Error(`${grantee} has unexpected operations_status grants: ${granted}.`);

    const functions = await pool.query<{
      proname: string;
      proconfig: string[] | null;
      owned_by_migrator: boolean;
      public_execute: boolean;
    }>(
      `select p.proname, p.proconfig,
         p.proowner = (select oid from pg_roles where rolname = current_user) as owned_by_migrator,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as public_execute
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef order by p.proname`
    );
    const expected = [
      "delete_archived_vehicle",
      "latest_applied_migration",
      "record_worker_heartbeat",
      "resolve_guest_link",
      "storage_usage_by_owner"
    ];
    if (functions.rows.map(({ proname }) => proname).join() !== expected.join())
      throw new Error("The SECURITY DEFINER functions are not exactly the five expected ones.");
    for (const row of functions.rows)
      if (
        !row.owned_by_migrator ||
        row.public_execute ||
        !row.proconfig?.includes("search_path=pg_catalog, public, pg_temp")
      )
        throw new Error(`${row.proname} is not hardened (owner, PUBLIC execute or search_path).`);
    const privileges = await pool.query<{ rolname: string; allowed: boolean }>(
      "select r.rolname, has_function_privilege(r.rolname, 'public.record_worker_heartbeat(text)', 'EXECUTE') as allowed from pg_roles r where r.rolname in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker')"
    );
    if (privileges.rows.length === 0) throw new Error("No runtime role was checked.");
    for (const { rolname, allowed } of privileges.rows)
      if (allowed !== rolname.endsWith("_worker"))
        throw new Error(`${rolname} has the wrong EXECUTE privilege on record_worker_heartbeat.`);

    // The bounded columns refuse free text.
    for (const statement of [
      "update operations_status set failure_code = 'Disk full at /var/lib' where component = 'backup'",
      "update operations_status set backup_bytes = 1 where component = 'worker'",
      "update operations_status set version = 'v1 with spaces' where component = 'worker'",
      "insert into operations_status (component) values ('mailer')"
    ]) {
      let refused = false;
      try {
        await pool.query(statement);
      } catch (error) {
        refused = (error as { code?: string }).code === "23514";
      }
      if (!refused) throw new Error(`operations_status must refuse: ${statement}`);
    }
    process.stdout.write(
      "Verified guarded 0020 → 0021 upgrade: existing rows, tables, columns, policies and grants unchanged; operations_status seeded with two empty rows, no RLS, web SELECT only, bounded columns; record_worker_heartbeat hardened and executable by the worker only.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 12b: 0021 → current. The migration adds `users.two_factor_enabled` (false for every
 * existing account) and `two_factors` (no RLS; web SELECT/INSERT/UPDATE/DELETE; nothing for the
 * worker or PUBLIC). Every existing row keeps its values, and no other table, column, policy or
 * grant changes.
 */
async function verifyMilestone12bUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0021-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 21);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const memberId = randomUUID();
    const vehicleId = randomUUID();
    for (const [id, email, role] of [
      [ownerId, "upgrade-0021-owner@example.invalid", "administrator"],
      [memberId, "upgrade-0021-member@example.invalid", "member"]
    ] as const)
      await pool.query(
        "insert into users (id, name, email, email_verified, role, application_access_enabled) values ($1, 'Synthetic 0021 User', $2, true, $3, true)",
        [id, email, role]
      );
    await pool.query(
      "insert into accounts (account_id, provider_id, user_id, password) values ($1::text, 'credential', $1::uuid, 'synthetic-salt:synthetic-hash')",
      [ownerId]
    );
    await pool.query(
      "insert into sessions (token, user_id, expires_at) values ($1, $2, now() + interval '1 day')",
      [`synthetic-0021-${randomUUID()}`, ownerId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0021 Model')",
      [vehicleId, ownerId]
    );
    const rowsQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', id, name, email, email_verified, image, role, application_access_enabled, created_at, updated_at), ',' order by id) from users),
         (select string_agg(row(a.*)::text, ',' order by a.id) from accounts a),
         (select string_agg(row(s.*)::text, ',' order by s.id) from sessions s),
         (select row(v.*)::text from vehicles v where v.id = $1)
       ) as snapshot`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname <> 'two_factors'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public' and table_name <> 'two_factors'
              and not (table_name = 'users' and column_name = 'two_factor_enabled')),
         (select string_agg(concat_ws(':', tablename, policyname, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public')
       ) as snapshot`;
    const rowsBefore = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId]);
    const structureBefore = await pool.query<{ snapshot: string }>(structureQuery);

    // Add 0022 to the same history and apply only that (0023 has its own check).
    const through0022 = (
      JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
        entries: Array<{ idx: number; tag: string; when: number }>;
      }
    ).entries.filter(({ idx }) => idx <= 22);
    for (const { tag } of through0022)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0022 })
    );
    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: priorHistory });
    } finally {
      await current.pool.end();
    }
    const rowsAfter = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId]);
    if (
      !rowsBefore.rows[0]?.snapshot ||
      rowsBefore.rows[0].snapshot !== rowsAfter.rows[0]?.snapshot
    )
      throw new Error("The two-factor upgrade did not preserve the existing rows.");
    const structureAfter = await pool.query<{ snapshot: string }>(structureQuery);
    if (
      !structureBefore.rows[0]?.snapshot ||
      structureBefore.rows[0].snapshot !== structureAfter.rows[0]?.snapshot
    )
      throw new Error(
        "The two-factor upgrade must not change another table, column, policy or grant."
      );

    // Every existing account stays off and has no secret, so it signs in with its password.
    const flags = await pool.query<{ off: boolean; secrets: number }>(
      "select bool_and(not two_factor_enabled) as off, (select count(*)::int from two_factors) as secrets from users"
    );
    if (flags.rows[0]?.off !== true || flags.rows[0]?.secrets !== 0)
      throw new Error("Existing accounts must start with two-factor sign-in off.");
    const column = await pool.query<{ column_default: string; is_nullable: string }>(
      "select column_default, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'two_factor_enabled'"
    );
    if (column.rows[0]?.column_default !== "false" || column.rows[0]?.is_nullable !== "NO")
      throw new Error("users.two_factor_enabled must be NOT NULL DEFAULT false.");

    const rls = await pool.query(
      "select 1 from pg_class where oid = 'public.two_factors'::regclass and not relrowsecurity and not relforcerowsecurity"
    );
    if (rls.rowCount !== 1) throw new Error("two_factors is protected by grants, not RLS.");
    const grants = await pool.query<{ grantee: string; granted: string }>(
      `select grantee, string_agg(privilege_type, ',' order by privilege_type) as granted
         from information_schema.role_table_grants
        where table_schema = 'public' and table_name = 'two_factors'
          and grantee in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker', 'PUBLIC')
        group by grantee`
    );
    if (grants.rows.length === 0) throw new Error("The web role cannot use two_factors.");
    for (const { grantee, granted } of grants.rows)
      if (!grantee.endsWith("_app") || granted !== "DELETE,INSERT,SELECT,UPDATE")
        throw new Error(`${grantee} has unexpected two_factors grants: ${granted}.`);
    const workers = await pool.query<{ rolname: string; allowed: boolean }>(
      "select r.rolname, has_table_privilege(r.rolname, 'public.two_factors', 'SELECT') as allowed from pg_roles r where r.rolname in ('mboard_worker', 'mboard_test_worker')"
    );
    for (const { rolname, allowed } of workers.rows)
      if (allowed) throw new Error(`${rolname} must not read two_factors.`);

    // Deleting an account removes its two-factor row; a negative counter is refused.
    await pool.query(
      "insert into two_factors (user_id, secret, backup_codes) values ($1, 'synthetic', 'synthetic')",
      [memberId]
    );
    let refused = false;
    try {
      await pool.query("update two_factors set failed_verification_count = -1 where user_id = $1", [
        memberId
      ]);
    } catch (error) {
      refused = (error as { code?: string }).code === "23514";
    }
    if (!refused) throw new Error("two_factors must refuse a negative failure count.");
    let duplicate = false;
    try {
      await pool.query(
        "insert into two_factors (user_id, secret, backup_codes) values ($1, 'synthetic', 'synthetic')",
        [memberId]
      );
    } catch (error) {
      duplicate = (error as { code?: string }).code === "23505";
    }
    if (!duplicate) throw new Error("two_factors must hold at most one row per user.");
    await pool.query("delete from users where id = $1", [memberId]);
    const cascaded = await pool.query("select 1 from two_factors where user_id = $1", [memberId]);
    if (cascaded.rowCount !== 0)
      throw new Error("Deleting a user must delete its two_factors row.");
    process.stdout.write(
      "Verified guarded 0021 → current upgrade: existing rows, tables, columns, policies and grants unchanged; every account starts with two-factor off; two_factors without RLS, web-only grants, one row per user, cascade on delete.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 12d upgrade (0022 → 0023): every existing row, policy and grant stays; the three
 * reminder tables arrive empty with forced RLS, so everybody's reminders start switched on; the
 * worker gets its functions and nothing else.
 */
async function verifyMilestone12dUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0022-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 22);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0022 User', 'upgrade-0022@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0022 Model')",
      [vehicleId, ownerId]
    );
    await pool.query(
      "insert into maintenance_schedules (owner_id, vehicle_id, catalogue_key, interval_months, baseline_on) values ($1, $2, 'cabin_filter', 12, '2025-09-23')",
      [ownerId, vehicleId]
    );
    await pool.query(
      "insert into development_emails (recipient, purpose, subject, action_url) values ('upgrade-0022@example.invalid', 'password-reset', 'Synthetic', 'http://127.0.0.1/synthetic')"
    );
    await pool.query(
      "update operations_status set last_success_at = '2026-12-14T01:10:00Z', backup_bytes = 42 where component = 'backup'"
    );
    const rowsQuery = `select concat_ws('|',
         (select string_agg(row(u.*)::text, ',' order by u.id) from users u),
         (select row(v.*)::text from vehicles v where v.id = $1),
         (select string_agg(row(s.*)::text, ',' order by s.id) from maintenance_schedules s),
         (select string_agg(concat_ws(':', id, recipient, purpose, subject, action_url, created_at), ',' order by id) from development_emails),
         (select string_agg(concat_ws(':', component, last_seen_at, last_success_at, last_failure_at, failure_code, backup_bytes, version, updated_at), ',' order by component)
            from operations_status where component <> 'reminders')
       ) as snapshot`;
    // The worker's INSERT on development_emails is the only changed grant (checked below).
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity,
                   case when c.relname = 'development_emails' then '' else c.relacl::text end), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname not like 'reminder\\_%'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public' and table_name not like 'reminder\\_%'
              and (table_name, column_name) not in (('operations_status', 'emails_sent'), ('development_emails', 'body_text'))),
         (select string_agg(concat_ws(':', tablename, policyname, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public' and tablename not like 'reminder\\_%'),
         (select string_agg(concat_ws(':', p.proname, p.prosecdef, p.proacl::text), ',' order by p.proname)
            from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not like '%reminder%')
       ) as snapshot`;
    const rowsBefore = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId]);
    const structureBefore = await pool.query<{ snapshot: string }>(structureQuery);

    const through0023 = (
      JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
        entries: Array<{ idx: number; tag: string; when: number }>;
      }
    ).entries.filter(({ idx }) => idx <= 23);
    for (const { idx, tag } of through0023)
      if (idx === 23)
        await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0023 })
    );
    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: priorHistory });
    } finally {
      await current.pool.end();
    }
    const rowsAfter = await pool.query<{ snapshot: string }>(rowsQuery, [vehicleId]);
    if (
      !rowsBefore.rows[0]?.snapshot ||
      rowsBefore.rows[0].snapshot !== rowsAfter.rows[0]?.snapshot
    )
      throw new Error("The reminder upgrade did not preserve the existing rows.");
    const structureAfter = await pool.query<{ snapshot: string }>(structureQuery);
    if (
      !structureBefore.rows[0]?.snapshot ||
      structureBefore.rows[0].snapshot !== structureAfter.rows[0]?.snapshot
    )
      throw new Error("The reminder upgrade must not change another table, policy or grant.");

    const state = await pool.query<{ rows: number; forced: number; component: number }>(
      `select (select count(*)::int from reminder_preferences) + (select count(*)::int from reminder_digests)
                + (select count(*)::int from reminder_records) as rows,
              (select count(*)::int from pg_class c join pg_policies p on p.tablename = c.relname and p.schemaname = 'public'
                where c.relnamespace = 'public'::regnamespace and c.relname in ('reminder_preferences', 'reminder_digests', 'reminder_records')
                  and c.relrowsecurity and c.relforcerowsecurity) as forced,
              (select count(*)::int from operations_status where component = 'reminders' and last_seen_at is null and emails_sent is null) as component`
    );
    if (state.rows[0]?.rows !== 0 || state.rows[0].forced !== 3 || state.rows[0].component !== 1)
      throw new Error("The reminder tables must start empty with forced RLS and one status row.");

    const facts = await pool.query<{ facts: { preferences: Record<string, boolean> } }>(
      "select reminder_facts() as facts"
    );
    if (
      JSON.stringify(Object.values(facts.rows[0]?.facts.preferences ?? {})) !== "[true,true,true]"
    )
      throw new Error("Existing users must start with every reminder type on.");

    const grants = await pool.query<{ grantee: string; granted: string }>(
      `select grantee, string_agg(table_name || ':' || privilege_type, ',' order by table_name, privilege_type) as granted
         from information_schema.role_table_grants
        where table_schema = 'public'
          and (table_name like 'reminder\\_%' or (table_name = 'development_emails' and grantee like '%worker'))
          and grantee in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker', 'PUBLIC')
        group by grantee`
    );
    if (!grants.rows.some(({ grantee }) => grantee.endsWith("_app")))
      throw new Error("The web role cannot use the reminder tables.");
    for (const { grantee, granted } of grants.rows)
      if (
        granted !==
        (grantee.endsWith("_app")
          ? "reminder_preferences:INSERT,reminder_preferences:SELECT,reminder_preferences:UPDATE,reminder_records:SELECT"
          : "development_emails:INSERT")
      )
        throw new Error(`Unexpected reminder grants for ${grantee}: ${granted}`);
    process.stdout.write(
      "Verified guarded 0022 to 0023 upgrade: rows, grants and policies preserved; reminder tables empty with forced RLS.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 12f upgrade (0023 → 0024; later ones have their own check): a live BMW connection keeps its state, tokens, lease and
 * every other value, down to `updated_at`; all other rows, policies and grants stay; the reminder
 * function keeps its grants; the worker gets the two data-alarm functions and nothing else.
 */
async function verifyMilestone12fUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0023-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 23);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const live = { ownerId: randomUUID(), vehicleId: randomUUID(), connectionId: randomUUID() };
    const stale = { ownerId: randomUUID(), vehicleId: randomUUID(), connectionId: randomUUID() };
    for (const [{ ownerId, vehicleId }, name] of [
      [live, "live"],
      [stale, "stale"]
    ] as const) {
      await pool.query(
        "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0023 User', $2, true, true)",
        [ownerId, `upgrade-0023-${name}@example.invalid`]
      );
      await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
      await pool.query(
        "insert into vehicles (id, owner_id, model, vin) values ($1, $2, 'Synthetic 0023 Model', 'WBADUMMY000000023')",
        [vehicleId, ownerId]
      );
    }
    await pool.query("select set_config('mboard.owner_id', $1, false)", [live.ownerId]);
    await pool.query(
      `insert into bmw_connections (id, owner_id, provider_mode, status, live_enabled, personal_owner_hash,
         encrypted_client_id, encrypted_streaming_username, external_account_hash,
         encrypted_access_token, encrypted_id_token, encrypted_refresh_token,
         access_token_expires_at, id_token_expires_at, refresh_token_expires_at,
         token_version, state_version, lease_owner, lease_expires_at, lease_generation,
         stream_status, last_successful_sync_at, last_measurement_at, updated_at)
       values ($1, $2, 'personal', 'ready', true, 'synthetic-gate',
         'synthetic-client', 'synthetic-stream', 'synthetic-account',
         'synthetic-access', 'synthetic-id', 'synthetic-refresh',
         now() + interval '30 minutes', now() + interval '30 minutes', now() + interval '10 days',
         42, 3, 'synthetic-worker', now() + interval '60 seconds', 17,
         'subscribed', now() - interval '2 hours', now() - interval '3 hours', now() - interval '5 seconds')`,
      [live.connectionId, live.ownerId]
    );
    await pool.query(
      `insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, container_id, enabled, verified_at)
       values ($1, $2, 'personal', $3, 'WBADUMMY000000023', 'synthetic-container', true, now())`,
      [live.ownerId, live.vehicleId, live.connectionId]
    );
    await pool.query(
      "insert into reminder_records (owner_id, vehicle_id, kind, subject_id, cycle_key, recorded_on) values ($1, $2, 'bmw_reauthorization', $3, 'synthetic', '2026-12-20')",
      [live.ownerId, live.vehicleId, live.connectionId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [stale.ownerId]);
    await pool.query(
      `insert into bmw_connections (id, owner_id, provider_mode, status, live_enabled, updated_at)
       values ($1, $2, 'personal', 'authorization_pending', true, now() - interval '30 hours')`,
      [stale.connectionId, stale.ownerId]
    );
    await pool.query(
      `insert into bmw_authorization_attempts (owner_id, connection_id, intended_vehicle_id, status, verification_uri, poll_interval_seconds, next_poll_at, expected_connection_state_version, expires_at)
       values ($1, $2, $3, 'expired', 'https://customer.bmwgroup.com/device', 5, now() - interval '30 hours', 0, now() - interval '29 hours')`,
      [stale.ownerId, stale.connectionId, stale.vehicleId]
    );
    await pool.query(
      "update operations_status set last_success_at = '2026-12-26T01:10:00Z', backup_bytes = 42 where component = 'backup'"
    );

    const newColumns =
      "'last_stream_disconnected_at', 'status_changed_at', 'token_refresh_failing_since'";
    const rowsQuery = `select concat_ws('|',
         (select string_agg(row(u.*)::text, ',' order by u.id) from users u),
         (select string_agg((to_jsonb(c) - array[${newColumns}])::text, ',' order by c.id) from bmw_connections c),
         (select string_agg(row(l.*)::text, ',' order by l.id) from bmw_vehicle_links l),
         (select string_agg(row(a.*)::text, ',' order by a.id) from bmw_authorization_attempts a),
         (select string_agg(to_jsonb(r)::text, ',' order by to_jsonb(r)::text) from reminder_records r),
         (select string_agg(row(o.*)::text, ',' order by o.component) from operations_status o where o.component <> 'data_alarm')
       ) as snapshot`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public'
              and not (table_name = 'bmw_connections' and column_name in (${newColumns}))),
         (select string_agg(concat_ws(':', tablename, policyname, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public'),
         (select string_agg(concat_ws(':', p.proname, p.prosecdef, p.proacl::text), ',' order by p.proname)
            from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not like '%data_alarm%'
              and p.proname <> 'delete_expired_rate_limits')
       ) as snapshot`;
    // Every owner's rows: this connection belongs to a superuser of the throwaway test database.
    const snapshot = async (query: string) => {
      const result = await pool.query<{ snapshot: string }>(query);
      if (!result.rows[0]?.snapshot) throw new Error("The upgrade check read nothing.");
      return result.rows[0].snapshot;
    };
    const rowsBefore = await snapshot(rowsQuery);
    const structureBefore = await snapshot(structureQuery);
    for (const expected of ["synthetic-refresh", "synthetic-worker", "bmw_reauthorization"])
      if (!rowsBefore.includes(expected))
        throw new Error("The upgrade check doesn't see the rows it compares.");

    // Add 0024 to the same history and apply only that.
    const through0024 = (
      JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
        entries: Array<{ idx: number; tag: string; when: number }>;
      }
    ).entries.filter(({ idx }) => idx <= 24);
    for (const { idx, tag } of through0024)
      if (idx === 24)
        await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0024 })
    );
    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: priorHistory });
    } finally {
      await current.pool.end();
    }
    if ((await snapshot(rowsQuery)) !== rowsBefore)
      throw new Error("The BMW reliability upgrade did not preserve the existing rows.");
    if ((await snapshot(structureQuery)) !== structureBefore)
      throw new Error("The BMW reliability upgrade must not change another table or grant.");

    const added = await pool.query<{ filled: number; component: number }>(
      `select (select count(*)::int from bmw_connections where last_stream_disconnected_at is not null
                 or status_changed_at is not null or token_refresh_failing_since is not null) as filled,
              (select count(*)::int from operations_status where component = 'data_alarm' and last_seen_at is null) as component`
    );
    if (added.rows[0]?.filled !== 0 || added.rows[0].component !== 1)
      throw new Error("The new columns must start empty, with one data-alarm row.");

    // A sign-in left unfinished before the upgrade is reminded about, by its last change.
    const facts = await pool.query<{
      facts: { vehicles: Array<{ id: string; bmw: { id: string; status: string } | null }> };
    }>("select reminder_facts() as facts");
    const [vehicle] = facts.rows[0]?.facts.vehicles ?? [];
    if (vehicle?.id !== stale.vehicleId || vehicle.bmw?.status !== "authorization_pending")
      throw new Error("An unfinished sign-in from before the upgrade isn't found.");

    const grants = await pool.query<{ role: string; allowed: boolean }>(
      `select r.rolname as role,
              bool_or(has_function_privilege(r.rolname, p.oid, 'EXECUTE')) as allowed
         from pg_roles r cross join pg_proc p
        where r.rolname in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker')
          and p.pronamespace = 'public'::regnamespace and p.proname in ('data_alarm_facts', 'record_data_alarm')
        group by r.rolname`
    );
    if (!grants.rows.some(({ role }) => role.endsWith("_worker")))
      throw new Error("The worker role is missing in the test database.");
    for (const { role, allowed } of grants.rows)
      if (allowed !== role.endsWith("_worker"))
        throw new Error(`Unexpected data-alarm grant for ${role}.`);
    process.stdout.write(
      "Verified guarded 0023 to 0024 upgrade: a live BMW connection unchanged; rows, grants and policies preserved.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 12g upgrade (0024 → 0025; 0026 has its own check): only two functions change. Every row, table, policy and
 * grant stays; a guest link of an admitted owner resolves as before and one of a withdrawn or
 * unverified owner no longer does; the clean-up of rate-limit rows belongs to the worker alone.
 */
async function verifyMilestone12gUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0024-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 24);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const owners = [
      { name: "admitted", access: true, verified: true, hash: "a".repeat(64) },
      { name: "withdrawn", access: false, verified: true, hash: "b".repeat(64) },
      { name: "unverified", access: true, verified: false, hash: "c".repeat(64) }
    ];
    for (const { name, access, verified, hash } of owners) {
      const ownerId = randomUUID();
      const vehicleId = randomUUID();
      await pool.query(
        "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0024 User', $2, $3, $4)",
        [ownerId, `upgrade-0024-${name}@example.invalid`, verified, access]
      );
      await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
      await pool.query(
        "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0024 Model')",
        [vehicleId, ownerId]
      );
      await pool.query(
        `insert into guest_links (owner_id, vehicle_id, name, token_hash, include_vin, include_factory,
           include_history, include_maintenance, include_modifications, include_wheels_tires,
           include_costs, include_documents, include_photo_places, expires_at, created_by_user_id)
         values ($1, $2, 'Synthetic link', $3, false, true, true, true, true, true, false, false, false,
           now() + interval '7 days', $1)`,
        [ownerId, vehicleId, hash]
      );
    }
    await pool.query(
      `insert into endpoint_rate_limits (key_hash, bucket, window_started_at, expires_at)
       values ('synthetic-old', 'synthetic', now() - interval '3 days', now() - interval '2 days'),
              ('synthetic-new', 'synthetic', now(), now() + interval '1 day')`
    );

    const changed = "('resolve_guest_link', 'delete_expired_rate_limits')";
    const rowsQuery = `select concat_ws('|',
         (select string_agg(row(u.*)::text, ',' order by u.id) from users u),
         (select string_agg(row(v.*)::text, ',' order by v.id) from vehicles v),
         (select string_agg(row(l.*)::text, ',' order by l.id) from guest_links l),
         (select string_agg(row(r.*)::text, ',' order by r.key_hash) from endpoint_rate_limits r),
         (select string_agg(row(o.*)::text, ',' order by o.component) from operations_status o)
       ) as snapshot`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public'),
         (select string_agg(concat_ws(':', tablename, policyname, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public'),
         (select string_agg(concat_ws(':', p.proname, p.prosecdef, p.proconfig::text, p.proacl::text, md5(p.prosrc)), ',' order by p.proname)
            from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not in ${changed}),
         (select concat_ws(':', p.prosecdef, p.proconfig::text, p.proacl::text)
            from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'resolve_guest_link')
       ) as snapshot`;
    // Every owner's rows: this connection belongs to a superuser of the throwaway test database.
    const snapshot = async (query: string) => {
      const result = await pool.query<{ snapshot: string }>(query);
      if (!result.rows[0]?.snapshot) throw new Error("The upgrade check read nothing.");
      return result.rows[0].snapshot;
    };
    const resolves = async (hash: string) =>
      (await pool.query("select 1 from resolve_guest_link($1)", [hash])).rowCount === 1;
    const rowsBefore = await snapshot(rowsQuery);
    const structureBefore = await snapshot(structureQuery);
    for (const { name, hash } of owners)
      if (!(await resolves(hash)))
        throw new Error(`Before the upgrade, the ${name} owner's link must resolve.`);

    // Add 0025 to the same history and apply only that.
    const through0025 = (
      JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
        entries: Array<{ idx: number; tag: string; when: number }>;
      }
    ).entries.filter(({ idx }) => idx <= 25);
    for (const { idx, tag } of through0025)
      if (idx === 25)
        await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0025 })
    );
    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: priorHistory });
    } finally {
      await current.pool.end();
    }
    if ((await snapshot(rowsQuery)) !== rowsBefore)
      throw new Error("The sign-in security upgrade did not preserve the existing rows.");
    if ((await snapshot(structureQuery)) !== structureBefore)
      throw new Error("The sign-in security upgrade must change nothing but its two functions.");
    for (const { name, hash } of owners)
      if ((await resolves(hash)) !== (name === "admitted"))
        throw new Error(`After the upgrade, the ${name} owner's link answers wrongly.`);

    const cleaned = await pool.query<{ deleted: number; left: string }>(
      `select delete_expired_rate_limits(100) as deleted,
              (select string_agg(key_hash, ',') from endpoint_rate_limits where expires_at > now()) as left`
    );
    if (cleaned.rows[0]?.deleted !== 1 || cleaned.rows[0].left !== "synthetic-new")
      throw new Error("The clean-up must delete the expired rate-limit row and no other.");

    const grants = await pool.query<{ role: string; allowed: boolean }>(
      `select r.rolname as role,
              has_function_privilege(r.rolname, 'public.delete_expired_rate_limits(integer)', 'EXECUTE') as allowed
         from pg_roles r
        where r.rolname in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker')`
    );
    if (!grants.rows.some(({ role }) => role.endsWith("_worker")))
      throw new Error("The worker role is missing in the test database.");
    for (const { role, allowed } of grants.rows)
      if (allowed !== role.endsWith("_worker"))
        throw new Error(`Unexpected clean-up grant for ${role}.`);
    process.stdout.write(
      "Verified guarded 0024 to 0025 upgrade: two functions changed; rows, tables, grants and policies preserved.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 12h upgrade (0025 → 0026; 0027 has its own check): a review status, two empty columns,
 * one check and one column grant on `odometer_readings`. Every row keeps its values and status,
 * and nothing else in the schema changes.
 */
async function verifyMilestone12hUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0025-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 25);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    const ownerId = randomUUID();
    const vehicleId = randomUUID();
    await pool.query(
      "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0025 User', 'upgrade-0025@example.invalid', true, true)",
      [ownerId]
    );
    await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
    await pool.query(
      "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0025 Model')",
      [vehicleId, ownerId]
    );
    for (const [km, day, provenance, status] of [
      [1_000, "2026-12-01", "manual", "accepted"],
      [90_000, "2026-12-02", "bmw", "accepted"],
      [1_100, "2026-12-03", "bmw", "needs_review"]
    ])
      await pool.query(
        "insert into odometer_readings (owner_id, vehicle_id, km, measured_at, provenance, review_status, created_by_user_id) values ($1, $2, $3, $4, $5, $6, $1)",
        [ownerId, vehicleId, km, day, provenance, status]
      );

    const added = "('rejected_at', 'rejected_by_user_id')";
    const rowsQuery = `select string_agg((to_jsonb(o) - 'rejected_at' - 'rejected_by_user_id')::text, ',' order by o.id) as snapshot
         from odometer_readings o`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public' and column_name not in ${added}),
         (select string_agg(concat_ws(':', a.attrelid::regclass, a.attname, a.attacl::text), ',' order by a.attrelid::regclass::text, a.attname)
            from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'public'::regnamespace and a.attacl is not null and c.relname <> 'odometer_readings'),
         (select string_agg(concat_ws(':', conrelid::regclass, conname, pg_get_constraintdef(oid)), ',' order by conrelid::regclass::text, conname)
            from pg_constraint where connamespace = 'public'::regnamespace
             and conname not in ('odometer_rejected_consistent', 'odometer_readings_rejected_by_user_id_users_id_fk')),
         (select string_agg(concat_ws(':', tablename, policyname, cmd, roles::text, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public'),
         (select string_agg(concat_ws(':', p.proname, p.prosecdef, p.proconfig::text, p.proacl::text, md5(p.prosrc)), ',' order by p.proname)
            from pg_proc p where p.pronamespace = 'public'::regnamespace)
       ) as snapshot`;
    const snapshot = async (query: string) => {
      const result = await pool.query<{ snapshot: string }>(query);
      if (!result.rows[0]?.snapshot) throw new Error("The upgrade check read nothing.");
      return result.rows[0].snapshot;
    };
    const rowsBefore = await snapshot(rowsQuery);
    const structureBefore = await snapshot(structureQuery);

    // Add 0026 to the same history and apply only that.
    const through0026 = (
      JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8")) as {
        entries: Array<{ idx: number; tag: string; when: number }>;
      }
    ).entries.filter(({ idx }) => idx <= 26);
    for (const { idx, tag } of through0026)
      if (idx === 26)
        await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(
      join(priorHistory, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: through0026 })
    );
    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: priorHistory });
    } finally {
      await current.pool.end();
    }
    if ((await snapshot(rowsQuery)) !== rowsBefore)
      throw new Error("The odometer upgrade did not preserve the existing readings.");
    if ((await snapshot(structureQuery)) !== structureBefore)
      throw new Error("The odometer upgrade must change nothing but odometer_readings.");
    const filled = await pool.query(
      "select 1 from odometer_readings where rejected_at is not null or rejected_by_user_id is not null"
    );
    if (filled.rowCount !== 0) throw new Error("The new odometer columns must start empty.");

    const grants = await pool.query<{ role: string; columns: string | null }>(
      `select r.rolname as role,
              (select string_agg(a.attname, ',' order by a.attname) from pg_attribute a
                where a.attrelid = 'odometer_readings'::regclass and a.attnum > 0 and not a.attisdropped
                  and has_column_privilege(r.rolname, a.attrelid, a.attnum, 'UPDATE')) as columns
         from pg_roles r
        where r.rolname in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker')`
    );
    if (!grants.rows.some(({ role }) => role.endsWith("_app")))
      throw new Error("The web role is missing in the test database.");
    for (const { role, columns } of grants.rows) {
      const expected = role.endsWith("_app")
        ? "rejected_at,rejected_by_user_id,review_status"
        : null;
      if (columns !== expected) throw new Error(`Unexpected odometer grant for ${role}.`);
    }

    // The status, the time and the person belong together.
    for (const set of [
      "review_status = 'rejected'",
      "rejected_at = now()",
      "review_status = 'rejected', rejected_at = now()"
    ]) {
      const refused = await pool.query(`update odometer_readings set ${set}`).then(
        () => false,
        (error: { constraint?: string }) => error.constraint === "odometer_rejected_consistent"
      );
      if (!refused) throw new Error(`The database must refuse: ${set}.`);
    }
    await pool.query(
      "update odometer_readings set review_status = 'rejected', rejected_at = now(), rejected_by_user_id = owner_id where km = 90000"
    );
    process.stdout.write(
      "Verified guarded 0025 to 0026 upgrade: every reading and status preserved; two empty columns, one check and the web role's column grant added; nothing else changed.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}

/**
 * Milestone 12i upgrade (0026 → current): one column and one check on `factory_attachments`. Every
 * row keeps its values, each car picture so far gets the archive as its source, a document gets
 * none, and nothing else in the schema changes.
 */
async function verifyMilestone12iUpgrade(): Promise<void> {
  const pool = new Pool({ connectionString: connectionString as string, max: 1 });
  const priorHistory = await mkdtemp(join(tmpdir(), "mboard-0026-migrations-"));
  try {
    await pool.query(
      "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
    );
    const journal = JSON.parse(
      await readFile(join(migrations, "meta", "_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string; when: number }> };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 26);
    await mkdir(join(priorHistory, "meta"));
    for (const { tag } of journal.entries)
      await copyFile(join(migrations, `${tag}.sql`), join(priorHistory, `${tag}.sql`));
    await writeFile(join(priorHistory, "meta", "_journal.json"), JSON.stringify(journal));
    const prior = createDatabase(connectionString as string);
    try {
      await migrate(prior.db, { migrationsFolder: priorHistory });
    } finally {
      await prior.pool.end();
    }

    // Two owners, each with a car picture and a document: the change must reach every owner's rows.
    const pictures: string[] = [];
    const documents: string[] = [];
    for (const number of [1, 2]) {
      const ownerId = randomUUID();
      const vehicleId = randomUUID();
      await pool.query(
        "insert into users (id, name, email, email_verified, application_access_enabled) values ($1, 'Synthetic 0026 User', $2, true, true)",
        [ownerId, `upgrade-0026-${number}@example.invalid`]
      );
      await pool.query("select set_config('mboard.owner_id', $1, false)", [ownerId]);
      await pool.query(
        "insert into vehicles (id, owner_id, model) values ($1, $2, 'Synthetic 0026 Model')",
        [vehicleId, ownerId]
      );
      for (const [role, name, mediaType, kind, ids] of [
        ["vehicle_image", "BMW vehicle image.webp", "image/webp", "image", pictures],
        ["document", "Synthetic report.pdf", "application/pdf", "document", documents]
      ] as const) {
        const attachmentId = randomUUID();
        await pool.query(
          "insert into attachments (id, owner_id, vehicle_id, storage_key, display_name, media_type, kind, byte_size, sha256) values ($1, $2, $3, $4, $5, $6, $7, 4567, $8)",
          [
            attachmentId,
            ownerId,
            vehicleId,
            randomUUID(),
            name,
            mediaType,
            kind,
            (role === "document" ? "d" : "e").repeat(64)
          ]
        );
        await pool.query(
          "insert into factory_attachments (owner_id, vehicle_id, attachment_id, role) values ($1, $2, $3, $4)",
          [ownerId, vehicleId, attachmentId, role]
        );
        ids.push(attachmentId);
      }
    }
    // As in production, no owner is set while the migration runs.
    await pool.query("select set_config('mboard.owner_id', '', false)");

    const rowsQuery = `select concat_ws('|',
         (select string_agg((to_jsonb(f) - 'image_source')::text, ',' order by f.attachment_id) from factory_attachments f),
         (select string_agg(to_jsonb(a)::text, ',' order by a.id) from attachments a)
       ) as snapshot`;
    const structureQuery = `select concat_ws('|',
         (select string_agg(concat_ws(':', c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text), ',' order by c.relname)
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'),
         (select string_agg(concat_ws(':', table_name, column_name, data_type, is_nullable, column_default), ',' order by table_name, ordinal_position)
            from information_schema.columns where table_schema = 'public' and column_name <> 'image_source'),
         (select string_agg(concat_ws(':', a.attrelid::regclass, a.attname, a.attacl::text), ',' order by a.attrelid::regclass::text, a.attname)
            from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'public'::regnamespace and a.attacl is not null),
         (select string_agg(concat_ws(':', conrelid::regclass, conname, pg_get_constraintdef(oid)), ',' order by conrelid::regclass::text, conname)
            from pg_constraint where connamespace = 'public'::regnamespace
             and conname <> 'factory_attachments_image_source_valid'),
         (select string_agg(indexdef, ',' order by indexname) from pg_indexes where schemaname = 'public'),
         (select string_agg(concat_ws(':', tablename, policyname, cmd, roles::text, qual, with_check), ',' order by tablename, policyname)
            from pg_policies where schemaname = 'public'),
         (select string_agg(concat_ws(':', p.proname, p.prosecdef, p.proconfig::text, p.proacl::text, md5(p.prosrc)), ',' order by p.proname)
            from pg_proc p where p.pronamespace = 'public'::regnamespace)
       ) as snapshot`;
    const snapshot = async (query: string) => {
      const result = await pool.query<{ snapshot: string }>(query);
      if (!result.rows[0]?.snapshot) throw new Error("The upgrade check read nothing.");
      return result.rows[0].snapshot;
    };
    const rowsBefore = await snapshot(rowsQuery);
    const structureBefore = await snapshot(structureQuery);

    const current = createDatabase(connectionString as string);
    try {
      await migrate(current.db, { migrationsFolder: migrations });
    } finally {
      await current.pool.end();
    }
    if ((await snapshot(rowsQuery)) !== rowsBefore)
      throw new Error("The picture upgrade did not preserve the existing rows.");
    if ((await snapshot(structureQuery)) !== structureBefore)
      throw new Error("The picture upgrade must change nothing but factory_attachments.");
    const sources = await pool.query<{ attachment_id: string; image_source: string | null }>(
      "select attachment_id, image_source from factory_attachments"
    );
    if (sources.rowCount !== 4) throw new Error("The upgrade check expected four rows.");
    for (const { attachment_id: id, image_source: source } of sources.rows)
      if (source !== (pictures.includes(id) ? "cardata_archive" : null))
        throw new Error("Every picture so far must come from the archive, and no document may.");

    const grants = await pool.query<{ role: string; allowed: string | null }>(
      `select r.rolname as role,
              (select string_agg(p, ',' order by p) from unnest(array['DELETE', 'INSERT', 'SELECT', 'UPDATE']) p
                where has_table_privilege(r.rolname, 'factory_attachments', p)
                   or (p <> 'DELETE' and has_any_column_privilege(r.rolname, 'factory_attachments', p))) as allowed
         from pg_roles r
        where r.rolname in ('mboard_app', 'mboard_test_app', 'mboard_worker', 'mboard_test_worker')`
    );
    if (!grants.rows.some(({ role }) => role.endsWith("_app")))
      throw new Error("The web role is missing in the test database.");
    for (const { role, allowed } of grants.rows)
      if (allowed !== (role.endsWith("_app") ? "DELETE,INSERT,SELECT" : null))
        throw new Error(`Unexpected factory_attachments grant for ${role}.`);

    // Only a car picture has a source, and only one of the two.
    for (const [ids, source] of [
      [documents, "owner"],
      [documents, "cardata_archive"],
      [pictures, "air_report"]
    ] as const) {
      const refused = await pool
        .query("update factory_attachments set image_source = $2 where attachment_id = $1", [
          ids[0],
          source
        ])
        .then(
          () => false,
          (error: { constraint?: string }) =>
            error.constraint === "factory_attachments_image_source_valid"
        );
      if (!refused) throw new Error(`The database must refuse the picture source ${source}.`);
    }
    await pool.query(
      "update factory_attachments set image_source = 'owner' where attachment_id = $1",
      [pictures[0]]
    );
    process.stdout.write(
      "Verified guarded 0026 to 0027 upgrade: every row preserved, each picture so far marked as the archive's, one check added; row security, policies, grants and functions unchanged.\n"
    );
  } finally {
    await pool.end();
    await rm(priorHistory, { recursive: true, force: true });
  }
}
