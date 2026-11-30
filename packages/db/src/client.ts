import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "./schema";

export function createDatabase(connectionString: string) {
  const pool = new Pool({
    connectionString,
    max: process.env.APP_ENV === "test" ? 4 : 10,
    statement_timeout: 10_000
  });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export type MBoardDatabase = ReturnType<typeof createDatabase>["db"];

export type MBoardTransaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];

/**
 * Lets the owner-scoped repositories run inside a caller's transaction, so several use cases can
 * be composed atomically (the M5c history importer). Each repository method's own
 * `transaction()` call becomes a savepoint of the outer transaction; its RLS owner context, locks
 * and domain aborts behave exactly as at top level, and any failure of the caller rolls back
 * every write. The repositories use only the query API that transactions share with the database
 * object (`transaction`, `select`, `insert`, `update`, `delete`, `execute`), never the pool.
 */
export function transactionScopedDatabase(tx: MBoardTransaction): MBoardDatabase {
  return tx as unknown as MBoardDatabase;
}
