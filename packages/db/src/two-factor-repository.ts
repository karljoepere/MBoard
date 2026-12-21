import { and, eq, ne, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import type { MBoardDatabase } from "./client";
import { sessions, twoFactors, users, verifications } from "./schema";

/**
 * Milestone 12b (ADR-027): the steps around Better Auth's two-factor plugin that the plugin does
 * not take itself, and the server recovery command. Better Auth stores three kinds of
 * `verifications` rows for two-factor sign-in, all with plain identifiers (MBoard does not
 * configure hashed identifiers):
 *
 * - a remembered device: identifier `trust-device-<random>`, value = the user's id;
 * - a pending code step (10 minutes): identifier `2fa-<random>`, value = the user's id;
 * - its attempt counter: identifier `2fa-attempts-2fa-<random>`, value = a number.
 *
 * Nothing here reads, returns or logs a secret, a code or a backup code.
 */
export const REMEMBERED_DEVICE_PREFIX = "trust-device-";
export const CODE_STEP_PREFIX = "2fa-";
export const CODE_STEP_ATTEMPTS_PREFIX = "2fa-attempts-";

export type TwoFactorState = {
  /** `users.two_factor_enabled`: a password sign-in stops at the code step. */
  enabled: boolean;
  /** A `two_factors` row exists (also while a setup is not yet confirmed). */
  hasSecret: boolean;
  /** The row was confirmed with a first code. */
  verified: boolean;
};

export class TwoFactorRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async state(userId: string): Promise<TwoFactorState> {
    const [row] = await this.db
      .select({ enabled: users.twoFactorEnabled, verified: twoFactors.verified })
      .from(users)
      .leftJoin(twoFactors, eq(twoFactors.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);
    return {
      enabled: row?.enabled ?? false,
      hasSecret: row?.verified !== null && row?.verified !== undefined,
      verified: row?.verified ?? false
    };
  }

  /**
   * Turning two-factor on (ADR-027, gap 1 and 2): in one transaction, sign out every other session
   * of the user and forget every remembered device. Runs before the plugin sets
   * `two_factor_enabled`, so a failure here leaves two-factor off.
   */
  async signOutOtherSessionsAndForgetDevices(
    userId: string,
    keepSessionToken: string
  ): Promise<{ sessions: number; devices: number }> {
    return this.db.transaction(async (tx) => {
      const removedSessions = await tx
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), ne(sessions.token, keepSessionToken)))
        .returning({ id: sessions.id });
      const removedDevices = await tx
        .delete(verifications)
        .where(rememberedDevicesOf(userId))
        .returning({ id: verifications.id });
      return { sessions: removedSessions.length, devices: removedDevices.length };
    });
  }

  /** Forgets every remembered device of the user (turning two-factor off). */
  async forgetRememberedDevices(userId: string): Promise<number> {
    const removed = await this.db
      .delete(verifications)
      .where(rememberedDevicesOf(userId))
      .returning({ id: verifications.id });
    return removed.length;
  }

  /** The number of remembered devices (tests and diagnostics; counts only). */
  async rememberedDeviceCount(userId: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(verifications)
      .where(rememberedDevicesOf(userId));
    return row?.count ?? 0;
  }
}

function rememberedDevicesOf(userId: string) {
  return and(
    eq(verifications.value, userId),
    sql`starts_with(${verifications.identifier}, ${REMEMBERED_DEVICE_PREFIX})`
  );
}

/** One connection (a `pg.Client` or a checked-out pool client): the helper uses a transaction. */
type Queryable = Pick<PoolClient, "query">;

export type TwoFactorResetResult =
  | { kind: "not_found" }
  | { kind: "not_enabled" }
  | {
      kind: "reset";
      secrets: number;
      sessions: number;
      rememberedDevices: number;
      pendingCodeSteps: number;
    };

/**
 * `mboard-ops reset-two-factor <email>` (lost phone and lost backup codes). In one transaction,
 * for exactly one user with that email: delete the two-factor secret and backup codes, turn the
 * flag off, sign every session out, forget every remembered device and pending code step, and
 * write an audit row. An unknown address or an account without two-factor changes nothing. The
 * password and the owner's data stay as they are. Runs as the migration owner.
 */
export async function resetTwoFactor(
  client: Queryable,
  email: string
): Promise<TwoFactorResetResult> {
  await client.query("begin");
  try {
    const found = await client.query<{ id: string; enabled: boolean; secrets: string }>(
      `select u.id, u.two_factor_enabled as enabled,
              (select count(*) from public.two_factors t where t.user_id = u.id)::text as secrets
         from public.users u
        where lower(u.email) = lower(btrim($1))
        for update of u`,
      [email]
    );
    if (found.rows.length !== 1) {
      await client.query("rollback");
      return { kind: "not_found" };
    }
    const user = found.rows[0]!;
    if (!user.enabled && Number(user.secrets) === 0) {
      await client.query("rollback");
      return { kind: "not_enabled" };
    }
    const secrets = await client.query("delete from public.two_factors where user_id = $1", [
      user.id
    ]);
    await client.query(
      "update public.users set two_factor_enabled = false, updated_at = now() where id = $1",
      [user.id]
    );
    const removedSessions = await client.query("delete from public.sessions where user_id = $1", [
      user.id
    ]);
    const devices = await client.query(
      "delete from public.verifications where value = $1 and starts_with(identifier, $2)",
      [user.id, REMEMBERED_DEVICE_PREFIX]
    );
    const codeSteps = await client.query<{ identifier: string }>(
      `delete from public.verifications
        where value = $1 and starts_with(identifier, $2) and not starts_with(identifier, $3)
        returning identifier`,
      [user.id, CODE_STEP_PREFIX, CODE_STEP_ATTEMPTS_PREFIX]
    );
    if (codeSteps.rows.length > 0)
      await client.query("delete from public.verifications where identifier = any($1::text[])", [
        codeSteps.rows.map((row) => `${CODE_STEP_ATTEMPTS_PREFIX}${row.identifier}`)
      ]);
    await client.query(
      `insert into public.audit_records (owner_id, actor_user_id, action, entity_type, entity_id, safe_summary)
       values ($1::uuid, null, 'account.two_factor_reset', 'user', $1::text, $2)`,
      [
        user.id,
        "Two-factor sign-in was reset with the server recovery command; every session was signed out."
      ]
    );
    await client.query("commit");
    return {
      kind: "reset",
      secrets: secrets.rowCount ?? 0,
      sessions: removedSessions.rowCount ?? 0,
      rememberedDevices: devices.rowCount ?? 0,
      pendingCodeSteps: codeSteps.rows.length
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}
