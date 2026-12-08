/**
 * `pnpm storage:verify` — a read-only consistency report for private file storage.
 *
 * Compares the attachment rows and (since M10b) the gallery photos' full-image and thumbnail
 * keys (read per owner through the least-privilege runtime role and each owner's own RLS
 * context, in read-only transactions) with the files in the storage directory.
 * It reports rows whose file is missing, files without a row (orphans, for example after a crash
 * between the file write and the database commit or a failed post-commit delete), size
 * mismatches and unexpected entries. It changes nothing and prints only counts and random
 * storage keys — never display names, owners, vehicles or file content.
 */
import { AttachmentRepository, GalleryRepository, createDatabase, users } from "@mboard/db";
import { LocalFileStorage } from "@mboard/integrations";

import { readServerEnvironment } from "../lib/server/env";

const LIST_LIMIT = 50;

function list(label: string, keys: readonly string[]): void {
  process.stdout.write(`${label}: ${keys.length}\n`);
  for (const key of keys.slice(0, LIST_LIMIT)) process.stdout.write(`  ${key}\n`);
  if (keys.length > LIST_LIMIT) process.stdout.write(`  … ${keys.length - LIST_LIMIT} more\n`);
}

async function main(): Promise<void> {
  const environment = readServerEnvironment();
  const database = createDatabase(environment.DATABASE_URL);
  try {
    const owners = await database.db.select({ id: users.id }).from(users);
    const ownerIds = owners.map((owner) => owner.id);
    const attachmentRows = await new AttachmentRepository(database.db).inventory(ownerIds);
    const galleryRows = await new GalleryRepository(database.db).inventory(ownerIds);
    const rows = [...attachmentRows, ...galleryRows];
    const storage = new LocalFileStorage(environment.storageDirectory);
    const files = new Map<string, number>();
    for await (const entry of storage.entries()) files.set(entry.key, entry.byteSize);
    const unexpected = await storage.unexpectedEntries();

    const rowKeys = new Set(rows.map((row) => row.storageKey));
    const missing = rows.filter((row) => !files.has(row.storageKey)).map((row) => row.storageKey);
    const orphans = [...files.keys()].filter((key) => !rowKeys.has(key));
    const sizeMismatches = rows
      .filter((row) => files.has(row.storageKey) && files.get(row.storageKey) !== row.byteSize)
      .map((row) => row.storageKey);

    process.stdout.write("MBoard private storage verification (read-only)\n");
    process.stdout.write(`Attachment rows: ${attachmentRows.length}\n`);
    process.stdout.write(
      `Gallery photo files (full images and thumbnails): ${galleryRows.length}\n`
    );
    process.stdout.write(`Stored files: ${files.size}\n`);
    list("Rows with a missing file", missing);
    list("Orphan files without a row", orphans);
    list("Rows whose stored size differs", sizeMismatches);
    list("Unexpected entries (including interrupted writes)", unexpected);
    const consistent =
      missing.length === 0 &&
      orphans.length === 0 &&
      sizeMismatches.length === 0 &&
      unexpected.length === 0;
    process.stdout.write(
      consistent
        ? "Storage is consistent. Nothing was changed.\n"
        : "Inconsistencies found. Nothing was changed; review them before any manual cleanup.\n"
    );
    if (!consistent) process.exitCode = 1;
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
