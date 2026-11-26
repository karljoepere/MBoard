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
    if (value.APP_ENV === "test" && !runtime.pathname.endsWith("_test")) {
      context.addIssue({
        code: "custom",
        message: "Test DATABASE_URL must target a database whose name ends in _test.",
        path: ["DATABASE_URL"]
      });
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
