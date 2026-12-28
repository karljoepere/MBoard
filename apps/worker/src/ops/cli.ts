/**
 * Milestone 12a operations commands, run by the shell scripts of the tools image
 * (`infra/ops/mboard-ops.sh`). Every command connects with `MBOARD_OPS_DATABASE_URL` (the
 * migration owner on one named database) and prints only counts, checksums, timestamps, bounded
 * codes and random storage keys: never owner content, names, e-mail addresses or secrets.
 *
 *   dump <file> <report>          pg_dump (custom format) and the database report of the same
 *                                 snapshot, so a restore can be compared with exactly what was saved
 *   report                        database report (JSON) for comparing a database with a restore
 *   compare <expected> <actual>   compares two reports; exit 1 on any difference
 *   report-accounts <report>      prints the number of accounts in a report
 *   snapshot-summary <snapshots> <report> <bytes>   what a restore shows before it asks (restic's
 *                                 JSON list of one snapshot, its report, its restored size);
 *                                 exit 5 without an account, 6 when it comes from a newer version
 *   database-size                 the database's size in bytes
 *   telemetry-report              rows of telemetry_samples per day (last 30 days) and its size;
 *                                 read-only
 *   storage-verify                compares the file rows with MBOARD_STORAGE_DIR; exit 1 if not
 *   transfer-check                exit 3 when the target already has an account
 *   purge-after-transfer          signs everyone out, drops unconsumed tokens and turns two-factor
 *                                 sign-in off (one transaction)
 *   purge-after-restore           signs everyone out and drops every verification row; two-factor
 *                                 sign-in stays as it was in the backup (one transaction)
 *   reset-two-factor <email>      lost phone and backup codes (M12b): turns one account's
 *                                 two-factor sign-in off and signs it out (one transaction);
 *                                 exit 3 for an unknown address, 4 without two-factor
 *   withdraw-access <email>       a person may no longer sign in (M12g): signed out everywhere, guest
 *                                 links revoked, BMW signed out; their data stays (one transaction);
 *                                 exit 3 for an unknown address, 4 when nothing was to change,
 *                                 5 for the last administrator
 *   restore-access <email>        gives that access back; exit 3 and 4 as above
 *   record-backup <ok|failed> <bytes|code>   the backup row of Administration → Health
 */
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

import {
  AccessRepository,
  databaseReport,
  formatStorageVerification,
  OPERATIONS_LOCK_TIMEOUT_MS,
  purgeAfterRestore,
  purgeAfterTransfer,
  resetTwoFactor,
  transferTargetUserCount,
  verifyStorage,
  createOperationsDatabase,
  type AccessRefusal,
  type DatabaseReport
} from "@mboard/db";
import { LocalFileStorage, resolveStorageDirectory } from "@mboard/integrations";

import {
  compareReports,
  formatCounts,
  formatTelemetryReport,
  snapshotSummary,
  type BackupReport
} from "./reports";

const FAILURE_CODE = /^[a-z][a-z0-9_]{0,47}$/;
/** A plausible address only; the database decides whether it exists. */
const EMAIL = /^[^\s@]{1,128}@[^\s@]{1,253}$/;

function databaseUrl(): string {
  const value = process.env.MBOARD_OPS_DATABASE_URL;
  if (!value) throw new OpsError("MBOARD_OPS_DATABASE_URL is required.");
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new OpsError("MBOARD_OPS_DATABASE_URL must be a PostgreSQL URL.");
  return value;
}

class OpsError extends Error {}

/** One checked-out connection; the helpers of `@mboard/db` run their transactions on it. */
type Client = Parameters<typeof databaseReport>[0];

async function withClient<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const database = createOperationsDatabase(databaseUrl());
  const client = await database.pool.connect();
  try {
    return await work(client);
  } finally {
    client.release();
    await database.pool.end();
  }
}

/** Withdrawing and restoring access: the same transaction as Administration, without an actor. */
async function withAccess<T>(work: (access: AccessRepository) => Promise<T>): Promise<T> {
  const database = createOperationsDatabase(databaseUrl());
  try {
    return await work(new AccessRepository(database.db));
  } finally {
    await database.pool.end();
  }
}

const ACCESS_REFUSALS: Record<AccessRefusal, { text: string; exitCode: number }> = {
  not_found: { text: "No account has that email address.", exitCode: 3 },
  already_withdrawn: { text: "That account's access is already withdrawn.", exitCode: 4 },
  already_admitted: { text: "That account already has access.", exitCode: 4 },
  never_admitted: {
    text: "That registration was never finished, so it has no access. Send a new invitation.",
    exitCode: 4
  },
  last_administrator: {
    text: "That is the last administrator, whose access can't be withdrawn.",
    exitCode: 5
  },
  // Only with an acting administrator, which a command doesn't have.
  own_access: { text: "Access can't be changed.", exitCode: 2 },
  forbidden: { text: "Access can't be changed.", exitCode: 2 }
};

function accessRefused(refusal: AccessRefusal): number {
  const { text, exitCode } = ACCESS_REFUSALS[refusal];
  process.stdout.write(`${text} Nothing was changed.\n`);
  return exitCode;
}

async function readReport(path: string): Promise<DatabaseReport> {
  return JSON.parse(await readFile(path, "utf8")) as DatabaseReport;
}

/** pg_dump of one exported snapshot, plus the report of that same snapshot. */
async function dumpWithReport(dumpFile: string, reportFile: string): Promise<void> {
  const url = new URL(databaseUrl());
  const database = createOperationsDatabase(url.href);
  const holder = await database.pool.connect();
  const reader = await database.pool.connect();
  try {
    await holder.query("begin isolation level repeatable read read only");
    const exported = await holder.query<{ snapshot: string }>(
      "select pg_export_snapshot() as snapshot"
    );
    const snapshot = exported.rows[0]?.snapshot;
    if (!snapshot) throw new OpsError("The database did not export a snapshot.");
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        "pg_dump",
        [
          "--format=custom",
          "--no-password",
          `--lock-wait-timeout=${OPERATIONS_LOCK_TIMEOUT_MS}`,
          `--snapshot=${snapshot}`,
          `--file=${dumpFile}`
        ],
        {
          stdio: ["ignore", "inherit", "inherit"],
          env: {
            ...process.env,
            PGHOST: url.hostname,
            PGPORT: url.port || "5432",
            PGUSER: decodeURIComponent(url.username),
            PGPASSWORD: decodeURIComponent(url.password),
            PGDATABASE: url.pathname.slice(1)
          }
        }
      );
      child.on("error", reject);
      child.on("close", resolve);
    });
    if (code !== 0) throw new OpsError("pg_dump failed.");
    const report: BackupReport = {
      ...(await databaseReport(reader, { snapshot })),
      ...(process.env.MBOARD_VERSION ? { appVersion: process.env.MBOARD_VERSION } : {})
    };
    await writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    await holder.query("commit");
  } finally {
    holder.release();
    reader.release();
    await database.pool.end();
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "dump": {
      const [dumpFile, reportFile] = rest;
      if (!dumpFile || !reportFile) throw new OpsError("dump needs a dump file and a report file.");
      await dumpWithReport(dumpFile, reportFile);
      process.stdout.write("Database dumped with its report.\n");
      return 0;
    }
    case "report": {
      const report = await withClient((client) => databaseReport(client));
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      return 0;
    }
    case "counts": {
      const report = await withClient((client) => databaseReport(client));
      process.stdout.write(formatCounts(report));
      return report.latestMigration ? 0 : 1;
    }
    case "compare": {
      const [expectedPath, actualPath] = rest;
      if (!expectedPath || !actualPath) throw new OpsError("compare needs two report files.");
      const differences = compareReports(
        await readReport(expectedPath),
        await readReport(actualPath)
      );
      if (differences.length === 0) {
        process.stdout.write("Row counts and checksums match.\n");
        return 0;
      }
      process.stdout.write("Differences between the source and the restore:\n");
      for (const difference of differences)
        process.stdout.write(
          `  ${difference.table}: expected ${difference.expected}, found ${difference.actual}\n`
        );
      return 1;
    }
    case "report-accounts": {
      const [path] = rest;
      if (!path) throw new OpsError("report-accounts needs a report file.");
      process.stdout.write(`${(await readReport(path)).tables.users ?? 0}\n`);
      return 0;
    }
    case "snapshot-summary": {
      const [snapshotsPath, reportPath, bytes] = rest;
      if (!snapshotsPath || !reportPath || !bytes)
        throw new OpsError("snapshot-summary needs a snapshot list, a report file and a size.");
      const summary = snapshotSummary(
        JSON.parse(await readFile(snapshotsPath, "utf8")),
        await readReport(reportPath),
        Number(bytes)
      );
      process.stdout.write(summary.text);
      if (summary.fromNewerVersion) return 6;
      return summary.accounts === 0 ? 5 : 0;
    }
    case "database-size": {
      const size = await withClient((client) =>
        client.query<{ size: string }>("select pg_database_size(current_database())::text as size")
      );
      process.stdout.write(`${size.rows[0]?.size ?? "0"}\n`);
      return 0;
    }
    case "telemetry-report": {
      const text = await withClient(async (client) => {
        await client.query("begin read only");
        const days = await client.query<{ day: string; rows: number }>(
          `select to_char(received_at at time zone 'Europe/Tallinn', 'YYYY-MM-DD') as day, count(*)::int as rows
             from telemetry_samples where received_at >= now() - interval '30 days'
            group by 1 order by 1`
        );
        const table = await client.query<{ rows: number; bytes: string }>(
          `select count(*)::int as rows, pg_total_relation_size('telemetry_samples')::text as bytes
             from telemetry_samples`
        );
        await client.query("commit");
        const { rows, bytes } = table.rows[0]!;
        return formatTelemetryReport({ days: days.rows, rows, bytes: Number(bytes) });
      });
      process.stdout.write(text);
      return 0;
    }
    case "storage-verify": {
      const directory = resolveStorageDirectory({
        APP_ENV: "production",
        MBOARD_STORAGE_DIR: process.env.MBOARD_STORAGE_DIR
      });
      const database = createOperationsDatabase(databaseUrl());
      try {
        const result = await verifyStorage(database.db, new LocalFileStorage(directory));
        process.stdout.write(formatStorageVerification(result));
        return result.consistent ? 0 : 1;
      } finally {
        await database.pool.end();
      }
    }
    case "transfer-check": {
      const count = await withClient((client) => transferTargetUserCount(client));
      if (count > 0) {
        process.stdout.write(
          `The target database already has ${count} account(s); the transfer refuses to overwrite it.\n`
        );
        return 3;
      }
      process.stdout.write("The target database has no account.\n");
      return 0;
    }
    case "purge-after-transfer": {
      const result = await withClient((client) => purgeAfterTransfer(client));
      process.stdout.write(
        `Removed ${result.sessions} session(s), ${result.developmentEmails} captured development email(s), ` +
          `${result.verifications} verification or reset token(s), ${result.invitations} unconsumed invitation(s) ` +
          `and ${result.twoFactorSecrets} two-factor secret(s); two-factor sign-in is off for every account.\n`
      );
      return 0;
    }
    case "purge-after-restore": {
      const result = await withClient((client) => purgeAfterRestore(client));
      process.stdout.write(
        `Signed out ${result.sessions} session(s) and removed ${result.verifications} verification row(s) ` +
          `(reset links, pending code steps, remembered devices); two-factor sign-in is unchanged.\n`
      );
      return 0;
    }
    case "reset-two-factor": {
      const [email, extra] = rest;
      // The address is only matched, never printed: the output holds counts only.
      if (!email || extra !== undefined || !EMAIL.test(email))
        throw new OpsError("reset-two-factor needs exactly one email address.");
      const result = await withClient((client) => resetTwoFactor(client, email));
      if (result.kind === "not_found") {
        process.stdout.write("No account has that email address. Nothing was changed.\n");
        return 3;
      }
      if (result.kind === "not_enabled") {
        process.stdout.write(
          "That account does not use two-factor sign-in. Nothing was changed.\n"
        );
        return 4;
      }
      process.stdout.write(
        `Two-factor sign-in is off for the account. Removed ${result.secrets} secret(s), ` +
          `signed out ${result.sessions} session(s), forgot ${result.rememberedDevices} remembered device(s) ` +
          `and ${result.pendingCodeSteps} pending code step(s). The password and the data are unchanged.\n`
      );
      return 0;
    }
    case "withdraw-access":
    case "restore-access": {
      const [email, extra] = rest;
      // The address is only matched, never printed: the output holds counts only.
      if (!email || extra !== undefined || !EMAIL.test(email))
        throw new OpsError(`${command} needs exactly one email address.`);
      if (command === "restore-access") {
        const restored = await withAccess((access) => access.restore({ email }, null));
        if (!restored.ok) return accessRefused(restored.error);
        process.stdout.write(
          "The person can sign in again. Their guest links stay revoked, and BMW needs a new sign-in.\n"
        );
        return 0;
      }
      const withdrawn = await withAccess((access) => access.withdraw({ email }, null));
      if (!withdrawn.ok) return accessRefused(withdrawn.error);
      const { sessions, guestLinks, bmwSignIns, bmwConnections } = withdrawn.value;
      process.stdout.write(
        `Access is withdrawn. Signed out ${sessions} session(s), revoked ${guestLinks} guest link(s), ` +
          `cancelled ${bmwSignIns} open BMW sign-in(s) and signed out ${bmwConnections} BMW connection(s). ` +
          "The person's data is unchanged.\n"
      );
      return 0;
    }
    case "record-backup": {
      const [outcome, value] = rest;
      if (outcome === "ok") {
        const bytes = Number(value);
        if (!Number.isSafeInteger(bytes) || bytes < 0) throw new OpsError("Invalid byte count.");
        await withClient((client) =>
          client.query(
            "update public.operations_status set last_success_at = now(), backup_bytes = $1, failure_code = null, updated_at = now() where component = 'backup'",
            [bytes]
          )
        );
        return 0;
      }
      if (outcome === "failed") {
        const code = value && FAILURE_CODE.test(value) ? value : "backup_failed";
        await withClient((client) =>
          client.query(
            "update public.operations_status set last_failure_at = now(), failure_code = $1, updated_at = now() where component = 'backup'",
            [code]
          )
        );
        return 0;
      }
      throw new OpsError("record-backup needs ok <bytes> or failed <code>.");
    }
    default:
      throw new OpsError(`Unknown command ${command ?? "(none)"}.`);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Only our own messages are printed; database errors could contain values, so only their
    // SQLSTATE code is shown.
    if (error instanceof OpsError) process.stderr.write(`${error.message}\n`);
    else {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code: unknown }).code)
          : "unknown";
      process.stderr.write(`The operation stopped with an unexpected error (code ${code}).\n`);
    }
    process.exitCode = 2;
  }
);
