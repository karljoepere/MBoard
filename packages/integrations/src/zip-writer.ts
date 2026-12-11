import { Readable } from "node:stream";
import { finished } from "node:stream/promises";

import { ZipFile } from "yazl";

export type ZipTextEntry = { path: string; content: string };
export type ZipFileEntry = { path: string; storageKey: string; modifiedAt: Date };

export type ZipSource = {
  /** The time stamped on generated entries. */
  modifiedAt: Date;
  textEntries: readonly ZipTextEntry[];
  files: readonly ZipFileEntry[];
  /** Opens one stored file, or `null` when it no longer exists. */
  open(storageKey: string): Promise<AsyncIterable<Uint8Array> | null>;
  /** The last entry, told which files were missing. */
  lastEntry(missingPaths: readonly string[]): ZipTextEntry;
};

/**
 * Streams a ZIP. One stored file is open at a time and nothing is buffered beyond the streams'
 * own buffers, so memory does not grow with the size of the archive. Stored files (WebP, PDF) are
 * already compressed and are written as they are; generated text is deflated. A missing file is
 * skipped and reported to `lastEntry`; any other failure destroys the returned stream with it.
 */
export function zipStream(source: ZipSource): Readable {
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  const mode = 0o100600;

  const addText = ({ path, content }: ZipTextEntry) =>
    zip.addBuffer(Buffer.from(content, "utf8"), path, { mtime: source.modifiedAt, mode });

  const write = async () => {
    for (const entry of source.textEntries) addText(entry);
    const missing: string[] = [];
    for (const file of source.files) {
      if (output.destroyed) return;
      const content = await source.open(file.storageKey);
      if (!content) {
        missing.push(file.path);
        continue;
      }
      const input = content instanceof Readable ? content : Readable.from(content);
      const stop = () => input.destroy();
      output.once("close", stop);
      try {
        // yazl does not forward a source's errors, and it pauses a source it cannot write out yet,
        // so waiting here also keeps at most one file open.
        const done = finished(input, { writable: false });
        zip.addReadStream(input, file.path, { compress: false, mtime: file.modifiedAt, mode });
        await done;
      } finally {
        output.off("close", stop);
        input.destroy();
      }
    }
    if (output.destroyed) return;
    addText(source.lastEntry(missing));
    zip.end();
  };

  // A consumer sees a failure by reading; without a listener it would end the process instead.
  output.on("error", () => undefined);
  zip.on("error", (error: Error) => output.destroy(error));
  write().catch((error: unknown) => {
    if (!output.destroyed)
      output.destroy(error instanceof Error ? error : new Error("The ZIP could not be written."));
  });
  return output;
}
