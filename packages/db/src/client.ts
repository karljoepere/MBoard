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
