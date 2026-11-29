import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import type { FileStorage } from "@mboard/domain";

/** Storage keys are random v4 UUIDs; anything else is refused before a path is built. */
const STORAGE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INCOMING = ".incoming";

export function isStorageKey(value: string): boolean {
  return STORAGE_KEY.test(value);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/**
 * Private local-directory storage. Files live at `<root>/<first two key characters>/<key>`
 * with owner-only permissions; the path is derived only from a validated random key, never
 * from user input. Writes go to `<root>/.incoming` first and are renamed into place, so a
 * partially written file is never visible under its key.
 */
export class LocalFileStorage implements FileStorage {
  constructor(private readonly root: string) {
    if (!isAbsolute(root)) throw new Error("The storage directory must be an absolute path.");
  }

  private pathFor(key: string): string {
    if (!isStorageKey(key)) throw new Error("Invalid storage key.");
    return join(this.root, key.slice(0, 2), key);
  }

  async put(data: Uint8Array): Promise<string> {
    const key = randomUUID();
    const finalPath = this.pathFor(key);
    const incoming = join(this.root, INCOMING);
    await mkdir(incoming, { recursive: true, mode: 0o700 });
    await mkdir(join(this.root, key.slice(0, 2)), { recursive: true, mode: 0o700 });
    const temporary = join(incoming, `${key}.partial`);
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(temporary, { force: true });
      throw error;
    }
    await handle.close();
    try {
      await rename(temporary, finalPath);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    return key;
  }

  async readStream(key: string): Promise<AsyncIterable<Uint8Array> | null> {
    try {
      const handle = await open(this.pathFor(key), "r");
      return handle.createReadStream({ autoClose: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.pathFor(key))).isFile();
    } catch (error) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  }

  async *entries(): AsyncIterable<{ key: string; byteSize: number }> {
    for (const entry of await this.listDirectory(this.root)) {
      if (!entry.isDirectory() || !/^[0-9a-f]{2}$/.test(entry.name)) continue;
      for (const file of await this.listDirectory(join(this.root, entry.name))) {
        if (!file.isFile() || !isStorageKey(file.name) || !file.name.startsWith(entry.name))
          continue;
        const info = await stat(join(this.root, entry.name, file.name));
        yield { key: file.name, byteSize: info.size };
      }
    }
  }

  /** Paths (relative to the root) that are neither valid stored files nor shard directories. */
  async unexpectedEntries(): Promise<string[]> {
    const unexpected: string[] = [];
    for (const entry of await this.listDirectory(this.root)) {
      if (entry.name === INCOMING && entry.isDirectory()) {
        for (const leftover of await this.listDirectory(join(this.root, INCOMING)))
          unexpected.push(`${INCOMING}/${leftover.name}`);
        continue;
      }
      if (!entry.isDirectory() || !/^[0-9a-f]{2}$/.test(entry.name)) {
        unexpected.push(entry.name);
        continue;
      }
      for (const file of await this.listDirectory(join(this.root, entry.name)))
        if (!file.isFile() || !isStorageKey(file.name) || !file.name.startsWith(entry.name))
          unexpected.push(`${entry.name}/${file.name}`);
    }
    return unexpected;
  }

  private async listDirectory(path: string) {
    try {
      return await readdir(path, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
  }
}
