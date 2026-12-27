import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { z } from "zod";

import migrationJournal from "../migrations/meta/_journal.json";
import type { MBoardDatabase } from "./client";
import { operationsStatus } from "./schema";
import { migrationTag } from "./settings-repository";

/**
 * Milestone 12a: operations status (Administration → Health), the database report that backup
 * verification and restores compare, and the one-time cleanup after the owner's data moved to
 * production. Nothing here reads or returns owner content: only counts, checksums, timestamps and
 * bounded codes.
 */

export type WorkerStatus = { lastSeenAt: Date | null; version: string | null };
export type BackupStatus = {
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  failureCode: string | null;
  backupBytes: number | null;
};
export type RemindersStatus = {
  lastRunAt: Date | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  failureCode: string | null;
  /** Emails sent on the day of the last run. */
  emailsSent: number | null;
};
/** The worker's hourly data alarm (M12f); several codes when several conditions hold. */
export type DataAlarmStatus = { lastCheckedAt: Date | null; failureCodes: string[] };
export type OperationsStatus = {
  dataAlarm: DataAlarmStatus;
  worker: WorkerStatus;
  backup: BackupStatus;
  reminders: RemindersStatus;
};

/** A worker version is shown in Administration; anything else is stored as `null`. */
export const WORKER_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;

export class OperationsStatusRepository {
  constructor(private readonly db: MBoardDatabase) {}

  /** The web role's read (SELECT only). Missing rows read as "never seen". */
  async read(): Promise<OperationsStatus> {
    const rows = await this.db.select().from(operationsStatus);
    const worker = rows.find((row) => row.component === "worker");
    const backup = rows.find((row) => row.component === "backup");
    const reminders = rows.find((row) => row.component === "reminders");
    const dataAlarm = rows.find((row) => row.component === "data_alarm");
    return {
      dataAlarm: {
        lastCheckedAt: dataAlarm?.lastSeenAt ?? null,
        failureCodes: dataAlarm?.failureCode?.split(",") ?? []
      },
      worker: { lastSeenAt: worker?.lastSeenAt ?? null, version: worker?.version ?? null },
      backup: {
        lastSuccessAt: backup?.lastSuccessAt ?? null,
        lastFailureAt: backup?.lastFailureAt ?? null,
        failureCode: backup?.failureCode ?? null,
        backupBytes: backup?.backupBytes ?? null
      },
      reminders: {
        lastRunAt: reminders?.lastSeenAt ?? null,
        lastSuccessAt: reminders?.lastSuccessAt ?? null,
        lastFailureAt: reminders?.lastFailureAt ?? null,
        failureCode: reminders?.failureCode ?? null,
        emailsSent: reminders?.emailsSent ?? null
      }
    };
  }

  /** The worker role's only write, through the SECURITY DEFINER function of migration 0021. */
  async recordWorkerHeartbeat(version: string): Promise<void> {
    const bounded = WORKER_VERSION_PATTERN.test(version) ? version : null;
    await this.db.execute(sql`select public.record_worker_heartbeat(${bounded})`);
  }
}

const dataAlarmFactsSchema = z.object({
  connections: z.array(
    z.object({
      status: z.enum([
        "ready",
        "reauthorization_required",
        "authorization_pending",
        "mapping_required"
      ]),
      since: z.coerce.date(),
      lastDataAt: z.coerce.date().nullable(),
      refreshFailingSince: z.coerce.date().nullable()
    })
  ),
  remindersFailed: z.boolean()
});

/** States and times of every personal BMW connection, without anything that names it. */
export type DataAlarmFacts = z.infer<typeof dataAlarmFactsSchema>;

/** The worker's data alarm, through the two functions of migration 0024 only. */
export class DataAlarmRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async facts(now: Date): Promise<DataAlarmFacts> {
    const result = await this.db.execute<{ facts: unknown }>(
      sql`select public.data_alarm_facts(${now.toISOString()}::timestamptz) as facts`
    );
    return dataAlarmFactsSchema.parse(result.rows[0]?.facts);
  }

  async record(now: Date, failureCodes: readonly string[]): Promise<void> {
    await this.db.execute(
      sql`select public.record_data_alarm(
            ${now.toISOString()}::timestamptz, ${failureCodes.length > 0 ? failureCodes.join(",") : null}::text
          )`
    );
  }
}

/** One connection (a `pg.Client` or a checked-out pool client): the helpers use transactions. */
type Queryable = Pick<PoolClient, "query">;

/** Tables whose content is compared by checksum after a restore (the canonical records). */
export const CHECKSUM_TABLES = [
  "users",
  "vehicles",
  "odometer_readings",
  "service_events",
  "expenses",
  "attachments",
  "gallery_photos",
  "refuels",
  "tire_sets",
  "modifications"
] as const;

export type DatabaseReport = {
  /** The newest applied migration's tag, or `null` when none is known. */
  latestMigration: string | null;
  /** The newest migration this code ships. */
  expectedMigration: string;
  /** Row count per table of the `public` schema. */
  tables: Record<string, number>;
  /** A stable MD5 over each checksum table's rows (in UTC, ordered by primary key). */
  checksums: Record<string, string>;
};

/** The newest migration tag in the journal shipped with this code. */
export function newestShippedMigration(): string {
  const newest = migrationJournal.entries.reduce((latest, entry) =>
    entry.when > latest.when ? entry : latest
  );
  return newest.tag;
}

/**
 * Counts and checksums for comparing a database with its restored copy. Must run as the
 * migration owner (a superuser in the PostgreSQL container), because forced RLS hides every row
 * from other roles without an owner context. Read-only.
 */
export async function databaseReport(
  client: Queryable,
  options: { snapshot?: string } = {}
): Promise<DatabaseReport> {
  await client.query("begin read only isolation level repeatable read");
  try {
    // A snapshot exported by `pg_export_snapshot()` makes the report see exactly what a
    // `pg_dump --snapshot` of the same moment contains (the backup's manifest).
    if (options.snapshot !== undefined) {
      if (!/^[0-9A-F]+-[0-9A-F]+-[0-9A-F]+$/i.test(options.snapshot))
        throw new Error("invalid_snapshot");
      await client.query(`set transaction snapshot '${options.snapshot}'`);
    }
    await client.query("set local timezone = 'UTC'");
    const tables = await client.query<{ relname: string }>(
      "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname"
    );
    const counts: Record<string, number> = {};
    for (const { relname } of tables.rows) {
      const result = await client.query<{ count: string }>(
        `select count(*)::text as count from public.${quoteIdentifier(relname)}`
      );
      counts[relname] = Number(result.rows[0]?.count ?? 0);
    }
    const checksums: Record<string, string> = {};
    for (const table of CHECKSUM_TABLES) {
      if (!(table in counts)) continue;
      const result = await client.query<{ checksum: string }>(
        `select md5(coalesce(string_agg(t::text, E'\\n' order by t.id), '')) as checksum from public.${quoteIdentifier(table)} t`
      );
      checksums[table] = result.rows[0]?.checksum ?? "";
    }
    const migrations = await client.query<{ latest: string | null }>(
      "select case when to_regclass('drizzle.__drizzle_migrations') is null then null else (select max(created_at)::text from drizzle.__drizzle_migrations) end as latest"
    );
    const latest = migrations.rows[0]?.latest ?? null;
    return {
      latestMigration: migrationTag(latest === null ? null : Number(latest)),
      expectedMigration: newestShippedMigration(),
      tables: counts,
      checksums
    };
  } finally {
    await client.query("rollback");
  }
}

function quoteIdentifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error("unexpected_table_name");
  return `"${name}"`;
}

/**
 * The number of accounts in a transfer target, or `0` when it has no schema yet. The initial
 * transfer refuses any target with an account: it must never overwrite real data.
 */
export async function transferTargetUserCount(client: Queryable): Promise<number> {
  const result = await client.query<{ count: string | null }>(
    "select case when to_regclass('public.users') is null then '0' else (select count(*)::text from public.users) end as count"
  );
  return Number(result.rows[0]?.count ?? 0);
}

/** Whether this code ships the migration; `false` means the data comes from a newer version. */
export function shipsMigration(tag: string): boolean {
  return migrationJournal.entries.some((entry) => entry.tag === tag);
}

export type RestorePurgeResult = { sessions: number; verifications: number };

/**
 * After a disaster restore, in one transaction: sign everyone out and drop every verification row
 * (password-reset tokens, pending code steps, remembered two-factor devices), because access
 * withdrawn after the backup would otherwise come back. Unlike `purgeAfterTransfer`, two-factor
 * sign-in stays on: the restored secrets belong to the same environment. Runs as the migration
 * owner.
 */
export async function purgeAfterRestore(client: Queryable): Promise<RestorePurgeResult> {
  await client.query("begin");
  try {
    const sessions = await client.query("delete from public.sessions");
    const verifications = await client.query("delete from public.verifications");
    await client.query("commit");
    return { sessions: sessions.rowCount ?? 0, verifications: verifications.rowCount ?? 0 };
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

export type TransferPurgeResult = {
  sessions: number;
  developmentEmails: number;
  verifications: number;
  invitations: number;
  /** Two-factor secrets removed (M12b); the accounts can turn two-factor on again. */
  twoFactorSecrets: number;
};

/**
 * After the owner's development data was restored into production, in one transaction: sign
 * everyone out, drop the captured development emails (they hold action URLs) and every
 * unconsumed verification, password-reset and invitation token, and turn two-factor sign-in off
 * (M12b, ADR-027): its secrets and backup codes are encrypted with the source environment's
 * `BETTER_AUTH_SECRET`, so production could never check them; the owner turns it on again.
 * Nothing else is touched. Runs as the migration owner.
 */
export async function purgeAfterTransfer(client: Queryable): Promise<TransferPurgeResult> {
  await client.query("begin");
  try {
    const sessions = await client.query("delete from public.sessions");
    const developmentEmails = await client.query("delete from public.development_emails");
    const verifications = await client.query("delete from public.verifications");
    const invitations = await client.query(
      "delete from public.invitations where consumed_at is null"
    );
    // A dump from before migration 0022 has neither the table nor the column; the transfer runs
    // the migrations first, so both exist here.
    const twoFactorSecrets = await client.query("delete from public.two_factors");
    await client.query(
      "update public.users set two_factor_enabled = false, updated_at = now() where two_factor_enabled"
    );
    await client.query("commit");
    return {
      sessions: sessions.rowCount ?? 0,
      developmentEmails: developmentEmails.rowCount ?? 0,
      verifications: verifications.rowCount ?? 0,
      invitations: invitations.rowCount ?? 0,
      twoFactorSecrets: twoFactorSecrets.rowCount ?? 0
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}
