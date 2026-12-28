import { and, eq, isNull, ne, or, sql } from "drizzle-orm";

import { disconnectBmwConnection, lockBmwConnections } from "./bmw-repositories";
import type { MBoardDatabase, MBoardTransaction } from "./client";
import {
  auditRecords,
  bmwAuthorizationAttempts,
  bmwConnections,
  guestLinks,
  sessions,
  users
} from "./schema";

/** One account, by ID (Administration) or by address (`mboard-ops`). */
export type AccessTarget = { userId: string } | { email: string };

/**
 * - `admitted`: the person can sign in.
 * - `withdrawn`: they could, until an administrator withdrew their access; everything they had
 *   stays and access can be given back.
 * - `pending`: a registration that never became an account; a new invitation replaces it.
 */
export type AccessStatus = "admitted" | "withdrawn" | "pending";

export type AccessRefusal =
  | "forbidden"
  | "not_found"
  | "own_access"
  | "last_administrator"
  | "already_withdrawn"
  | "already_admitted"
  | "never_admitted";

export type WithdrawnCounts = {
  sessions: number;
  guestLinks: number;
  bmwSignIns: number;
  bmwConnections: number;
};

export type AccessResult<T> = { ok: true; value: T } | { ok: false; error: AccessRefusal };

/**
 * Whether the account was ever admitted: the first administrator is by the bootstrap command, and
 * everyone else by a used invitation, whose row stays. For select lists and conditions on `users`;
 * the names are written out because Drizzle drops a column's table in a single-table select list,
 * and `id` would then mean the invitation's.
 */
export const everAdmitted = sql<boolean>`(users.application_access_enabled or users.role = 'administrator' or exists (select 1 from invitations as used where used.consumed_by_user_id = users.id))`;

export function accessStatus(account: { admitted: boolean; everAdmitted: boolean }): AccessStatus {
  if (account.admitted) return "admitted";
  return account.everAdmitted ? "withdrawn" : "pending";
}

class AccessRefused extends Error {
  constructor(readonly code: AccessRefusal) {
    super("The change of access was refused.");
  }
}

function targetCondition(target: AccessTarget) {
  return "userId" in target
    ? eq(users.id, target.userId)
    : sql`lower(${users.email}) = ${target.email.trim().toLowerCase()}`;
}

/**
 * Milestone 12g (ADR-031): withdrawing a person's access and giving it back, for Administration
 * (with the acting administrator) and for the server's `mboard-ops` commands (`actorUserId` null:
 * whoever can run them has the server). Counts only; nothing of the person's data is read.
 */
export class AccessRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async status(target: AccessTarget): Promise<AccessStatus | null> {
    const [account] = await this.db
      .select({ admitted: users.applicationAccessEnabled, everAdmitted })
      .from(users)
      .where(targetCondition(target))
      .limit(1);
    return account ? accessStatus(account) : null;
  }

  /**
   * In one transaction: no more sign-ins, every session deleted, every guest link revoked, open
   * BMW sign-ins cancelled and the BMW connection signed out, which ends its stream the next time
   * the worker renews its lease. The person's records, files and connection row stay.
   */
  async withdraw(
    target: AccessTarget,
    actorUserId: string | null
  ): Promise<AccessResult<WithdrawnCounts>> {
    return this.change(target, actorUserId, async (tx, account, now) => {
      if (account.id === actorUserId) throw new AccessRefused("own_access");
      if (account.status !== "admitted")
        throw new AccessRefused(
          account.status === "withdrawn" ? "already_withdrawn" : "never_admitted"
        );
      if (account.role === "administrator") {
        const [other] = await tx
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              eq(users.role, "administrator"),
              eq(users.applicationAccessEnabled, true),
              ne(users.id, account.id)
            )
          )
          .limit(1);
        if (!other) throw new AccessRefused("last_administrator");
      }
      await tx
        .update(users)
        .set({ applicationAccessEnabled: false, updatedAt: now })
        .where(eq(users.id, account.id));
      const removedSessions = await tx
        .delete(sessions)
        .where(eq(sessions.userId, account.id))
        .returning({ id: sessions.id });
      const revokedLinks = await tx
        .update(guestLinks)
        .set({ revokedAt: now, updatedAt: now })
        .where(and(eq(guestLinks.ownerId, account.id), isNull(guestLinks.revokedAt)))
        .returning({ id: guestLinks.id });
      const bmw = await this.stopBmw(tx, account.id);
      const counts: WithdrawnCounts = {
        sessions: removedSessions.length,
        guestLinks: revokedLinks.length,
        ...bmw
      };
      await tx.insert(auditRecords).values({
        ownerId: account.id,
        actorUserId,
        action: "account.access_withdrawn",
        entityType: "user",
        entityId: account.id,
        safeSummary: `Access was withdrawn ${actorUserId ? "by an administrator" : "with the server command"} (sessions: ${counts.sessions}, guest links: ${counts.guestLinks}, BMW sign-ins: ${counts.bmwSignIns}, BMW connections: ${counts.bmwConnections}).`
      });
      return counts;
    });
  }

  /** The person can sign in again. Guest links stay revoked and BMW needs a new sign-in. */
  async restore(target: AccessTarget, actorUserId: string | null): Promise<AccessResult<true>> {
    return this.change<true>(target, actorUserId, async (tx, account, now) => {
      if (account.status !== "withdrawn")
        throw new AccessRefused(
          account.status === "admitted" ? "already_admitted" : "never_admitted"
        );
      // A sign-in that was half-way through when access was withdrawn may have left a session
      // behind; it has been useless since, and must not come alive now.
      await tx.delete(sessions).where(eq(sessions.userId, account.id));
      await tx
        .update(users)
        .set({ applicationAccessEnabled: true, updatedAt: now })
        .where(eq(users.id, account.id));
      await tx.insert(auditRecords).values({
        ownerId: account.id,
        actorUserId,
        action: "account.access_restored",
        entityType: "user",
        entityId: account.id,
        safeSummary: `Access was given back ${actorUserId ? "by an administrator" : "with the server command"}.`
      });
      return true;
    });
  }

  private async change<T>(
    target: AccessTarget,
    actorUserId: string | null,
    work: (
      tx: MBoardTransaction,
      account: { id: string; role: "member" | "administrator"; status: AccessStatus },
      now: Date
    ) => Promise<T>
  ): Promise<AccessResult<T>> {
    try {
      const value = await this.db.transaction(async (tx) => {
        // One change at a time, so two administrators can't withdraw each other's access.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended('mboard:account-access', 0))`
        );
        if (actorUserId !== null) {
          const [actor] = await tx
            .select({ id: users.id })
            .from(users)
            .where(
              and(
                eq(users.id, actorUserId),
                eq(users.role, "administrator"),
                eq(users.applicationAccessEnabled, true)
              )
            )
            .limit(1);
          if (!actor) throw new AccessRefused("forbidden");
        }
        const [account] = await tx
          .select({ id: users.id, role: users.role })
          .from(users)
          .where(targetCondition(target))
          .for("no key update")
          .limit(1);
        if (!account) throw new AccessRefused("not_found");
        const [state] = await tx
          .select({ admitted: users.applicationAccessEnabled, everAdmitted })
          .from(users)
          .where(eq(users.id, account.id));
        if (!state) throw new AccessRefused("not_found");
        await tx.execute(sql`select set_config('mboard.owner_id', ${account.id}, true)`);
        return work(tx, { ...account, status: accessStatus(state) }, new Date());
      });
      return { ok: true, value };
    } catch (error) {
      if (error instanceof AccessRefused) return { ok: false, error: error.code };
      throw error;
    }
  }

  private async stopBmw(
    tx: MBoardTransaction,
    ownerId: string
  ): Promise<Pick<WithdrawnCounts, "bmwSignIns" | "bmwConnections">> {
    await lockBmwConnections(tx, ownerId);
    const [open] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(bmwAuthorizationAttempts)
      .where(
        and(
          eq(bmwAuthorizationAttempts.ownerId, ownerId),
          or(
            eq(bmwAuthorizationAttempts.status, "pending"),
            eq(bmwAuthorizationAttempts.status, "authorized"),
            eq(bmwAuthorizationAttempts.status, "linking")
          )
        )
      );
    const connected = await tx
      .select({ id: bmwConnections.id })
      .from(bmwConnections)
      .where(and(eq(bmwConnections.ownerId, ownerId), ne(bmwConnections.status, "disconnected")))
      .orderBy(bmwConnections.id);
    for (const { id } of connected) await disconnectBmwConnection(tx, ownerId, id);
    return { bmwSignIns: open?.count ?? 0, bmwConnections: connected.length };
  }
}
