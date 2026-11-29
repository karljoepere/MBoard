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
const workerUser = "mboard_worker";
const testWorkerUser = "mboard_test_worker";
const migratorPassword = secret();
const runtimePassword = secret();
const testRuntimePassword = secret();
const workerPassword = secret();
const testWorkerPassword = secret();
const developmentAuthSecret = secret(48);
const developmentInternalAuthSecret = secret(48);
const testAuthSecret = secret(48);
const testInternalAuthSecret = secret(48);

const encode = encodeURIComponent;
const common = [
  "EMAIL_DELIVERY_MODE=capture",
  "EMAIL_FROM=MBoard Local <no-reply@mboard.local>",
  "BMW_PROVIDER=mock",
  "BMW_PERSONAL_ENABLED=false",
  "TRUST_PROXY_HEADERS=false",
  "TZ=Europe/Tallinn"
];

const development = [
  "# Generated locally by pnpm db:setup. Never commit this file.",
  "APP_ENV=development",
  "APP_BASE_URL=http://localhost:3000",
  "BETTER_AUTH_URL=http://localhost:3000",
  `BETTER_AUTH_SECRET=${developmentAuthSecret}`,
  `MBOARD_INTERNAL_AUTH_SECRET=${developmentInternalAuthSecret}`,
  ...common,
  `MBOARD_DB_MIGRATOR_USER=${migratorUser}`,
  `MBOARD_DB_MIGRATOR_PASSWORD=${migratorPassword}`,
  `MBOARD_DB_RUNTIME_USER=${runtimeUser}`,
  `MBOARD_DB_RUNTIME_PASSWORD=${runtimePassword}`,
  `MBOARD_DB_TEST_RUNTIME_USER=${testRuntimeUser}`,
  `MBOARD_DB_TEST_RUNTIME_PASSWORD=${testRuntimePassword}`,
  `MBOARD_DB_WORKER_USER=${workerUser}`,
  `MBOARD_DB_WORKER_PASSWORD=${workerPassword}`,
  `MBOARD_DB_TEST_WORKER_USER=${testWorkerUser}`,
  `MBOARD_DB_TEST_WORKER_PASSWORD=${testWorkerPassword}`,
  `DATABASE_MIGRATION_URL=postgres://${migratorUser}:${encode(migratorPassword)}@127.0.0.1:54329/mboard_dev`,
  `DATABASE_URL=postgres://${runtimeUser}:${encode(runtimePassword)}@127.0.0.1:54329/mboard_dev`,
  `DATABASE_WORKER_URL=postgres://${workerUser}:${encode(workerPassword)}@127.0.0.1:54329/mboard_dev`,
  "# Private attachment storage; unset uses the ignored <repository>/.mboard-storage/ directory.",
  "# MBOARD_STORAGE_DIR=",
  ""
].join("\n");

const test = [
  "# Generated locally by pnpm db:setup. Never commit this file.",
  "APP_ENV=test",
  "APP_BASE_URL=http://127.0.0.1:3100",
  "BETTER_AUTH_URL=http://127.0.0.1:3100",
  `BETTER_AUTH_SECRET=${testAuthSecret}`,
  `MBOARD_INTERNAL_AUTH_SECRET=${testInternalAuthSecret}`,
  ...common,
  `MBOARD_DB_WORKER_USER=${testWorkerUser}`,
  `MBOARD_DB_WORKER_PASSWORD=${testWorkerPassword}`,
  `DATABASE_MIGRATION_URL=postgres://${migratorUser}:${encode(migratorPassword)}@127.0.0.1:54329/mboard_test`,
  `DATABASE_URL=postgres://${testRuntimeUser}:${encode(testRuntimePassword)}@127.0.0.1:54329/mboard_test`,
  `DATABASE_WORKER_URL=postgres://${testWorkerUser}:${encode(testWorkerPassword)}@127.0.0.1:54329/mboard_test`,
  "# Tests use their own temporary attachment storage directory; Playwright sets one per run.",
  ""
].join("\n");

await writeFile(developmentPath, development, { encoding: "utf8", flag: "wx", mode: 0o600 });
await writeFile(testPath, test, { encoding: "utf8", flag: "wx", mode: 0o600 });

process.stdout.write("Created ignored .env.local and .env.test.local with unique secrets.\n");
