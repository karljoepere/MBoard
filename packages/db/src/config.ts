import { z } from "zod";

const postgresUrl = z
  .string()
  .url()
  .refine(
    (value) => ["postgres:", "postgresql:"].includes(new URL(value).protocol),
    "Must be a PostgreSQL URL."
  );
const environmentSchema = z
  .object({
    APP_ENV: z.enum(["development", "test", "production"]),
    DATABASE_URL: postgresUrl,
    DATABASE_MIGRATION_URL: postgresUrl.optional()
  })
  .superRefine((value, context) => {
    const runtime = new URL(value.DATABASE_URL);
    const migration = value.DATABASE_MIGRATION_URL
      ? new URL(value.DATABASE_MIGRATION_URL)
      : undefined;
    if (value.APP_ENV === "test") {
      if (runtime.pathname !== "/mboard_test") {
        context.addIssue({
          code: "custom",
          message: "Test DATABASE_URL must target the exact mboard_test database.",
          path: ["DATABASE_URL"]
        });
      }
      if (!migration || migration.pathname !== runtime.pathname) {
        context.addIssue({
          code: "custom",
          message: "Test migration and runtime URLs must target the same mboard_test database.",
          path: ["DATABASE_MIGRATION_URL"]
        });
      }
      if (
        migration &&
        (migration.hostname !== runtime.hostname || migration.port !== runtime.port)
      ) {
        context.addIssue({
          code: "custom",
          message: "Test migration and runtime URLs must use the same database endpoint.",
          path: ["DATABASE_MIGRATION_URL"]
        });
      }
      if (migration && migration.username === runtime.username) {
        context.addIssue({
          code: "custom",
          message: "Test migration and runtime database roles must be distinct.",
          path: ["DATABASE_MIGRATION_URL"]
        });
      }
      if (!["127.0.0.1", "localhost", "::1"].includes(runtime.hostname)) {
        context.addIssue({
          code: "custom",
          message: "Milestone 2 test databases must use the local loopback endpoint.",
          path: ["DATABASE_URL"]
        });
      }
    }
    if (value.APP_ENV === "production" && ["localhost", "127.0.0.1"].includes(runtime.hostname)) {
      context.addIssue({
        code: "custom",
        message: "Production DATABASE_URL must not use a local development endpoint.",
        path: ["DATABASE_URL"]
      });
    }
  });

export type DatabaseEnvironment = z.infer<typeof environmentSchema>;

export function readDatabaseEnvironment(
  source: Record<string, string | undefined> = process.env
): DatabaseEnvironment {
  return environmentSchema.parse(source);
}
