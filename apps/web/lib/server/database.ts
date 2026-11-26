import "server-only";

import { createDatabase } from "@mboard/db";

import { getServerEnvironment } from "./env";

const globalDatabase = globalThis as typeof globalThis & {
  __mboardDatabase?: ReturnType<typeof createDatabase>;
};

export const database =
  globalDatabase.__mboardDatabase ?? createDatabase(getServerEnvironment().DATABASE_URL);

if (process.env.NODE_ENV !== "production") globalDatabase.__mboardDatabase = database;
