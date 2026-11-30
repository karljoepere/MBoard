/**
 * `pnpm import:history -- --file <path> --owner-email <email> [--apply] [--allow-unlinked]`
 *
 * One-off import of an owner's earlier service history (Milestone 5c). Dry run by default: it
 * validates everything and prints a plan without writing anything. `--apply` writes every record
 * in one transaction through the same domain services and repositories as the web app, using the
 * application database role and the owner's RLS context. Refuses APP_ENV=production. See
 * docs/IMPORT_FORMAT.md. The import file and documents stay local and are never committed.
 */
import { ATTACHMENT_QUOTA_BYTES } from "@mboard/domain";
import { createDatabase } from "@mboard/db";
import { LocalFileStorage } from "@mboard/integrations";
import { SharpUploadProcessor } from "@mboard/integrations/uploads";

import { runHistoryImport } from "../lib/server/history-import";
import { readServerEnvironment } from "../lib/server/env";

const USAGE =
  "Usage: pnpm import:history -- --file <path> --owner-email <email> [--apply] [--allow-unlinked]";

function parseArguments(argv: readonly string[]) {
  let file: string | null = null;
  let ownerEmail: string | null = null;
  let apply = false;
  let allowUnlinked = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--apply") apply = true;
    else if (argument === "--allow-unlinked") allowUnlinked = true;
    else if (argument === "--file") file = argv[++index] ?? null;
    else if (argument === "--owner-email") ownerEmail = argv[++index] ?? null;
    else return null;
  }
  if (!file || !ownerEmail) return null;
  return { file, ownerEmail, apply, allowUnlinked };
}

async function main(): Promise<number> {
  const parsed = parseArguments(process.argv.slice(2));
  if (!parsed) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  // Refuse production before anything else is read or connected.
  if (process.env.APP_ENV === "production") {
    process.stdout.write("Refused: the history importer does not run with APP_ENV=production.\n");
    return 1;
  }
  const environment = readServerEnvironment();
  const database = createDatabase(environment.DATABASE_URL);
  try {
    const outcome = await runHistoryImport({
      filePath: parsed.file,
      ownerEmail: parsed.ownerEmail,
      apply: parsed.apply,
      allowUnlinked: parsed.allowUnlinked,
      appEnv: environment.APP_ENV,
      db: database.db,
      storage: new LocalFileStorage(environment.storageDirectory),
      processor: new SharpUploadProcessor(),
      quotaBytes: environment.MBOARD_TEST_ATTACHMENT_QUOTA_BYTES ?? ATTACHMENT_QUOTA_BYTES,
      write: (line) => process.stdout.write(`${line}\n`)
    });
    return outcome.ok ? 0 : 1;
  } finally {
    await database.pool.end();
  }
}

// The web package is CommonJS for tsx, so the entry point avoids top-level await.
void main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Details are withheld (they could include paths or values); only the error code is shown.
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "unknown";
    process.stdout.write(
      `The history import stopped with an unexpected error (code ${code}); nothing was committed.\n`
    );
    process.exitCode = 1;
  }
);
