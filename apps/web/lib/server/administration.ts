import "server-only";

import { statfs } from "node:fs/promises";

import type { ApplicationPrincipal } from "@mboard/domain";

import { getServerEnvironment } from "./env";
import { administrationRepository } from "./services";

export type AdministrationHealth = {
  database: { reachable: boolean; latestMigration: string | null };
  /** `null` when the storage directory's disk can't be read. */
  freeDiskBytes: number | null;
  storedBytes: number;
  email: "Development capture" | "Not configured";
  backups: "Not configured";
};

async function freeDiskBytes(): Promise<number | null> {
  try {
    const stats = await statfs(getServerEnvironment().storageDirectory);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

async function databaseHealth(): Promise<AdministrationHealth["database"]> {
  try {
    return { reachable: true, latestMigration: await administrationRepository.latestMigration() };
  } catch {
    return { reachable: false, latestMigration: null };
  }
}

/**
 * Accounts, storage sums and real health values for an administrator, or `null` for everyone
 * else (the caller answers "not found"). Operational metadata only: no vehicle, record or file.
 */
export async function administrationOverview(principal: ApplicationPrincipal) {
  if (principal.role !== "administrator") return null;
  const [accounts, database, free] = await Promise.all([
    administrationRepository.users(),
    databaseHealth(),
    freeDiskBytes()
  ]);
  const environment = getServerEnvironment();
  const users = accounts.map((account) => ({
    id: account.id,
    email: account.email,
    role: account.role,
    status: account.admitted ? ("Admitted" as const) : ("Pending" as const),
    joinedAt: account.joinedAt.toISOString(),
    lastSignInAt: account.lastSignInAt?.toISOString() ?? null,
    storedBytes: account.documentBytes + account.galleryBytes
  }));
  const health: AdministrationHealth = {
    database,
    freeDiskBytes: free,
    storedBytes: users.reduce((sum, { storedBytes }) => sum + storedBytes, 0),
    // External delivery has no provider yet and fails closed, so it counts as not configured.
    email:
      environment.EMAIL_DELIVERY_MODE === "capture" && environment.APP_ENV !== "production"
        ? "Development capture"
        : "Not configured",
    backups: "Not configured"
  };
  return { users, health };
}
