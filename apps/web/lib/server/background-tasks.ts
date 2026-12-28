import "server-only";

import { logEvent } from "./log";

const running = new Set<Promise<void>>();

/**
 * Work that an answer must not wait for (M12g): sending an email to an account that exists would
 * otherwise take visibly longer than doing nothing for an address that is unknown. A failure is
 * logged as a code. MBoard's web server is one long-lived process, so the task finishes after the
 * answer; it doesn't survive a restart in the same second.
 */
export function runInBackground(event: string, task: () => Promise<void>): void {
  const run: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
    .then(task)
    .catch((error: unknown) => logEvent("error", `${event}_failed`, error))
    .finally(() => running.delete(run));
  running.add(run);
}

/** For tests: resolves when everything started so far has finished. */
export async function backgroundTasksSettled(): Promise<void> {
  while (running.size > 0) await Promise.all(running);
}
