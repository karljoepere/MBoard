import { defineConfig } from "drizzle-kit";

if (!process.env.DATABASE_MIGRATION_URL) throw new Error("DATABASE_MIGRATION_URL is required.");

export default defineConfig({
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_MIGRATION_URL },
  migrations: { prefix: "index" },
  out: "./migrations",
  schema: "./src/schema.ts",
  strict: true,
  verbose: true
});
