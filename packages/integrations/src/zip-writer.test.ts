import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { once } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { readZip } from "../../../apps/web/test/zip-reader";
import { zipStream, type ZipSource } from "./zip-writer";

const modifiedAt = new Date("2026-12-11T10:00:00Z");
const source = (overrides: Partial<ZipSource> = {}): ZipSource => ({
  modifiedAt,
  textEntries: [{ path: "data/ä.json", content: `"${"õ".repeat(500)}"` }],
  files: [
    { path: "files/one.webp", storageKey: "one", modifiedAt },
    { path: "files/two.pdf", storageKey: "two", modifiedAt }
  ],
  open: async (key) => Readable.from([Buffer.from(`content of ${key}`)]),
  lastEntry: (missing) => ({ path: "manifest.json", content: JSON.stringify({ missing }) }),
  ...overrides
});

describe("zipStream", () => {
  it("deflates text, stores files as they are and writes the last entry last", async () => {
    const entries = readZip(await buffer(zipStream(source())));
    expect(entries.map(({ path, method }) => [path, method])).toEqual([
      ["data/ä.json", "deflated"],
      ["files/one.webp", "stored"],
      ["files/two.pdf", "stored"],
      ["manifest.json", "deflated"]
    ]);
    expect(entries[0]?.data.toString("utf8")).toBe(`"${"õ".repeat(500)}"`);
    expect(entries[2]?.data.toString("utf8")).toBe("content of two");
  });

  it("skips a missing file and tells the last entry", async () => {
    const entries = readZip(
      await buffer(
        zipStream(
          source({
            open: async (key) => (key === "one" ? null : Readable.from([Buffer.from("x")]))
          })
        )
      )
    );
    expect(entries.map(({ path }) => path)).toEqual([
      "data/ä.json",
      "files/two.pdf",
      "manifest.json"
    ]);
    expect(entries.at(-1)?.data.toString("utf8")).toBe('{"missing":["files/one.webp"]}');
  });

  it("works without any file", async () => {
    const entries = readZip(await buffer(zipStream(source({ files: [], textEntries: [] }))));
    expect(entries.map(({ path }) => path)).toEqual(["manifest.json"]);
  });

  it("keeps one file open at a time", async () => {
    let open = 0;
    let most = 0;
    const entries = readZip(
      await buffer(
        zipStream(
          source({
            files: Array.from({ length: 6 }, (_, index) => ({
              path: `files/${index}.webp`,
              storageKey: String(index),
              modifiedAt
            })),
            open: async () => {
              open += 1;
              most = Math.max(most, open);
              const file = Readable.from([Buffer.alloc(200_000), Buffer.alloc(200_000)]);
              file.once("close", () => {
                open -= 1;
              });
              return file;
            }
          })
        )
      )
    );
    expect(entries).toHaveLength(8);
    expect(most).toBe(1);
  });

  it("does not read ahead of a consumer that stopped reading", async () => {
    let produced = 0;
    const size = 64 * 1024;
    const output = zipStream(
      source({
        files: [{ path: "files/large.webp", storageKey: "large", modifiedAt }],
        open: async () =>
          Readable.from(
            (async function* () {
              for (let index = 0; index < 2_000; index += 1) {
                produced += size;
                yield Buffer.alloc(size);
              }
            })(),
            { objectMode: false }
          )
      })
    );
    output.once("readable", () => output.read(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(produced).toBeLessThan(4 * 1024 * 1024);
    output.destroy();
  });

  it("fails the stream when a file breaks part-way", async () => {
    const broken = () =>
      Readable.from(
        (async function* () {
          yield Buffer.from("half");
          throw new Error("synthetic read error");
        })()
      );
    await expect(buffer(zipStream(source({ open: async () => broken() })))).rejects.toThrow(
      "synthetic read error"
    );
    await expect(
      buffer(
        zipStream(
          source({
            open: async () => {
              throw new Error("synthetic open error");
            }
          })
        )
      )
    ).rejects.toThrow("synthetic open error");
  });

  it("closes the open file when the consumer goes away", async () => {
    const file = new Readable({ read() {} });
    const open = vi.fn(async () => file);
    const output = zipStream(source({ open }));
    output.resume();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const closed = once(file, "close");
    output.destroy();
    await closed;
    expect(file.destroyed).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
