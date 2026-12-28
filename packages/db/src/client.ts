import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";

import { installDatabaseQueryErrors } from "./query-errors";
import * as schema from "./schema";

/** The web's and the worker's limit for one statement. */
const APPLICATION_STATEMENT_TIMEOUT_MS = 10_000;
/** How long a migration or an operations command waits for a lock before it gives up. */
export const OPERATIONS_LOCK_TIMEOUT_MS = 15_000;

/**
 * A dropped connection is an `error` event, and Node ends the process for one that nobody listens
 * to. The pool replaces an idle connection by itself, so one fixed line is all that's needed (never
 * the message: it can name the host or the user). A connection in use reports the error to its
 * query as well; its own listener only keeps the event from ending the process.
 */
export function observeConnectionErrors(
  pool: Pool,
  write: (line: string) => void = (line) => void process.stderr.write(line)
): void {
  pool.on("error", () =>
    write(
      `${JSON.stringify({ level: "error", event: "database_connection_lost", at: new Date().toISOString() })}\n`
    )
  );
  pool.on("connect", (client) => client.on("error", () => undefined));
}

function openDatabase(connectionString: string, limits: PoolConfig) {
  installDatabaseQueryErrors();
  const pool = new Pool({
    connectionString,
    max: process.env.APP_ENV === "test" ? 4 : 10,
    ...limits
  });
  observeConnectionErrors(pool);
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export function createDatabase(connectionString: string) {
  return openDatabase(connectionString, { statement_timeout: APPLICATION_STATEMENT_TIMEOUT_MS });
}

/**
 * For migrations and operations commands (dump report, checksums, storage verification): their
 * statements grow with the data, so they have no statement limit. A lock timeout keeps them from
 * waiting behind another session for ever.
 */
export function createOperationsDatabase(connectionString: string) {
  return openDatabase(connectionString, { lock_timeout: OPERATIONS_LOCK_TIMEOUT_MS });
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
