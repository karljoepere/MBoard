/**
 * `pnpm storage:verify` — a read-only consistency report for private file storage.
 *
 * Compares the attachment rows and (since M10b) the gallery photos' full-image and thumbnail
 * keys (read per owner through the least-privilege runtime role and each owner's own RLS
 * context, in read-only transactions) with the files in the storage directory.
 * It reports rows whose file is missing, files without a row (orphans, for example after a crash
 * between the file write and the database commit or a failed post-commit delete), size
 * mismatches and unexpected entries. It changes nothing and prints only counts and random
 * storage keys — never display names, owners, vehicles or file content. The check itself lives in
 * `@mboard/db` (`verifyStorage`) since M12a, so the production tools image runs the same one.
 */
import { createDatabase, formatStorageVerification, verifyStorage } from "@mboard/db";
import { LocalFileStorage } from "@mboard/integrations";

import { readServerEnvironment } from "../lib/server/env";

async function main(): Promise<void> {
  const environment = readServerEnvironment();
  const database = createDatabase(environment.DATABASE_URL);
  try {
    const result = await verifyStorage(
      database.db,
      new LocalFileStorage(environment.storageDirectory)
    );
    process.stdout.write(formatStorageVerification(result));
    if (!result.consistent) process.exitCode = 1;
  } finally {
    await database.pool.end();
  }
}

// The web package is CommonJS for tsx, so the entry point avoids top-level await.
void main().catch((error: unknown) => {
  // Details are withheld (they could include paths or values); only the error code is shown.
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "unknown";
  process.stdout.write(
    `Storage verification stopped with an unexpected error (code ${code}); nothing was changed.\n`
  );
  process.exitCode = 1;
});
