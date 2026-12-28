import { PgPreparedQuery } from "drizzle-orm/pg-core/session";

/**
 * Milestone 12g (ADR-031): what may be known about a failed statement. Drizzle's own error holds
 * the statement with every parameter (session tokens, reset tokens, addresses, owner content), and
 * PostgreSQL's message and `detail` can quote a value, so neither ever leaves this module. What
 * stays is enough to find the fault and to decide on it: the code, the constraint and the table.
 */
export class DatabaseQueryError extends Error {
  /** A SQLSTATE such as `23505`, or a network code such as `ECONNREFUSED`. */
  readonly code?: string;
  readonly constraint?: string;
  readonly table?: string;

  constructor(facts: {
    code?: string;
    constraint?: string;
    table?: string;
    lost?: boolean;
    refusal?: string;
  }) {
    const known = [
      facts.code,
      facts.constraint && `constraint ${facts.constraint}`,
      facts.table && `table ${facts.table}`
    ].filter(Boolean);
    super(
      facts.lost
        ? CONNECTION_LOST
        : `A database statement failed${known.length > 0 ? ` (${known.join(", ")})` : ""}.${facts.refusal ? ` ${facts.refusal}` : ""}`
    );
    this.name = "DatabaseQueryError";
    if (facts.code) this.code = facts.code;
    if (facts.constraint) this.constraint = facts.constraint;
    if (facts.table) this.table = facts.table;
  }
}

/** The fixed message of `pg` for a connection that ended during a statement. */
const CONNECTION_LOST = "Connection terminated unexpectedly";
const CODE = /^[A-Z0-9_]{3,40}$/;
/**
 * What MBoard's own migrations and functions raise. Their texts are fixed and hold at most a
 * count, and a migration that refuses to run says in them what to do.
 */
const OWN_REFUSAL = /^(?:P0001|MB\d{3})$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;

function field(source: object, name: string, pattern: RegExp): string | undefined {
  const value = (source as Record<string, unknown>)[name];
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

/**
 * The error without values. The driver's error is the last one in the `cause` chain that has a
 * code; several addresses for one host fail together, and then the first one's code counts.
 */
export function databaseQueryError(error: unknown): DatabaseQueryError {
  if (error instanceof DatabaseQueryError) return error;
  let lost = false;
  for (let current: unknown = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) break;
    const candidates = [current, ...("errors" in current ? [current.errors].flat() : [])];
    for (const candidate of candidates) {
      if (typeof candidate !== "object" || candidate === null) continue;
      const code = field(candidate, "code", CODE);
      if (!code) continue;
      const constraint = field(candidate, "constraint", NAME);
      const table = field(candidate, "table", NAME);
      const { message } = candidate as { message?: unknown };
      return new DatabaseQueryError({
        code,
        ...(OWN_REFUSAL.test(code) && typeof message === "string" ? { refusal: message } : {}),
        ...(constraint ? { constraint } : {}),
        ...(table ? { table } : {})
      });
    }
    if ("message" in current && current.message === CONNECTION_LOST) lost = true;
    current = "cause" in current ? current.cause : undefined;
  }
  return new DatabaseQueryError({ lost });
}

type QueryRunner = {
  queryWithCache(sql: string, params: unknown[], query: () => Promise<unknown>): Promise<unknown>;
};

const INSTALLED = Symbol.for("mboard.databaseQueryErrors");

/**
 * Every statement that Drizzle sends goes through this one method, in and out of a transaction, so
 * this is the single place where its error is replaced. Installed once per process and copy of
 * Drizzle, before the first database is opened.
 */
export function installDatabaseQueryErrors(): void {
  const prototype = PgPreparedQuery.prototype as unknown as QueryRunner & {
    [INSTALLED]?: true;
  };
  if (prototype[INSTALLED]) return;
  const original = prototype.queryWithCache;
  if (typeof original !== "function") throw new Error("Drizzle has no queryWithCache any more.");
  prototype.queryWithCache = async function (sql, params, query) {
    try {
      return await original.call(this, sql, params, query);
    } catch (error) {
      throw databaseQueryError(error);
    }
  };
  Object.defineProperty(prototype, INSTALLED, { value: true });
}
