import "server-only";

import { statfs } from "node:fs/promises";

import type { AccessStatus } from "@mboard/db";
import type { ApplicationPrincipal } from "@mboard/domain";

import { emailIsCaptured, getServerEnvironment } from "./env";
import { administrationRepository, operationsStatusRepository } from "./services";

export type AdministrationHealth = {
  database: { reachable: boolean; latestMigration: string | null };
  /** `null` when the storage directory's disk can't be read. */
  freeDiskBytes: number | null;
  totalDiskBytes: number | null;
  storedBytes: number;
  email: "Development capture" | "Resend" | "Not configured";
  /** M12a: from `operations_status`; `null` when the status can't be read. */
  backup: {
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    /** The last run saved its backup but found the disk almost full (`disk_low`). */
    diskLow: boolean;
    backupBytes: number | null;
  } | null;
  worker: { lastSeenAt: string | null; version: string | null } | null;
  /** M12d: the daily reminder run. */
  reminders: {
    lastRunAt: string | null;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    emailsSent: number | null;
  } | null;
  /** M12f: the worker's hourly data alarm; no code means everything was fine. */
  dataAlarm: { lastCheckedAt: string | null; failureCodes: string[] } | null;
};

async function operationsHealth(): Promise<
  Pick<AdministrationHealth, "backup" | "worker" | "reminders" | "dataAlarm">
> {
  try {
    const status = await operationsStatusRepository.read();
    return {
      backup: {
        lastSuccessAt: status.backup.lastSuccessAt?.toISOString() ?? null,
        lastFailureAt: status.backup.lastFailureAt?.toISOString() ?? null,
        // Other failure codes stay in the database.
        diskLow: status.backup.failureCode === "disk_low",
        backupBytes: status.backup.backupBytes
      },
      worker: {
        lastSeenAt: status.worker.lastSeenAt?.toISOString() ?? null,
        version: status.worker.version
      },
      reminders: {
        lastRunAt: status.reminders.lastRunAt?.toISOString() ?? null,
        lastSuccessAt: status.reminders.lastSuccessAt?.toISOString() ?? null,
        lastFailureAt: status.reminders.lastFailureAt?.toISOString() ?? null,
        emailsSent: status.reminders.emailsSent
      },
      dataAlarm: {
        lastCheckedAt: status.dataAlarm.lastCheckedAt?.toISOString() ?? null,
        failureCodes: status.dataAlarm.failureCodes
      }
    };
  } catch {
    return { backup: null, worker: null, reminders: null, dataAlarm: null };
  }
}

async function diskSpace(): Promise<
  Pick<AdministrationHealth, "freeDiskBytes" | "totalDiskBytes">
> {
  try {
    const stats = await statfs(getServerEnvironment().storageDirectory);
    return {
      freeDiskBytes: stats.bavail * stats.bsize,
      totalDiskBytes: stats.blocks * stats.bsize
    };
  } catch {
    return { freeDiskBytes: null, totalDiskBytes: null };
  }
}

async function databaseHealth(): Promise<AdministrationHealth["database"]> {
  try {
    return { reachable: true, latestMigration: await administrationRepository.latestMigration() };
  } catch {
    return { reachable: false, latestMigration: null };
  }
}

const ACCESS_STATUS = {
  admitted: "Admitted",
  withdrawn: "Access withdrawn",
  pending: "Pending"
} as const satisfies Record<AccessStatus, string>;

/**
 * Accounts, storage sums and real health values for an administrator, or `null` for everyone
 * else (the caller answers "not found"). Operational metadata only: no vehicle, record or file.
 */
export async function administrationOverview(principal: ApplicationPrincipal) {
  if (principal.role !== "administrator") return null;
  const [accounts, database, disk, operations] = await Promise.all([
    administrationRepository.users(),
    databaseHealth(),
    diskSpace(),
    operationsHealth()
  ]);
  const environment = getServerEnvironment();
  const users = accounts.map((account) => ({
    id: account.id,
    email: account.email,
    role: account.role,
    status: ACCESS_STATUS[account.access],
    joinedAt: account.joinedAt.toISOString(),
    lastSignInAt: account.lastSignInAt?.toISOString() ?? null,
    storedBytes: account.documentBytes + account.galleryBytes
  }));
  const health: AdministrationHealth = {
    database,
    ...disk,
    storedBytes: users.reduce((sum, { storedBytes }) => sum + storedBytes, 0),
    email: emailIsCaptured(environment)
      ? "Development capture"
      : environment.EMAIL_DELIVERY_MODE === "external" && environment.EMAIL_PROVIDER_API_KEY
        ? "Resend"
        : "Not configured",
    ...operations
  };
  return { users, health };
}
