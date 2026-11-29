import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalFileStorage, isStorageKey } from "./local-file-storage";

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mboard-unit-storage-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe("LocalFileStorage", () => {
  it("stores under a random UUID key and reads, checks and deletes it", async () => {
    const storage = new LocalFileStorage(root);
    const data = new TextEncoder().encode("synthetic content");
    const key = await storage.put(data);
    expect(isStorageKey(key)).toBe(true);
    expect(await storage.exists(key)).toBe(true);
    const stream = await storage.readStream(key);
    expect(stream).not.toBeNull();
    expect((await readAll(stream as AsyncIterable<Uint8Array>)).toString()).toBe(
      "synthetic content"
    );
    // Sharded by the first two key characters; the temporary incoming file is gone.
    expect(await readdir(join(root, key.slice(0, 2)))).toEqual([key]);
    expect(await readdir(join(root, ".incoming"))).toEqual([]);
    if (process.platform !== "win32")
      expect((await stat(join(root, key.slice(0, 2), key))).mode & 0o777).toBe(0o600);
    await storage.delete(key);
    expect(await storage.exists(key)).toBe(false);
    expect(await storage.readStream(key)).toBeNull();
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });

  it("never builds a path from anything but a valid key", async () => {
    const storage = new LocalFileStorage(root);
    for (const key of [
      "../outside",
      "..\\outside",
      "",
      "abc",
      "00000000-0000-0000-0000-000000000000/x"
    ])
      await expect(storage.exists(key)).rejects.toThrow("Invalid storage key.");
    await expect(storage.readStream("../../etc/passwd")).rejects.toThrow("Invalid storage key.");
    expect(() => new LocalFileStorage("relative/path")).toThrow(/absolute/);
  });

  it("lists stored entries and reports unexpected leftovers without changing them", async () => {
    const storage = new LocalFileStorage(root);
    const first = await storage.put(new Uint8Array(3));
    const second = await storage.put(new Uint8Array(5));
    await writeFile(join(root, "stray.txt"), "x");
    await mkdir(join(root, ".incoming"), { recursive: true });
    await writeFile(join(root, ".incoming", "crash.partial"), "x");
    const entries = [];
    for await (const entry of storage.entries()) entries.push(entry);
    expect(entries.sort((a, b) => a.key.localeCompare(b.key))).toEqual(
      [
        { key: first, byteSize: 3 },
        { key: second, byteSize: 5 }
      ].sort((a, b) => a.key.localeCompare(b.key))
    );
    expect((await storage.unexpectedEntries()).sort()).toEqual([
      ".incoming/crash.partial",
      "stray.txt"
    ]);
    expect(await readdir(root)).toContain("stray.txt");
  });
});
