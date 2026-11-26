import { randomBytes } from "node:crypto";
import { access, constants, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const developmentPath = resolve(root, ".env.local");
const testPath = resolve(root, ".env.test.local");

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function secret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

if ((await exists(developmentPath)) || (await exists(testPath))) {
  throw new Error(
    "Local environment files already exist. They were not overwritten; rotate values manually if needed."
  );
}

const migratorUser = "mboard_migrator";
const runtimeUser = "mboard_app";
const testRuntimeUser = "mboard_test_app";
const migratorPassword = secret();
const runtimePassword = secret();
const testRuntimePassword = secret();
const authSecret = secret(48);
const internalAuthSecret = secret(48);

const encode = encodeURIComponent;
const common = [
  "APP_BASE_URL=http://localhost:3000",
  "BETTER_AUTH_URL=http://localhost:3000",
  `BETTER_AUTH_SECRET=${authSecret}`,
  `MBOARD_INTERNAL_AUTH_SECRET=${internalAuthSecret}`,
  "EMAIL_DELIVERY_MODE=capture",
  "EMAIL_FROM=MBoard Local <no-reply@mboard.local>",
  "BMW_PROVIDER=mock",
  "BMW_PERSONAL_ENABLED=false",
  "TZ=Europe/Tallinn"
];

const development = [
  "# Generated locally by pnpm db:setup. Never commit this file.",
  "APP_ENV=development",
  ...common,
  `MBOARD_DB_MIGRATOR_USER=${migratorUser}`,
  `MBOARD_DB_MIGRATOR_PASSWORD=${migratorPassword}`,
  `MBOARD_DB_RUNTIME_USER=${runtimeUser}`,
  `MBOARD_DB_RUNTIME_PASSWORD=${runtimePassword}`,
  `MBOARD_DB_TEST_RUNTIME_USER=${testRuntimeUser}`,
  `MBOARD_DB_TEST_RUNTIME_PASSWORD=${testRuntimePassword}`,
  `DATABASE_MIGRATION_URL=postgres://${migratorUser}:${encode(migratorPassword)}@127.0.0.1:54329/mboard_dev`,
  `DATABASE_URL=postgres://${runtimeUser}:${encode(runtimePassword)}@127.0.0.1:54329/mboard_dev`,
  ""
].join("\n");

const test = [
  "# Generated locally by pnpm db:setup. Never commit this file.",
  "APP_ENV=test",
  ...common,
  `DATABASE_MIGRATION_URL=postgres://${migratorUser}:${encode(migratorPassword)}@127.0.0.1:54329/mboard_test`,
  `DATABASE_URL=postgres://${testRuntimeUser}:${encode(testRuntimePassword)}@127.0.0.1:54329/mboard_test`,
  ""
].join("\n");

await writeFile(developmentPath, development, { encoding: "utf8", flag: "wx", mode: 0o600 });
await writeFile(testPath, test, { encoding: "utf8", flag: "wx", mode: 0o600 });

process.stdout.write("Created ignored .env.local and .env.test.local with unique secrets.\n");
