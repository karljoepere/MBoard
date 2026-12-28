import { createHash } from "node:crypto";

import { and, eq, gt, sql } from "drizzle-orm";

import type { MBoardDatabase } from "./client";
import { endpointRateLimits } from "./schema";

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export type RateLimitRule = {
  /** What is counted (an address, an account); only its hash is stored. */
  key: string;
  bucket: string;
  max: number;
  windowSeconds: number;
};

/** A window is counted in this many slices, so a request counts at most one slice too long. */
const SLICES = 12;

/**
 * Rate limits in the database, shared by every process. The window rolls (M12g, ADR-031): at any
 * moment no more than `max` requests were allowed in the last `windowSeconds`, with no fixed clock
 * minute at whose edge a client gets twice as many. A refused request isn't counted, so trying
 * again too early doesn't make anyone wait longer.
 */
export class DatabaseRateLimiter {
  constructor(private readonly db: MBoardDatabase) {}

  take({ now, ...rule }: RateLimitRule & { now?: Date }): Promise<boolean> {
    return this.takeAll([rule], now);
  }

  /** Counts one request against every rule, or against none when one of them is used up. */
  async takeAll(rules: readonly RateLimitRule[], now = new Date()): Promise<boolean> {
    const entries = rules
      .map((rule) => {
        const windowMs = rule.windowSeconds * 1000;
        const sliceMs = Math.max(1, Math.ceil(windowMs / SLICES));
        return {
          ...rule,
          keyHash: hash(rule.key),
          startedAt: new Date(Math.floor(now.getTime() / sliceMs) * sliceMs),
          countedAfter: new Date(now.getTime() - windowMs - sliceMs),
          expiresAt: new Date(now.getTime() + windowMs * 2)
        };
      })
      // One order for everyone, so two requests never wait for each other.
      .sort((a, b) => (`${a.bucket}:${a.keyHash}` < `${b.bucket}:${b.keyHash}` ? -1 : 1));
    return this.db.transaction(async (tx) => {
      for (const { bucket, keyHash } of entries)
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`rate-limit:${bucket}:${keyHash}`}, 0))`
        );
      for (const { bucket, keyHash, countedAfter, max } of entries) {
        const [row] = await tx
          .select({ attempts: sql<number>`coalesce(sum(${endpointRateLimits.attempts}), 0)::int` })
          .from(endpointRateLimits)
          .where(
            and(
              eq(endpointRateLimits.keyHash, keyHash),
              eq(endpointRateLimits.bucket, bucket),
              gt(endpointRateLimits.windowStartedAt, countedAfter)
            )
          );
        if ((row?.attempts ?? 0) >= max) return false;
      }
      for (const { bucket, keyHash, startedAt, expiresAt } of entries)
        await tx
          .insert(endpointRateLimits)
          .values({ keyHash, bucket, windowStartedAt: startedAt, expiresAt })
          .onConflictDoUpdate({
            target: [
              endpointRateLimits.keyHash,
              endpointRateLimits.bucket,
              endpointRateLimits.windowStartedAt
            ],
            set: { attempts: sql`${endpointRateLimits.attempts} + 1`, expiresAt }
          });
      return true;
    });
  }
}

/** Rows one call of the daily clean-up deletes at most (the function's own upper limit). */
export const RATE_LIMIT_CLEANUP_BATCH = 5_000;

/**
 * The worker's daily clean-up (M12g): deletes the rows no limit counts any more, in batches. The
 * web role can't delete from the table, and the worker role can only call this function.
 */
export async function deleteExpiredRateLimits(
  db: Pick<MBoardDatabase, "execute">,
  options: { batch?: number; signal?: AbortSignal } = {}
): Promise<number> {
  const batch = options.batch ?? RATE_LIMIT_CLEANUP_BATCH;
  let deleted = 0;
  while (!options.signal?.aborted) {
    const result = await db.execute<{ deleted: number }>(
      sql`select public.delete_expired_rate_limits(${batch}::integer) as deleted`
    );
    const count = Number(result.rows[0]?.deleted ?? 0);
    deleted += count;
    if (count < batch) break;
  }
  return deleted;
}
