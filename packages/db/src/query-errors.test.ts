import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";

import { DatabaseQueryError, databaseQueryError } from "./query-errors";

const TOKEN = "synthetic-session-token-4711";

/** What Drizzle throws: its message holds the statement and every parameter. */
function failure(driver: object): DrizzleQueryError {
  const error = new DrizzleQueryError(
    "select * from sessions where token = $1",
    [TOKEN],
    Object.assign(new Error(`Key (token)=(${TOKEN}) already exists`), driver)
  );
  expect(error.message).toContain(TOKEN);
  return error;
}
const everything = (error: Error) =>
  `${error.message}\n${error.stack}\n${JSON.stringify(error)}\n${String(error.cause)}`;

describe("errors of failed statements (M12g)", () => {
  it("keep the code, constraint and table and drop every value", () => {
    const error = databaseQueryError(
      failure({
        code: "23505",
        constraint: "sessions_token_unique",
        table: "sessions",
        detail: TOKEN
      })
    );
    expect(error).toBeInstanceOf(DatabaseQueryError);
    expect(error).toMatchObject({
      name: "DatabaseQueryError",
      code: "23505",
      constraint: "sessions_token_unique",
      table: "sessions",
      message:
        "A database statement failed (23505, constraint sessions_token_unique, table sessions)."
    });
    expect(everything(error)).not.toContain(TOKEN);
    expect(everything(error)).not.toContain("select");
  });

  it("keep a network code, also when several addresses failed together", () => {
    expect(databaseQueryError(failure({ code: "ECONNREFUSED" })).code).toBe("ECONNREFUSED");
    const both = new AggregateError([
      Object.assign(new Error("::1"), { code: "ECONNREFUSED" }),
      Object.assign(new Error("127.0.0.1"), { code: "ECONNREFUSED" })
    ]);
    expect(databaseQueryError(new DrizzleQueryError("select 1", [], both)).code).toBe(
      "ECONNREFUSED"
    );
  });

  it("keep the fixed words for a lost connection, which the worker looks for", () => {
    const lost = new DrizzleQueryError(
      "select $1",
      [TOKEN],
      new Error("Connection terminated unexpectedly")
    );
    expect(databaseQueryError(lost).message).toBe("Connection terminated unexpectedly");
  });

  it("keep the text of MBoard's own refusals only", () => {
    const own = Object.assign(new Error("Vehicle model preflight failed: 2 rows."), {
      code: "P0001"
    });
    expect(databaseQueryError(own).message).toContain("Vehicle model preflight failed: 2 rows.");
    const foreign = Object.assign(new Error(`invalid input syntax for type uuid: "${TOKEN}"`), {
      code: "22P02"
    });
    expect(everything(databaseQueryError(foreign))).not.toContain(TOKEN);
  });

  it("ignore names and codes that look like something else", () => {
    const odd = databaseQueryError(failure({ code: `x ${TOKEN}`, table: TOKEN }));
    expect(odd.code).toBeUndefined();
    expect(everything(odd)).not.toContain(TOKEN);
    expect(databaseQueryError("a string").message).toBe("A database statement failed.");
    expect(databaseQueryError(null).message).toBe("A database statement failed.");
  });
});
