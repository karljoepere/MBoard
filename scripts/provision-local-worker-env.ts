import { randomBytes } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

type LocalTarget = {
  path: string;
  database: "mboard_dev" | "mboard_test";
  workerUser: "mboard_worker" | "mboard_test_worker";
};

const root = resolve(import.meta.dirname, "..");
const targets: LocalTarget[] = [
  { path: resolve(root, ".env.local"), database: "mboard_dev", workerUser: "mboard_worker" },
  {
    path: resolve(root, ".env.test.local"),
    database: "mboard_test",
    workerUser: "mboard_test_worker"
  }
];

function parseEntries(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) entries.set(match[1]!, match[2]!);
  }
  return entries;
}

function replaceEntry(text: string, key: string, value: string): string {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(`${key}=`));
  if (index >= 0) lines[index] = `${key}=${value}`;
  else {
    if (lines.at(-1) === "") lines.pop();
    lines.push(`${key}=${value}`, "");
  }
  return lines.join("\n");
}

function securePassword(): string {
  return randomBytes(32).toString("base64url");
}

function validKeyring(activeRaw: string | undefined, keysRaw: string | undefined): boolean {
  if (!activeRaw || !keysRaw || !/^\d+$/.test(activeRaw)) return false;
  const active = Number(activeRaw);
  const versions = new Set<number>();
  for (const entry of keysRaw.split(",")) {
    const [versionRaw, encoded, ...extra] = entry.trim().split(":");
    if (!versionRaw || !encoded || extra.length || !/^\d+$/.test(versionRaw)) return false;
    const version = Number(versionRaw);
    if (versions.has(version) || Buffer.from(encoded, "base64").length !== 32) return false;
    versions.add(version);
  }
  return versions.has(active);
}

async function prepare(target: LocalTarget, forbiddenPassword?: string) {
  const original = await readFile(target.path, "utf8");
  const entries = parseEntries(original);
  const migrationRaw = entries.get("DATABASE_MIGRATION_URL");
  if (!migrationRaw) throw new Error(`DATABASE_MIGRATION_URL is missing from ${target.path}.`);
  const migrationUrl = new URL(migrationRaw);
  if (migrationUrl.pathname !== `/${target.database}`)
    throw new Error(`Migration URL in ${target.path} targets an unexpected database.`);

  let password = entries.get("MBOARD_DB_WORKER_PASSWORD");
  if (!password || password.length < 24 || password === forbiddenPassword)
    password = securePassword();
  const workerUrl = new URL(migrationUrl);
  workerUrl.username = target.workerUser;
  workerUrl.password = password;

  const active = entries.get("BMW_ENCRYPTION_ACTIVE_VERSION");
  const keys = entries.get("BMW_ENCRYPTION_KEYS");
  if ((active || keys) && !validKeyring(active, keys))
    throw new Error(`Existing BMW encryption keyring in ${target.path} is incomplete or invalid.`);

  let updated = original;
  updated = replaceEntry(updated, "MBOARD_DB_WORKER_USER", target.workerUser);
  updated = replaceEntry(updated, "MBOARD_DB_WORKER_PASSWORD", password);
  updated = replaceEntry(updated, "DATABASE_WORKER_URL", workerUrl.toString());
  updated = replaceEntry(updated, "BMW_PROVIDER", "mock");
  updated = replaceEntry(updated, "BMW_PERSONAL_ENABLED", "false");
  if (!active && !keys) {
    updated = replaceEntry(updated, "BMW_ENCRYPTION_ACTIVE_VERSION", "1");
    updated = replaceEntry(
      updated,
      "BMW_ENCRYPTION_KEYS",
      `1:${randomBytes(32).toString("base64")}`
    );
  }

  const temporary = `${target.path}.worker-setup-${process.pid}`;
  await writeFile(temporary, updated, { encoding: "utf8", mode: 0o600, flag: "wx" });
  await rename(temporary, target.path);
  return password;
}

const developmentPassword = await prepare(targets[0]!);
await prepare(targets[1]!, developmentPassword);
process.stdout.write(
  "Provisioned local worker environment entries; existing valid keyrings were preserved and secret values were not displayed.\n"
);
