/**
 * M12c performance baseline (docs/TESTING.md): `EXPLAIN (ANALYZE, BUFFERS)` of the reads that grow
 * with a vehicle's history, for the synthetic owner of `perf-seed.ts`, in the isolated
 * `mboard_test` database only, as the web runtime role with the owner's RLS context. The SQL
 * mirrors the repositories' queries (same predicates, joins and order). Read-only: every plan runs
 * inside a transaction that is rolled back.
 *
 * Run after the performance seed: `pnpm --filter @mboard/web e2e:perf-explain`.
 */
import { database } from "../lib/server/database";
import { getServerEnvironment } from "../lib/server/env";

const environment = getServerEnvironment();
if (environment.APP_ENV !== "test")
  throw new Error("The performance plans are allowed only with APP_ENV=test.");
if (new URL(process.env.DATABASE_URL ?? "http://invalid").pathname !== "/mboard_test")
  throw new Error("The performance plans read only the mboard_test database.");

const queries: Array<{ name: string; sql: string }> = [
  {
    name: "Expenses page: every expense with refuel and event (ExpenseStatisticsRepository)",
    sql: `select e.id, e.occurred_on, e.occurred_on_latest, e.category, e.amount_cents, e.amount_precision,
            e.description, e.event_id, e.created_at, r.id as refuel_id, s.ownership_scope
          from expenses e
          left join refuels r on r.owner_id = e.owner_id and r.expense_id = e.id
          left join service_events s on s.owner_id = e.owner_id and s.vehicle_id = e.vehicle_id and s.id = e.event_id
          where e.owner_id = $1 and e.vehicle_id = $2
          order by e.occurred_on, e.created_at, e.id`
  },
  {
    name: "History/Maintenance: service events (listEvents)",
    sql: `select * from service_events where owner_id = $1 and vehicle_id = $2
          order by occurred_on desc, created_at desc, id desc`
  },
  {
    name: "History: work items of every event",
    sql: `select w.* from service_event_work_items w
          join service_events s on s.owner_id = w.owner_id and s.id = w.event_id
          where s.owner_id = $1 and s.vehicle_id = $2 order by w.event_id, w.position`
  },
  {
    name: "History: standalone and event expenses without refuels (listExpenses)",
    sql: `select e.* from expenses e
          where e.owner_id = $1 and e.vehicle_id = $2
            and not exists (select 1 from refuels r where r.owner_id = e.owner_id and r.expense_id = e.id)
          order by e.occurred_on desc, e.created_at desc, e.id desc`
  },
  {
    name: "My Garage: odometer history (OdometerRepository.history)",
    sql: `select * from odometer_readings where owner_id = $1 and vehicle_id = $2
          order by measured_at desc, created_at desc`
  },
  {
    name: "Every page: latest accepted odometer (latestApplicable)",
    sql: `select * from odometer_readings where owner_id = $1 and vehicle_id = $2 and review_status = 'accepted'
          order by measured_at desc, created_at desc limit 1`
  },
  {
    name: "Fuel: refuels with stations",
    sql: `select r.*, f.* from refuels r join fuel_stations f on f.owner_id = r.owner_id and f.id = r.station_id
          where r.owner_id = $1 and r.vehicle_id = $2 order by r.refuelled_at desc, r.id desc`
  },
  {
    name: "Gallery: first page of 30 (listPhotos)",
    sql: `select * from gallery_photos where owner_id = $1 and vehicle_id = $2
          order by coalesce(taken_local, (created_at at time zone 'Europe/Tallinn')) desc, created_at desc, id desc
          limit 31`
  },
  {
    name: "Overview: latest telemetry per descriptor (TelemetryRepository.latest)",
    sql: `select s.descriptor, l.measured_at, s.received_at, s.normalized_value
          from telemetry_latest l join telemetry_samples s on s.id = l.sample_id
          where l.owner_id = $1 and l.vehicle_id = $2 and l.provider_mode = 'mock' and s.provider_mode = 'mock'`
  }
];

async function main() {
  const owner = await database.pool.query<{ id: string }>(
    "select id from users where email = 'e2e-perf-owner@example.invalid'"
  );
  const ownerId = owner.rows[0]?.id;
  if (!ownerId) throw new Error("Run perf-seed.ts first.");
  const client = await database.pool.connect();
  try {
    await client.query("begin read only");
    await client.query("select set_config('mboard.owner_id', $1, true)", [ownerId]);
    const vehicle = await client.query<{ id: string }>(
      "select id from vehicles where owner_id = $1 limit 1",
      [ownerId]
    );
    const vehicleId = vehicle.rows[0]?.id;
    if (!vehicleId) throw new Error("The performance owner has no vehicle.");
    for (const query of queries) {
      // One warm run, then the measured plan.
      await client.query(query.sql, [ownerId, vehicleId]);
      const plan = await client.query<{ "QUERY PLAN": string }>(
        `explain (analyze, buffers) ${query.sql}`,
        [ownerId, vehicleId]
      );
      process.stdout.write(`\n## ${query.name}\n`);
      for (const row of plan.rows) process.stdout.write(`${row["QUERY PLAN"]}\n`);
    }
  } finally {
    await client.query("rollback");
    client.release();
  }
}

void main().finally(() => database.pool.end());
