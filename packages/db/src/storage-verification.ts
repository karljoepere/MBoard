import { AttachmentRepository } from "./attachment-repository";
import type { MBoardDatabase } from "./client";
import { GalleryRepository } from "./gallery-repository";
import { users } from "./schema";

/** The read-only listing side of the storage port (`LocalFileStorage`). */
export type StorageListing = {
  entries(): AsyncIterable<{ key: string; byteSize: number }>;
  unexpectedEntries(): Promise<string[]>;
};

export type StorageVerification = {
  attachmentRows: number;
  galleryFiles: number;
  storedFiles: number;
  missing: string[];
  orphans: string[];
  sizeMismatches: string[];
  unexpected: string[];
  consistent: boolean;
};

/**
 * Compares the attachment rows and the gallery photos' full-image and thumbnail keys (read per
 * owner through the runtime role and each owner's own RLS context, in read-only transactions)
 * with the files in the storage directory. Changes nothing; the result holds counts and random
 * storage keys only, never names, owners, vehicles or content. Shared by `pnpm storage:verify`
 * and the production tools image (restore drills, transfers).
 */
export async function verifyStorage(
  db: MBoardDatabase,
  storage: StorageListing
): Promise<StorageVerification> {
  const owners = await db.select({ id: users.id }).from(users);
  const ownerIds = owners.map((owner) => owner.id);
  const attachmentRows = await new AttachmentRepository(db).inventory(ownerIds);
  const galleryRows = await new GalleryRepository(db).inventory(ownerIds);
  const rows = [...attachmentRows, ...galleryRows];
  const files = new Map<string, number>();
  for await (const entry of storage.entries()) files.set(entry.key, entry.byteSize);
  const unexpected = await storage.unexpectedEntries();
  const rowKeys = new Set(rows.map((row) => row.storageKey));
  const missing = rows.filter((row) => !files.has(row.storageKey)).map((row) => row.storageKey);
  const orphans = [...files.keys()].filter((key) => !rowKeys.has(key));
  const sizeMismatches = rows
    .filter((row) => files.has(row.storageKey) && files.get(row.storageKey) !== row.byteSize)
    .map((row) => row.storageKey);
  return {
    attachmentRows: attachmentRows.length,
    galleryFiles: galleryRows.length,
    storedFiles: files.size,
    missing,
    orphans,
    sizeMismatches,
    unexpected,
    consistent:
      missing.length === 0 &&
      orphans.length === 0 &&
      sizeMismatches.length === 0 &&
      unexpected.length === 0
  };
}

const LIST_LIMIT = 50;

/** The report `pnpm storage:verify` has always printed. */
export function formatStorageVerification(result: StorageVerification): string {
  const lines: string[] = [];
  const list = (label: string, keys: readonly string[]) => {
    lines.push(`${label}: ${keys.length}`);
    for (const key of keys.slice(0, LIST_LIMIT)) lines.push(`  ${key}`);
    if (keys.length > LIST_LIMIT) lines.push(`  … ${keys.length - LIST_LIMIT} more`);
  };
  lines.push("MBoard private storage verification (read-only)");
  lines.push(`Attachment rows: ${result.attachmentRows}`);
  lines.push(`Gallery photo files (full images and thumbnails): ${result.galleryFiles}`);
  lines.push(`Stored files: ${result.storedFiles}`);
  list("Rows with a missing file", result.missing);
  list("Orphan files without a row", result.orphans);
  list("Rows whose stored size differs", result.sizeMismatches);
  list("Unexpected entries (including interrupted writes)", result.unexpected);
  lines.push(
    result.consistent
      ? "Storage is consistent. Nothing was changed."
      : "Inconsistencies found. Nothing was changed; review them before any manual cleanup."
  );
  return `${lines.join("\n")}\n`;
}
