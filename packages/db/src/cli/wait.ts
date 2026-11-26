import { Pool } from "pg";

export async function waitForDatabase(connectionString: string, timeoutMs = 60_000): Promise<void> {
  const startedAt = Date.now();
  let lastError: unknown;
  while (Date.now() - startedAt < timeoutMs) {
    const pool = new Pool({ connectionString, connectionTimeoutMillis: 2_000, max: 1 });
    try {
      await pool.query("select 1");
      await pool.end();
      return;
    } catch (error) {
      lastError = error;
      await pool.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  throw new Error("PostgreSQL did not become ready within 60 seconds.", { cause: lastError });
}
