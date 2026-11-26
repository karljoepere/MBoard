import { z } from "zod";
import { IdentityRepository } from "@mboard/db";

import { auth } from "../lib/auth";
import { database } from "../lib/server/database";
import { getServerEnvironment } from "../lib/server/env";

const argumentsSchema = z.object({
  email: z.email().transform((value) => value.trim().toLowerCase()),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(12).max(128)
});

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const input = argumentsSchema.parse({
  email: argument("email"),
  name: argument("name"),
  password: process.env.MBOARD_BOOTSTRAP_ADMIN_PASSWORD
});
const environment = getServerEnvironment();
if (environment.APP_ENV === "production")
  throw new Error("Administrator bootstrap is local-only in Milestone 2.");

async function main() {
  try {
    const identities = new IdentityRepository(database.db);
    await identities.deleteUnadmittedRegistrationByEmail(input.email);
    const result = await auth.api.signUpEmail({
      body: { email: input.email, name: input.name, password: input.password },
      headers: new Headers({ "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET })
    });
    if (!(await identities.promoteFirstAdministrator(result.user.id))) {
      await identities.deleteUnadmittedRegistration(result.user.id);
      throw new Error("An administrator already exists; bootstrap refused.");
    }
    process.stdout.write(
      `Created the first administrator for ${input.email}. Verify it at ${environment.APP_BASE_URL}/dev/mailbox?recipient=${encodeURIComponent(input.email)} before signing in.\n`
    );
  } finally {
    await database.pool.end();
  }
}

void main();
