import "server-only";

import { apiError } from "./api";
import { readBoundedBody } from "./attachment-http";

/** An upload is held in memory while it is read and processed, so only a few run at a time. */
export const UPLOADS_PER_OWNER = 2;
export const UPLOADS_IN_TOTAL = 4;

/** Kept over a development reload, like the export slots. */
const running = ((globalThis as { mboardUploads?: Map<string, number> }).mboardUploads ??= new Map<
  string,
  number
>());

/** Takes a slot of the owner and returns its idempotent release, or `null` when none is free. */
export function acquireUploadSlot(ownerId: string): (() => void) | null {
  const own = running.get(ownerId) ?? 0;
  const total = [...running.values()].reduce((sum, count) => sum + count, 0);
  if (own >= UPLOADS_PER_OWNER || total >= UPLOADS_IN_TOTAL) return null;
  running.set(ownerId, own + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (running.get(ownerId) ?? 1) - 1;
    if (left > 0) running.set(ownerId, left);
    else running.delete(ownerId);
  };
}

/** Runs one upload (documents and gallery photos share the slots), or answers 429. */
export async function withUploadSlot(
  ownerId: string,
  request: Request,
  upload: () => Promise<Response>
): Promise<Response> {
  const release = acquireUploadSlot(ownerId);
  if (!release) {
    // Discarded, never kept in memory: a browser that is still sending couldn't read the answer.
    await readBoundedBody(request.body, null, 0).catch(() => undefined);
    return apiError(
      429,
      "too_many_uploads",
      "Too many uploads at once. Wait until one is finished, then try again."
    );
  }
  try {
    return await upload();
  } finally {
    release();
  }
}
