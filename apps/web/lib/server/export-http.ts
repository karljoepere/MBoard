import "server-only";

import type { Readable } from "node:stream";

import { getServerEnvironment } from "./env";

/**
 * One export per owner at a time in this process (a development reload keeps the set, because
 * the module may be evaluated again while a download is still streaming).
 */
const running = ((globalThis as { mboardExports?: Set<string> }).mboardExports ??=
  new Set<string>());

/** Takes the owner's export slot and returns its idempotent release, or `null` when taken. */
export function acquireExportSlot(ownerId: string): (() => void) | null {
  if (running.has(ownerId)) return null;
  running.add(ownerId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    running.delete(ownerId);
  };
}

export type ExportOutcome = "ok" | "export_in_progress" | "failed";

/**
 * A download can't be observed by the page that started it, so the response also sets a
 * short-lived cookie: the page's own random token (never anything about the owner) and the
 * outcome. Nothing on the server reads it. Returns `null` without a valid token.
 */
export function exportOutcomeCookie(request: Request, outcome: ExportOutcome): string | null {
  const token = new URL(request.url).searchParams.get("started");
  if (!token || !/^[a-z0-9]{8,40}$/.test(token)) return null;
  const secure = getServerEnvironment().APP_BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `mboard_export=${token}.${outcome}; Path=/; Max-Age=60; SameSite=Strict${secure}`;
}

/** A web stream of a Node stream; cancelling it (the client went away) destroys the source. */
export function webStreamOf(source: Readable): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { value, done } = await iterator.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel() {
        source.destroy();
      }
    },
    { highWaterMark: 0 }
  );
}
