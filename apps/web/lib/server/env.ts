import "server-only";

import { z } from "zod";

const serverEnvironmentSchema = z
  .object({
    APP_ENV: z.enum(["development", "test", "production"]),
    APP_BASE_URL: z.string().url(),
    BETTER_AUTH_URL: z.string().url(),
    BETTER_AUTH_SECRET: z.string().min(32),
    DATABASE_URL: z.string().url(),
    EMAIL_DELIVERY_MODE: z.enum(["capture", "external"]),
    EMAIL_FROM: z.string().min(3),
    EMAIL_PROVIDER_API_KEY: z.string().min(1).optional(),
    MBOARD_INTERNAL_AUTH_SECRET: z.string().min(32)
  })
  .superRefine((value, context) => {
    if (value.APP_ENV === "production") {
      if (value.EMAIL_DELIVERY_MODE !== "external") {
        context.addIssue({
          code: "custom",
          message: "Production cannot use local email capture.",
          path: ["EMAIL_DELIVERY_MODE"]
        });
      }
      if (!value.EMAIL_PROVIDER_API_KEY) {
        context.addIssue({
          code: "custom",
          message: "Production requires an external email provider credential.",
          path: ["EMAIL_PROVIDER_API_KEY"]
        });
      }
      if (!value.APP_BASE_URL.startsWith("https://")) {
        context.addIssue({
          code: "custom",
          message: "Production APP_BASE_URL must use HTTPS.",
          path: ["APP_BASE_URL"]
        });
      }
    }
  });

export type ServerEnvironment = z.infer<typeof serverEnvironmentSchema>;

let cached: ServerEnvironment | undefined;

export function getServerEnvironment(): ServerEnvironment {
  cached ??= serverEnvironmentSchema.parse(process.env);
  return cached;
}
